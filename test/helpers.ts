import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { Engine, type Deps } from '../src/engine.js';
import type { Notice } from '../src/channels/contacts.js';
import * as store from '../src/store.js';
import { Config, Report, type Kind } from '../src/types.js';

export const tempHome = () => { process.env.OPEN_MAYDAY_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'open-mayday-test-')); };
export const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
export async function until(fn: () => unknown, ms = 10_000) {
  const end = Date.now() + ms;
  while (!(await fn())) { if (Date.now() > end) throw new Error('Timed out waiting'); await wait(20); }
}

export const report = (o: Partial<Report> = {}) => Report.parse({
  what_happened: 'They stopped answering after chest pain', evidence: 'Last message: "my chest hurts"',
  severity: 'urgent', category: 'medical', person_responsive: 'no', ...o,
});
type Loose = Record<string, unknown>;
export const config = (o: { timing?: Loose; dispatch?: Loose; contacts?: unknown[]; person?: Loose; alarm?: Loose } = {}) => Config.parse({
  person: { name: 'Sam', phone: '+15554440003', ...o.person },
  places: [
    { id: 'home', label: 'Home', line1: '1 Main St', city: 'St. Louis', state: 'mo', postcode: '63101', country: 'US', entry: 'Code 12' },
    { id: 'work', label: 'Work', line1: '2 Side St', city: 'Berlin', country: 'DE' },
  ],
  defaultPlaceId: 'home',
  contacts: o.contacts ?? [
    { id: 'ann', name: 'Ann', channel: { type: 'webhook', url: 'http://127.0.0.1:1/a' } },
    { id: 'bob', name: 'Bob', channel: { type: 'webhook', url: 'http://127.0.0.1:1/b' } },
  ],
  dispatch: { mode: 'live', token: 't', pin: '1234', liveUrl: 'https://api.noonlight.com/dispatch/v1', ...o.dispatch },
  alarm: o.alarm,
  timing: { concernCancel: 0.3, urgentCancel: 0.3, lifeCancel: 0.3, dispatchAfterNoAnswer: 0.5, repeatEvery: 60, endAfter: 1.5, ...o.timing },
});

export type World = { sent: (Notice & { to: string; at: number })[]; dispatched: Report[]; dispatchedAt: number[]; dispatchCancelled: string[]; alarms: number; stopped: number; acks: Set<string>; fail: Set<string> };
export function start(cfg: Config | undefined, r: Report, kind: Kind = 'real', extra: Partial<Deps> = {}) {
  const w: World = { sent: [], dispatched: [], dispatchedAt: [], dispatchCancelled: [], alarms: 0, stopped: 0, acks: new Set(), fail: new Set() };
  const { id } = store.createIncident(kind, r);
  const engine = new Engine(id, cfg, {
    channel: c => ({
      async send(n) { if (w.fail.has(c.id)) throw new Error('down'); w.sent.push({ ...n, to: c.id, at: Date.now() }); },
      async acknowledged() { return w.acks.has(c.id); },
    }),
    dispatcher: () => ({
      async send(x) { if (w.fail.has('dispatch')) throw new Error('down'); w.dispatched.push(x); w.dispatchedAt.push(Date.now()); return 'ref1'; },
      async cancel(ref) { w.dispatchCancelled.push(ref); },
    }),
    alarm: () => { w.alarms++; return { async stop() { w.stopped++; } }; },
    keepAwake: () => () => {}, tickMs: 10, pollMs: 30, dispatchRetryMs: 100, retryWaits: [], ...extra,
  });
  return { w, id, engine, done: engine.run() };
}

export async function mockServer(handler: (req: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }) => { status?: number; body?: unknown }) {
  const calls: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const d of req) body += d;
    const call = { method: req.method!, url: req.url!, headers: req.headers, body };
    calls.push(call);
    const { status = 200, body: out = {} } = handler(call);
    res.writeHead(status).end(typeof out === 'string' ? out : JSON.stringify(out));
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  return { calls, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => { server.close(); server.closeAllConnections(); } };
}
/** Sends every fetch to a local server, so tests for real services never leave this computer. */
export function redirectFetch(to: string) {
  const real = globalThis.fetch;
  globalThis.fetch = ((url: string, init?: RequestInit) => real(to + '/' + String(url).replace(/^https?:\/\//, ''), init)) as typeof fetch;
  return () => { globalThis.fetch = real; };
}
