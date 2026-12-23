import type { Text } from '../message.js';
import { PROTOCOL, type Channel, type Contact, type Kind, type Report } from '../types.js';
import { http, postJson } from './http.js';

export type Notice = Text & { event: 'raise' | 'update' | 'repeat' | 'cancel'; incident: string; kind: Kind; report: Report; cap: string };
export interface ContactChannel {
  send(n: Notice): Promise<void>;
  /** True once the contact has said they are on it. Channels that cannot tell leave this out. */
  acknowledged?(incident: string, since: number): Promise<boolean>;
}

const BUTTON = "I'm on it";
/** Seconds. This computer's clock can be wrong. Answers carry the incident id, so looking further back is safe. */
const CLOCK_SLACK = 3600;
type Of<T extends Channel['type']> = Extract<Channel, { type: T }>;

const ntfy = (c: Of<'ntfy'>): ContactChannel => {
  const server = c.server.replace(/\/+$/, '');
  return {
    async send(n) {
      await postJson('ntfy', server, {
        topic: c.topic, title: n.title, message: n.body,
        priority: n.event === 'cancel' || n.kind === 'drill' ? 3 : 5,
        tags: [n.event === 'cancel' ? 'information_source' : 'rotating_light'],
        ...(n.event !== 'cancel' && { actions: [{ action: 'http', label: BUTTON, url: `${server}/${c.topic}-ack`, method: 'POST', body: n.incident, clear: true }] }),
      });
    },
    async acknowledged(incident, since) {
      const text = await http('ntfy', `${server}/${c.topic}-ack/json?poll=1&since=${Math.floor(since / 1000) - CLOCK_SLACK}`);
      return text.split('\n').filter(Boolean).some(l => (JSON.parse(l) as { message?: string }).message === incident);
    },
  };
};

type TgUpdate = { callback_query?: { id: string; data?: string; message?: { chat: { id: number } } }; message?: { chat: { id: number; first_name?: string; title?: string } } };
const tg = async (token: string, method: string, body: unknown) =>
  (JSON.parse(await postJson('Telegram', `https://api.telegram.org/bot${token}/${method}`, body)) as { result: unknown }).result;

// Telegram refuses two of these at once for one bot, and several contacts can share a bot.
const reading = new Map<string, Promise<TgUpdate[]>>();
function tgUpdates(token: string): Promise<TgUpdate[]> {
  let p = reading.get(token);
  if (!p) {
    p = (tg(token, 'getUpdates', { offset: -100, allowed_updates: ['message', 'callback_query'] }) as Promise<TgUpdate[]>)
      .finally(() => reading.delete(token));
    reading.set(token, p);
  }
  return p;
}

/** Lists chats that have written to the bot, so nobody has to look up a chat id by hand. */
export async function telegramChats(token: string): Promise<{ id: string; name: string }[]> {
  const updates = await tgUpdates(token);
  const chats = updates.flatMap(u => (u.message ? [u.message.chat] : []));
  return [...new Map(chats.map(c => [String(c.id), { id: String(c.id), name: c.title ?? c.first_name ?? String(c.id) }])).values()];
}

const telegram = (c: Of<'telegram'>): ContactChannel => ({
  async send(n) {
    await tg(c.botToken, 'sendMessage', {
      chat_id: c.chatId, text: `${n.title}\n\n${n.body}`, link_preview_options: { is_disabled: true },
      ...(n.event !== 'cancel' && { reply_markup: { inline_keyboard: [[{ text: BUTTON, callback_data: n.incident }]] } }),
    });
  },
  async acknowledged(incident) {
    // Updates are not marked as read, because several contacts can share one bot.
    const updates = await tgUpdates(c.botToken);
    const hit = updates.find(u => u.callback_query?.data === incident && String(u.callback_query.message?.chat.id) === c.chatId);
    if (hit) await tg(c.botToken, 'answerCallbackQuery', { callback_query_id: hit.callback_query!.id, text: 'Thank you.' }).catch(() => {});
    return !!hit;
  },
});

const xml = (s: string) => s.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
const twilio = (c: Of<'twilio'>): ContactChannel => {
  const post = (resource: string, form: Record<string, string>) =>
    http('Twilio', `https://api.twilio.com/2010-04-01/Accounts/${c.accountSid}/${resource}.json`, {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from(`${c.accountSid}:${c.authToken}`).toString('base64')}` },
      body: new URLSearchParams({ From: c.from, To: c.to, ...form }),
    });
  return {
    async send(n) {
      const jobs: Promise<unknown>[] = [];
      const call = c.method !== 'sms' && n.event !== 'cancel';
      if (c.method !== 'call' || !call) jobs.push(post('Messages', { Body: `${n.title}\n\n${n.body}`.slice(0, 1600).toWellFormed() }));
      if (call) jobs.push(post('Calls', { Twiml: `<Response><Pause length="1"/><Say loop="2">${xml(`${n.title}. ${n.body}`.slice(0, 1500).toWellFormed())}</Say></Response>` }));
      const results = await Promise.allSettled(jobs);
      const failed = results.find(r => r.status === 'rejected');
      // One of the two getting through is enough. Sending both again would only repeat it.
      if (failed && results.every(r => r.status === 'rejected')) throw failed.reason;
    },
  };
};

const webhook = (c: Of<'webhook'>): ContactChannel => ({
  async send(n) { await postJson('The webhook', c.url, { protocol: PROTOCOL, ...n }); },
});

export function contactChannel({ channel: c }: Contact): ContactChannel {
  switch (c.type) {
    case 'ntfy': return ntfy(c);
    case 'telegram': return telegram(c);
    case 'twilio': return twilio(c);
    case 'webhook': return webhook(c);
  }
}
