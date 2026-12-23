import { spawn } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { emergencyNumber } from './numbers.js';
import { alarmText, placeFor } from './message.js';
import { startAlarm } from './alarm.js';
import * as store from './store.js';
import { Dispatch, type Config, type Kind, type Report, type State } from './types.js';

/** Set on a rented server: there is nobody there to hear an alarm, and nobody could cancel a dispatch with a PIN. */
export const contactsOnly = () => process.env.OPEN_MAYDAY_CONTACTS_ONLY === '1';

/** A broken settings file must not stop the alarm, so callers get the problem as text. */
export function readConfig(): { config?: Config; problem?: string } {
  try {
    const config = store.loadConfig();
    if (config && contactsOnly()) return { config: { ...config, alarm: { ...config.alarm, enabled: false }, dispatch: Dispatch.parse({}) } };
    return config ? { config } : { problem: 'Nothing is set up yet. Only the alarm on this computer will work.' };
  } catch {
    return { problem: 'The settings file cannot be read. Only the alarm on this computer will work. Open the settings page to fix it.' };
  }
}

export function summary(s: State) {
  const secs = (t: number | null) => (t === null ? undefined : Math.max(0, Math.round((t - Date.now()) / 1000)));
  return {
    incident_id: s.id, kind: s.kind, status: s.status, severity: s.report.severity, silent: s.report.silent, alarm: s.alarm,
    contacts_told_in_seconds: s.contacts.some(c => c.status !== 'waiting') || s.status !== 'active' ? undefined : secs(s.contactsAt),
    contacts: s.contacts.map(({ name, status, detail }) => ({ name, status, detail })),
    dispatch: { status: s.dispatch.status, mode: s.dispatch.mode, detail: s.dispatch.detail, in_seconds: secs(s.dispatchAt) },
    cancelled_by: s.cancelledBy, cancel_reason: s.cancelReason,
  };
}

function startWorker(id: string) {
  // Its own process, so the alert keeps going if the agent or its app closes.
  const child = spawn(process.execPath, [fileURLToPath(new URL('./cli.js', import.meta.url)), '_worker', id],
    { detached: true, stdio: 'ignore', windowsHide: true, cwd: os.homedir() });
  child.on('error', () => {});
  child.unref();
}
async function started(id: string, ms: number) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (store.readState(id)?.pid) return true;
    await new Promise(r => setTimeout(r, 100));
  }
  return false;
}
/** False if the running alert ended before it read the message. */
async function delivered(id: string) {
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 100));
    if (store.readState(id)?.status !== 'active') return false;
    if (store.inboxEmpty(id)) return true;
  }
  return false;
}

const DRILL_NEXT = [
  'This is only a drill. Nobody should call emergency services.',
  'Call emergency_status in about 20 seconds and tell the person who was reached.',
];

/** What to do when the disk is full or the folder cannot be used: make noise, which needs neither. */
function lastResort(kind: Kind, report: Report, config: Config | undefined, alarm: typeof startAlarm) {
  const sound = !contactsOnly() && !report.silent && config?.alarm.enabled !== false;
  if (sound) alarm({ text: alarmText(config, kind), volume: config?.alarm.volume ?? 100, seconds: kind === 'drill' ? 8 : 600 });
  return {
    status: 'failed', alarm: sound ? 'playing' : 'off',
    gaps: ['Open Mayday could not save the alert, so no contacts and no monitoring service will be told.'],
    next: kind === 'drill' ? DRILL_NEXT : ['Tell the person or anyone nearby to call the local emergency number now.'],
  };
}

export async function raise(kind: Kind, report: Report, alarm = startAlarm) {
  try { return await raiseIncident(kind, report); }
  catch { return lastResort(kind, report, readConfig().config, alarm); }
}

async function raiseIncident(kind: Kind, report: Report) {
  const { config, problem } = readConfig();
  if (report.place_id && config && !config.places.some(p => p.id === report.place_id)) report = { ...report, place_id: undefined };
  let { id, joined } = store.createIncident(kind, report);
  if (joined && kind === 'drill') {
    // A drill must not touch an alert that is already running.
    return { ...summary(store.readState(id)!), joined_running_incident: true, gaps: ['The drill was not started, because another alert is running.'], next: [] };
  }
  if (joined) {
    store.sendUpdate(id, report);
    if (!(await delivered(id))) {
      store.releaseLock(id);
      ({ id, joined } = store.createIncident(kind, report));
      if (joined) store.sendUpdate(id, report);
    }
  }
  if (!joined) {
    startWorker(id);
    if (!(await started(id, 8000))) {
      // Run it here instead. The claim file stops a slow worker from running it a second time.
      const { Engine, realDeps } = await import('./engine.js');
      const { incidentPage } = await import('./incident-page.js');
      void new Engine(id, config, { ...realDeps, page: e => incidentPage(e) }).run().catch(() => {});
      await started(id, 2000);
    }
  }
  const s = store.readState(id)!;
  const place = placeFor(config, report);
  const number = emergencyNumber(place);
  const gaps = [
    ...(joined || s.pid ? [] : ['The relay did not start. Nothing has been sent.']),
    ...(problem ? [problem] : []),
    ...(contactsOnly() ? ['This relay runs on a server. No alarm sounds near the person and nothing opens on their screen.'] : []),
    ...(config && !config.contacts.length ? ['No contacts are saved, so no one outside the room will be told.'] : []),
    ...(!config || config.dispatch.mode === 'off' ? ['No monitoring service is connected, so emergency services will not be contacted.'] : []),
    ...(config?.dispatch.mode === 'sandbox' ? ['The monitoring service is in sandbox mode, so no real help will be sent.'] : []),
  ];
  return {
    ...summary(s), joined_running_incident: joined, gaps,
    next: kind === 'drill' ? DRILL_NEXT : [
      number ? `If the person or anyone nearby can answer, tell them to call ${number} now.` : 'If the person or anyone nearby can answer, tell them to call the local emergency number now.',
      'Call emergency_status in about 20 seconds to see who was reached.',
      'Keep talking to the person. Call raise_emergency again if things get worse.',
    ],
  };
}

export function status() {
  const { config, problem } = readConfig();
  let active: State | undefined;
  try { active = store.activeIncident(); } catch { /* being written, treat as none */ }
  return {
    ready: {
      alarm: config?.alarm.enabled ?? true,
      contacts: config?.contacts.map(c => ({ name: c.name, via: c.channel.type })) ?? [],
      dispatch: config?.dispatch.mode ?? 'off',
      places: config?.places.map(p => ({ id: p.id, label: p.label, default: p.id === config.defaultPlaceId, emergency_number: emergencyNumber(p) })) ?? [],
      problem,
    },
    active_incident: active ? summary(active) : null,
  };
}

export async function cancel(id: string, by: 'agent' | 'person', reason: string, pin?: string) {
  const s = store.readState(id);
  if (!s) throw new Error('Unknown incident id');
  if (s.status !== 'active') return summary(s);
  store.sendCancel(id, { by, reason, pin });
  for (let i = 0; i < 80; i++) {
    await new Promise(r => setTimeout(r, 100));
    const now = store.readState(id)!;
    if (now.finishedAt) return summary(now);
    if (now.status === 'active' && store.inboxEmpty(id) && ['contacting', 'sent'].includes(now.dispatch.status))
      return { ...summary(now), not_cancelled: 'A monitoring service has been contacted. Only the person can cancel, with their PIN on the alert page or by telling the operator.' };
  }
  return summary(store.readState(id)!);
}
