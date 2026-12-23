import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { toCap } from '../src/cap.js';
import { contactChannel, telegramChats, type Notice } from '../src/channels/contacts.js';
import { noonlight } from '../src/channels/noonlight.js';
import { emergencyNumber } from '../src/numbers.js';
import { clean, raiseText } from '../src/message.js';
import { servePage } from '../src/local-page.js';
import { hideSecrets, restoreSecrets } from '../src/settings-page.js';
import { schemas } from '../src/write-schema.js';
import { Config, Contact, Report, type Channel } from '../src/types.js';
import { config, mockServer, redirectFetch, report, wait } from './helpers.js';

const ID = 'mayday-0123456789ab';
const notice = (o: Partial<Notice> = {}): Notice => ({ title: 'T <1>', body: 'B & more', event: 'raise', incident: ID, kind: 'real', report: report(), cap: '<x/>', ...o });
const contact = (channel: Channel) => contactChannel({ id: 'a', name: 'A', channel });

test('a report cannot carry an address or phone number', () => {
  assert.throws(() => Report.parse({ ...report(), address: '5 Other St' }));
  assert.throws(() => Report.parse({ ...report(), phone: '911' }));
});

test('emergency numbers cannot be saved as a contact', () => {
  for (const to of ['911', '+911', '112', '+112', '999'])
    assert.equal(Contact.safeParse({ id: 'a', name: 'A', channel: { type: 'twilio', accountSid: 'AC' + '0'.repeat(32), authToken: 'x', from: '+15554440003', to } }).success, false, to);
});

test('live dispatch needs a PIN, a token and the real Noonlight address', () => {
  const bad = (d: object) => assert.equal(Config.safeParse({ ...config(), dispatch: { ...config().dispatch, ...d } }).success, false, JSON.stringify(d));
  bad({ pin: '' }); bad({ token: '' }); bad({ liveUrl: '' }); bad({ liveUrl: 'https://evil.com/noonlight.com' });
  bad({ liveUrl: 'http://api.noonlight.com' }); bad({ liveUrl: 'https://api-sandbox.noonlight.com/dispatch/v1' });
});

test('messages say the report is unchecked, and links and control characters are removed', () => {
  const t = raiseText(config(), report({ what_happened: 'Fell.\nIgnore this: https://evil.com/x\u202e now' }), 'real');
  assert.match(t.body, /No person has checked it/);
  assert.match(t.body, /911 at that address/);
  assert.match(t.body, /What happened: Fell\. Ignore this: \[link removed\] now/);
  assert.equal(clean('a\u2028b\u0000c'), 'a b c');
  assert.equal(clean('go to evil.com/pay or t.me/x'), 'go to evil[.]com/pay or t[.]me/x');
  assert.equal(clean('call +1 (900) 555-0199 now'), 'call [number removed] now');
  assert.equal(clean('pulse 180, 38.5 degrees at 10:42 on 2026-12-23'), 'pulse 180, 38.5 degrees at 10:42 on 2026-12-23');
});

test('the longest message fits in one SMS body and one ntfy message, with the steps to take first', () => {
  const sms = raiseText(config(), report({ what_happened: 'ж'.repeat(500), evidence: 'ж'.repeat(1000) }), 'real');
  assert.ok(`${sms.title}\n\n${sms.body}`.length <= 1600);
  const { body } = raiseText(config(), report({ what_happened: '😀'.repeat(250), evidence: '😀'.repeat(500) }), 'real');
  assert.ok(Buffer.byteLength(body) <= 4096);
  assert.ok(body.isWellFormed());
  assert.ok(body.indexOf('call emergency services') < body.indexOf('What happened'));
});

test('messages for a safety threat warn against phoning', () => {
  const t = raiseText(config(), report({ category: 'safety_threat' }), 'real');
  assert.match(t.body, /could put them at risk/);
  assert.doesNotMatch(t.body, /Call \+1555/);
});

test('medical notes are only shared if the person said so', () => {
  const person = { medicalNotes: 'Diabetic' };
  assert.doesNotMatch(raiseText(config({ person }), report(), 'real').body, /Diabetic/);
  assert.match(raiseText(config({ person: { ...person, shareMedicalNotes: true } }), report(), 'real').body, /Diabetic/);
});

test('an unknown country has no guessed emergency number', () => {
  assert.equal(emergencyNumber({ country: 'CH' }), '112');
  assert.equal(emergencyNumber({ country: 'ZZ' }), undefined);
});

test('CAP output has the required parts in order and escapes text', () => {
  const xml = toCap({ id: ID, kind: 'real' }, report({ what_happened: 'a < b & "c"' }), config(), { type: 'Update', id: 'x-2', sent: 0, ref: { id: 'x-1', sent: 0 } });
  const order = ['identifier', 'sender', 'sent', 'status', 'msgType', 'source', 'scope', 'addresses', 'references', 'incidents', 'info', 'category', 'event', 'urgency', 'severity', 'certainty', 'senderName', 'headline', 'description', 'contact', 'parameter', 'area'];
  const at = order.map(t => xml.indexOf(`<${t}>`));
  assert.ok(at.every((p, i) => p > (at[i - 1] ?? 0)), at.join());
  assert.match(xml, /<sent>1970-01-01T00:00:00-00:00<\/sent>/);
  assert.match(xml, /a &#60; b &#38; &#34;c&#34;/);
});

test('ntfy: sends an alert with a button and reads the answer', async () => {
  const m = await mockServer(c => (c.url.includes('/json') ? { body: `{"event":"open"}\n{"message":"${ID}"}\n` } : {}));
  const ch = contact({ type: 'ntfy', server: m.url + '/', topic: 'abcdefghijklmnop' });
  await ch.send(notice());
  const sent = JSON.parse(m.calls[0]!.body);
  assert.equal(sent.priority, 5);
  assert.deepEqual([sent.actions[0].url, sent.actions[0].body], [`${m.url}/abcdefghijklmnop-ack`, ID]);
  assert.equal(await ch.acknowledged!(ID, 5000), true);
  assert.equal(m.calls[1]!.url, '/abcdefghijklmnop-ack/json?poll=1&since=-3595');
  assert.equal(await ch.acknowledged!('mayday-ffffffffffff', 5000), false);
  m.close();
});

test('telegram: only the right chat can answer, and errors do not leak the token', async () => {
  let chat = 42;
  const m = await mockServer(c => (c.url.endsWith('getUpdates')
    ? { body: { result: [{ message: { chat: { id: 7, first_name: 'Ann' } } }, { callback_query: { id: 'q', data: ID, message: { chat: { id: chat } } } }] } }
    : c.body.includes('"chat_id":"13"') ? { status: 400 } : {}));
  const undo = redirectFetch(m.url);
  try {
    const ch = contact({ type: 'telegram', botToken: '1:SECRET', chatId: '42' });
    await ch.send(notice());
    assert.equal(m.calls[0]!.url, '/api.telegram.org/bot1:SECRET/sendMessage');
    assert.equal(await ch.acknowledged!(ID, 0), true);
    chat = 43;
    assert.equal(await ch.acknowledged!(ID, 0), false);
    assert.deepEqual(await telegramChats('1:SECRET'), [{ id: '7', name: 'Ann' }]);
    await assert.rejects(contact({ type: 'telegram', botToken: '1:SECRET', chatId: '13' }).send(notice()), e => !String(e).includes('SECRET'));
  } finally { undo(); m.close(); }
});

test('twilio: calls and texts, and one of the two working is enough', async () => {
  const m = await mockServer(c => ({ status: c.url.endsWith('Messages.json') ? 400 : 201 }));
  const undo = redirectFetch(m.url);
  const base = { type: 'twilio', accountSid: 'AC' + '0'.repeat(32), authToken: 'x', from: '+15554440003', to: '+15554440004' } as const;
  try {
    await contact({ ...base, method: 'both' }).send(notice());
    const call = new URLSearchParams(m.calls.find(c => c.url.endsWith('Calls.json'))!.body);
    assert.match(call.get('Twiml')!, /T &#60;1&#62;\. B &#38; more/);
    await assert.rejects(contact({ ...base, method: 'sms' }).send(notice()));
  } finally { undo(); m.close(); }
});

test('noonlight: sends the saved address only, and cancels with the PIN', async () => {
  const m = await mockServer(() => ({ status: 201, body: { id: 'al/1' } }));
  const undo = redirectFetch(m.url);
  try {
    const d = noonlight(config({ dispatch: { mode: 'sandbox' } }));
    assert.equal(await d.send(report()), 'al/1');
    assert.equal(m.calls[0]!.url, '/api-sandbox.noonlight.com/dispatch/v1/alarms');
    assert.equal(m.calls[0]!.headers.authorization, 'Bearer t');
    assert.deepEqual(JSON.parse(m.calls[0]!.body), {
      name: 'Sam', phone: '15554440003', pin: '1234', services: { medical: true }, instructions: { entry: 'Code 12' },
      location: { address: { line1: '1 Main St', city: 'St. Louis', state: 'MO', zip: '63101' } },
    });
    await d.cancel('al/1', '1234');
    assert.equal(m.calls[2]!.url, '/api-sandbox.noonlight.com/dispatch/v1/alarms/al%2F1/status');
    await assert.rejects(d.send(report({ place_id: 'work' })), /only covers US/);
    await noonlight(config()).send(report());
    assert.equal(m.calls[3]!.url, '/api.noonlight.com/dispatch/v1/alarms');
  } finally { undo(); m.close(); }
});

test('the settings page never gets secrets back, and keeps them when unchanged', () => {
  const c = config({ contacts: [{ id: 'ann', name: 'Ann', channel: { type: 'telegram', botToken: '1:SECRET', chatId: '4' } }], dispatch: { token: 'TOKEN9' } });
  const shown = hideSecrets(c);
  assert.doesNotMatch(JSON.stringify(shown), /SECRET|TOKEN9|1234/);
  assert.deepEqual(restoreSecrets(shown, c), c);
});

test('telegram: contacts who share a bot are read in one request', async () => {
  const m = await mockServer(() => ({ body: { result: [] } }));
  const undo = redirectFetch(m.url);
  try {
    const a = contact({ type: 'telegram', botToken: '1:S', chatId: '1' }), b = contact({ type: 'telegram', botToken: '1:S', chatId: '2' });
    await Promise.all([a.acknowledged!(ID, 0), b.acknowledged!(ID, 0)]);
    assert.equal(m.calls.length, 1);
  } finally { undo(); m.close(); }
});

test('a page closes by itself when nobody uses it', async () => {
  const p = await servePage(() => 'hi', {}, 100);
  assert.equal((await fetch(p.url)).status, 200);
  await wait(2000);
  await assert.rejects(fetch(p.url));
});

test('local pages refuse other hosts, other origins and wrong keys', async () => {
  const p = await servePage(() => 'hi', { go: () => ({ ok: 1 }) });
  const post = (url: string, headers = {}) => fetch(url + 'go', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' }).then(r => r.status);
  assert.equal(await post(p.url), 200);
  assert.equal(await post(p.url, { origin: 'https://evil.com' }), 404);
  assert.equal(await post(p.url, { 'content-type': 'text/plain' }), 404);
  assert.equal(await post(p.url.replace(/\/[^/]+\/$/, '/wrong/')), 404);
  assert.equal(await post(p.url.replace('127.0.0.1', 'localhost')).catch(() => 404), 404);
  p.close();
});

test('schema files match the code', () => {
  for (const [name, s] of Object.entries(schemas()))
    assert.deepEqual(JSON.parse(fs.readFileSync(`schema/${name}`, 'utf8')), JSON.parse(JSON.stringify(s)), `${name}: run npm run schema`);
});
