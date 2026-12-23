import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import { Config, Report, type Cancel, type Kind, type State } from './types.js';

export const home = () => process.env.OPEN_MAYDAY_HOME || path.join(os.homedir(), '.open-mayday');
const configFile = () => path.join(home(), 'config.json');
const incidentsDir = () => path.join(home(), 'incidents');
const lockFile = () => path.join(home(), 'active');
const historyFile = () => path.join(home(), 'dispatch-history.json');
export const dirOf = (id: string) => {
  if (!/^mayday-[0-9a-f]{12}$/.test(id)) throw new Error('Unknown incident id');
  return path.join(incidentsDir(), id);
};

const pause = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

function writeAtomic(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  // On Windows a rename fails for a moment while another process is reading the file.
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (i >= 20) { fs.rmSync(tmp, { force: true }); throw e; }
      pause(10);
    }
  }
}
function readJson<T>(file: string): T | undefined {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
  return JSON.parse(text) as T;
}

/** undefined means nothing is set up yet. A broken file throws, so it is never mistaken for that. */
export function loadConfig(): Config | undefined {
  const raw = readJson(configFile());
  return raw === undefined ? undefined : Config.parse(raw);
}
export const saveConfig = (c: Config) => writeAtomic(configFile(), JSON.stringify(Config.parse(c), null, 2));

/** Who may use the relay over the network. Holds hashes only, never the sign-in code or a token. */
export type Remote = { codeHash: string; clients: OAuthClientInformationFull[]; grants: { id: string; clientId: string; refresh: string[] }[] };
const remoteFile = () => path.join(home(), 'remote.json');
export const loadRemote = () => readJson<Remote>(remoteFile());
export const saveRemote = (r: Remote) => writeAtomic(remoteFile(), JSON.stringify(r, null, 2));

export const readState = (id: string) => readJson<State>(path.join(dirOf(id), 'state.json'));
export const writeState = (s: State) => writeAtomic(path.join(dirOf(s.id), 'state.json'), JSON.stringify(s, null, 2));
export const writeCap = (id: string, xml: string) => writeAtomic(path.join(dirOf(id), 'cap.xml'), xml);
export function logEvent(id: string, type: string, detail?: unknown) {
  fs.appendFileSync(path.join(dirOf(id), 'events.jsonl'), JSON.stringify({ time: new Date().toISOString(), type, detail }) + '\n', { mode: 0o600 });
}

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
const isLive = (s: State | undefined) =>
  !!s && s.status === 'active' && Date.now() - s.heartbeat < 60_000 && (s.pid === 0 || alive(s.pid));

export function activeIncident(): State | undefined {
  const id = readJson<{ id: string }>(lockFile())?.id;
  const s = id ? readState(id) : undefined;
  return isLive(s) ? s : undefined;
}

/** Creates an incident, or returns the running one so that a second report joins it. */
export function createIncident(kind: Kind, report: Report): { id: string; joined: boolean } {
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
  const id = `mayday-${randomBytes(6).toString('hex')}`;
  const now = Date.now();
  writeState({
    protocol: '', id, kind, status: 'active', report, startedAt: now, heartbeat: now, pid: 0,
    contactsAt: null, dispatchAt: null, contacts: [], dispatch: { status: 'off', mode: 'off' }, alarm: 'off',
  });
  for (let i = 0; i < 20; i++) {
    try {
      fs.writeFileSync(lockFile(), JSON.stringify({ id }), { flag: 'wx', mode: 0o600 });
      return { id, joined: false };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    let running: State | undefined;
    try { running = activeIncident(); } catch {
      // Another process is writing it right now. Look again, but do not wait for ever on a damaged file.
      if (i < 10) { pause(20); continue; }
    }
    // A real report must never be swallowed by a drill.
    if (running && !(running.kind === 'drill' && kind === 'real')) {
      fs.rmSync(dirOf(id), { recursive: true, force: true });
      return { id: running.id, joined: true };
    }
    if (running) sendCancel(running.id, { by: 'person', reason: 'A real report came in during the drill' });
    fs.rmSync(lockFile(), { force: true });
  }
  return { id, joined: false };
}
/** Only one process may run an incident. Returns false if another one already does. */
export function claim(id: string): boolean {
  try { fs.writeFileSync(path.join(dirOf(id), 'claim'), String(process.pid), { flag: 'wx', mode: 0o600 }); return true; } catch { return false; }
}
export const inboxEmpty = (id: string) => {
  try { return !fs.readdirSync(path.join(dirOf(id), 'inbox')).some(n => n.endsWith('.json')); } catch { return true; }
};
export function releaseLock(id: string) {
  try { if (readJson<{ id: string }>(lockFile())?.id === id) fs.rmSync(lockFile(), { force: true }); } catch { /* a newer incident is taking it */ }
}

// Other processes talk to a running incident by dropping files into its inbox.
const Message = z.discriminatedUnion('type', [
  z.object({ type: z.literal('cancel'), cancel: z.object({ by: z.enum(['agent', 'person']), reason: z.string(), pin: z.string().optional() }) }),
  z.object({ type: z.literal('update'), report: Report }),
]);
type Message = z.infer<typeof Message>;
function send(id: string, m: Message) {
  writeAtomic(path.join(dirOf(id), 'inbox', `${Date.now()}-${randomBytes(3).toString('hex')}.json`), JSON.stringify(m));
}
export const sendCancel = (id: string, cancel: Cancel) => send(id, { type: 'cancel', cancel });
export const sendUpdate = (id: string, report: Report) => send(id, { type: 'update', report });
/** Messages already read. If Windows will not let a file be deleted, it must still be acted on, once. */
const handled = new Set<string>();
export function readInbox(id: string): Message[] {
  const dir = path.join(dirOf(id), 'inbox');
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter(n => n.endsWith('.json')).sort().flatMap(n => {
    const file = path.join(dir, n);
    const seen = handled.has(file);
    let text = '';
    if (!seen) try { text = fs.readFileSync(file, 'utf8'); } catch { return []; } // busy, so look again next time
    handled.add(file);
    try { fs.rmSync(file, { force: true }); } catch { /* try again next time */ }
    if (seen) return [];
    // A damaged message is dropped, so it cannot hold up the alert.
    try { return [Message.parse(JSON.parse(text))]; } catch { return []; }
  });
}

const DAY = 86_400_000;
export const recentDispatches = () => (readJson<number[]>(historyFile()) ?? []).filter(t => Date.now() - t < DAY).length;
export const recordDispatch = () =>
  writeAtomic(historyFile(), JSON.stringify([...(readJson<number[]>(historyFile()) ?? []).filter(t => Date.now() - t < DAY), Date.now()]));
