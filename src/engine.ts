import { alarmText, cancelText, raiseText, updateText, type Text } from './message.js';
import { toCap } from './cap.js';
import { HttpError, retry } from './channels/http.js';
import { contactChannel, type ContactChannel, type Notice } from './channels/contacts.js';
import { noonlight, type Dispatcher } from './channels/noonlight.js';
import { keepAwake, startAlarm, type Alarm, type AlarmOptions } from './alarm.js';
import * as store from './store.js';
import { PROTOCOL, type Cancel, type Config, type Contact, type Report, type State } from './types.js';

export type Page = { close(): void };
/** Everything that touches the outside world, so tests can swap it out. */
export type Deps = {
  channel(c: Contact): ContactChannel;
  dispatcher(c: Config): Dispatcher;
  alarm(o: AlarmOptions, onFail: () => void): Alarm;
  page?(engine: Engine): Promise<Page>;
  keepAwake(): () => void;
  tickMs: number; pollMs: number; dispatchRetryMs: number; retryWaits?: number[];
};
export const realDeps: Deps = {
  channel: contactChannel, dispatcher: noonlight, alarm: startAlarm, keepAwake, tickMs: 250, pollMs: 10_000, dispatchRetryMs: 30_000,
};

const RANK = { concern: 0, urgent: 1, life_threatening: 2 } as const;
const DISPATCH_LIMIT = 2; // per 24 hours
const DISPATCH_TRIES = 10;
const SLEEP_GAP = 5 * 60_000;
const LONG_SLEEP = 60 * 60_000;
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Runs one incident from the first alarm to the end. Lives in its own process, see worker in cli.ts. */
export class Engine {
  readonly state: State;
  private alarm?: Alarm;
  private page?: Page;
  private channels: ContactChannel[];
  private jobs = new Set<Promise<unknown>>();
  private notified = false;
  private round = 0;
  private nextRepeat = Infinity;
  private lastPoll = 0;
  private lastTick = Date.now();
  private tries = 0;
  private endAt: number;
  private capCount = 0;
  private lastCap?: { id: string; sent: number };

  constructor(id: string, readonly config: Config | undefined, private deps: Deps = realDeps) {
    const s = store.readState(id);
    if (!s) throw new Error('Unknown incident id');
    const d = config?.dispatch;
    this.state = {
      ...s, protocol: PROTOCOL, pid: process.pid, startedAt: Date.now(), heartbeat: Date.now(),
      contacts: (config?.contacts ?? []).map(c => ({ id: c.id, name: c.name, status: 'waiting' })),
      dispatch: { status: 'off', mode: d?.mode ?? 'off' },
    };
    this.channels = (config?.contacts ?? []).map(c => deps.channel(c));
    this.endAt = Date.now() + 1000 * (s.kind === 'drill' ? 120 : config?.timing.endAfter ?? 1800);
    this.schedule(Date.now());
  }

  get dispatched() { return this.state.dispatch.status === 'sent'; }
  /** Once a monitoring service is involved, only the person can stand a real alert down. */
  get needsPin() { return this.state.kind === 'real' && ['contacting', 'sent'].includes(this.state.dispatch.status); }

  private schedule(now: number) {
    const { state: s, config: c } = this;
    if (!c) return;
    const t = c.timing;
    const sev = s.report.severity;
    if (!this.notified) {
      const at = now + 1000 * (sev === 'life_threatening' || s.kind === 'drill' ? 0 : sev === 'urgent' ? t.urgentCancel : t.concernCancel);
      s.contactsAt = Math.min(s.contactsAt ?? Infinity, at);
    }
    if (['contacting', 'sent', 'failed', 'cancelled'].includes(s.dispatch.status)) return;
    if (c.dispatch.mode === 'off') return;
    if (s.kind === 'drill' && c.dispatch.mode === 'live') { s.dispatch = { ...s.dispatch, status: 'skipped', detail: 'Drills never reach the live service' }; return; }
    if (sev === 'concern') { s.dispatch = { ...s.dispatch, status: 'skipped', detail: 'Not used for a concern' }; return; }
    if (sev === 'urgent' && s.dispatch.status === 'held') return;
    const at = now + 1000 * (sev === 'life_threatening' ? t.lifeCancel : t.dispatchAfterNoAnswer) + (sev === 'urgent' ? Math.max(0, (s.contactsAt ?? now) - now) : 0);
    s.dispatchAt = Math.min(s.dispatchAt ?? Infinity, at);
    s.dispatch = { ...s.dispatch, status: 'waiting', detail: undefined };
  }

  private log(type: string, detail?: unknown) { try { store.logEvent(this.state.id, type, detail); } catch { /* a full disk must not stop an alert */ } }
  private save() {
    this.state.heartbeat = Date.now();
    try { store.writeState(this.state); } catch { /* same reason */ }
  }
  private run1(job: Promise<unknown>) {
    const done = () => { this.jobs.delete(job); };
    this.jobs.add(job);
    job.then(done, done);
  }

  private cap(type: 'Alert' | 'Update' | 'Cancel', note?: string) {
    const sent = Date.now();
    const id = `${this.state.id}-${++this.capCount}`;
    const xml = toCap(this.state, this.state.report, this.config, { type, id, sent, ref: this.lastCap, note });
    this.lastCap = { id, sent };
    try { store.writeCap(this.state.id, xml); } catch { /* same reason */ }
    return xml;
  }

  private stopAlarm() {
    const running = this.alarm?.stop();
    this.alarm = undefined;
    if (this.state.alarm === 'playing') this.state.alarm = 'stopped';
    if (running) this.run1(running);
  }

  private setAlarm() {
    const { report, kind } = this.state;
    if (report.silent) { this.stopAlarm(); this.page?.close(); this.page = undefined; return; }
    if (this.alarm || this.config?.alarm.enabled === false) return;
    this.state.alarm = 'playing';
    const failed = (e?: unknown) => { this.state.alarm = 'failed'; this.log('alarm_failed', e && text(e)); };
    try {
      this.alarm = this.deps.alarm({
        text: alarmText(this.config, kind), volume: this.config?.alarm.volume ?? 100,
        seconds: kind === 'drill' ? 8 : this.config?.timing.alarmFor ?? 600,
      }, failed);
      this.log('alarm_started');
    } catch (e) { failed(e); }
  }

  private async notify(event: Notice['event'], t: Text, cap: string) {
    const s = this.state;
    const n: Notice = { ...t, event, incident: s.id, kind: s.kind, report: s.report, cap };
    const results = await Promise.all(this.channels.map(async (ch, i) => {
      const c = s.contacts[i]!;
      if (event === 'repeat' && c.status === 'acknowledged') return true;
      try {
        await retry(() => ch.send(n), this.deps.retryWaits);
        if (c.status !== 'acknowledged') { c.status = 'sent'; c.detail = undefined; }
        this.log('contact_sent', { contact: c.id, event });
        return true;
      } catch (e) {
        if (c.status === 'waiting') { c.status = 'failed'; c.detail = text(e); }
        this.log('contact_failed', { contact: c.id, event, error: text(e) });
        return false;
      }
    }));
    this.save();
    return results.some(Boolean);
  }

  private startContacts(now: number) {
    this.notified = true;
    const c = this.config!;
    this.nextRepeat = now + c.timing.repeatEvery * 1000;
    const cap = this.cap('Alert');
    this.run1(this.notify('raise', raiseText(c, this.state.report, this.state.kind), cap).then(reached => {
      // Nobody was reached, so there is no answer to wait for.
      if (!reached && this.state.dispatch.status === 'waiting') {
        this.state.dispatchAt = Math.min(this.state.dispatchAt ?? Infinity, Date.now());
        this.log('no_contact_reached');
      }
    }));
  }

  private startDispatch() {
    const { state: s } = this;
    const c = this.config!;
    s.dispatchAt = null;
    let recent = 0;
    try { recent = store.recentDispatches(); } catch { /* count as none */ }
    if (c.dispatch.mode === 'live' && recent >= DISPATCH_LIMIT) {
      s.dispatch = { ...s.dispatch, status: 'failed', detail: `Limit of ${DISPATCH_LIMIT} dispatches in 24 hours reached` };
      this.log('dispatch_limited');
      return;
    }
    this.tries++;
    s.dispatch = { ...s.dispatch, status: 'contacting', detail: undefined };
    this.run1((async () => {
      try {
        const ref = await retry(() => this.deps.dispatcher(c).send(s.report), this.deps.retryWaits);
        s.dispatch = { ...s.dispatch, status: 'sent', ref, detail: undefined };
        this.log('dispatch_sent', { mode: c.dispatch.mode, ref });
        if (c.dispatch.mode === 'live') try { store.recordDispatch(); } catch { /* the alert matters more */ }
      } catch (e) {
        this.log('dispatch_failed', text(e));
        // A lost connection may come back. A refused request will not change.
        const again = !(e instanceof HttpError && e.status < 500 && e.status !== 429) && this.tries < DISPATCH_TRIES && s.status === 'active';
        s.dispatch = { ...s.dispatch, status: again ? 'waiting' : 'failed', detail: text(e) + (again ? '. Trying again' : '') };
        if (again) s.dispatchAt = Date.now() + this.deps.dispatchRetryMs;
      }
      this.save();
    })());
  }

  private update(r: Report) {
    const s = this.state;
    const old = s.report;
    // An update can raise the severity but not lower it. Only a cancel stands an alert down.
    const severity = RANK[r.severity] >= RANK[old.severity] ? r.severity : old.severity;
    // Once anything is silent it stays silent, because noise could be what puts the person at risk.
    s.report = { ...r, severity, silent: r.silent || old.silent, place_id: r.place_id ?? old.place_id };
    this.log('updated', s.report);
    this.schedule(Date.now());
    this.setAlarm();
    if (this.notified) this.run1(this.notify('update', updateText(this.config!, s.report, s.kind), this.cap('Update')));
  }

  private async cancel(c: Cancel) {
    const s = this.state;
    if (this.needsPin && c.pin !== this.config!.dispatch.pin) {
      this.log('cancel_refused', { by: c.by, reason: c.reason });
      this.stopAlarm();
      this.save();
      return;
    }
    s.status = 'cancelled'; s.cancelledBy = c.by; s.cancelReason = c.reason; s.contactsAt = s.dispatchAt = null;
    this.log('cancelled', { by: c.by, reason: c.reason });
    this.save();
    this.stopAlarm();
    await Promise.allSettled([...this.jobs]);
    if (this.dispatched) {
      try {
        await retry(() => this.deps.dispatcher(this.config!).cancel(s.dispatch.ref!, this.config!.dispatch.pin), this.deps.retryWaits);
        s.dispatch = { ...s.dispatch, status: 'cancelled' };
      } catch (e) { s.dispatch.detail = `Could not cancel, so tell the operator: ${text(e)}`; }
      this.log('dispatch_after_cancel', s.dispatch);
    } else if (s.dispatch.status === 'waiting' || s.dispatch.status === 'held') s.dispatch.status = 'skipped';
    if (this.notified) await this.notify('cancel', cancelText(this.config!, c.reason, c.by, !!s.dispatch.ref, s.kind), this.cap('Cancel', c.reason));
  }

  private poll(now: number) {
    if (!this.notified || now - this.lastPoll < this.deps.pollMs) return;
    this.lastPoll = now;
    const s = this.state;
    this.channels.forEach((ch, i) => {
      const c = s.contacts[i]!;
      if (!ch.acknowledged || c.status !== 'sent') return;
      this.run1(ch.acknowledged(s.id, s.startedAt).then(yes => {
        if (!yes) return;
        c.status = 'acknowledged';
        this.log('contact_acknowledged', { contact: c.id });
        if (s.report.severity === 'urgent' && s.dispatch.status === 'waiting' && s.dispatchAt !== null) {
          s.dispatch = { ...s.dispatch, status: 'held', detail: `${c.name} is on it` };
          s.dispatchAt = null;
        }
        this.save();
      }, () => { /* try again on the next poll */ }));
    });
  }

  private async tick(): Promise<boolean> {
    const now = Date.now();
    const s = this.state;
    const gap = now - this.lastTick;
    this.lastTick = now;
    if (gap > SLEEP_GAP) {
      // The computer was asleep. Things may have changed, so give the cancel window again before anything new goes out.
      this.log('resumed_after_sleep', { seconds: Math.round(gap / 1000) });
      const wait = now + 1000 * (this.config?.timing.urgentCancel ?? 60);
      if (s.contactsAt !== null && !this.notified) s.contactsAt = Math.max(s.contactsAt, wait);
      if (s.dispatchAt !== null) s.dispatchAt = Math.max(s.dispatchAt, wait);
      if (gap > LONG_SLEEP && s.dispatch.status === 'waiting') {
        // Too old to send responders on. Contacts are still told.
        s.dispatchAt = null;
        s.dispatch = { ...s.dispatch, status: 'skipped', detail: 'The computer was asleep for over an hour' };
      }
      this.endAt += gap;
      this.stopAlarm();
      this.setAlarm();
    }
    for (const m of store.readInbox(s.id)) {
      if (m.type === 'update') this.update(m.report);
      else { await this.cancel(m.cancel); if (s.status !== 'active') return false; }
    }
    if (!this.notified && s.contactsAt !== null && now >= s.contactsAt) this.startContacts(now);
    if (now >= this.nextRepeat) {
      this.nextRepeat = ++this.round < this.config!.timing.repeatTimes && s.kind === 'real' ? now + this.config!.timing.repeatEvery * 1000 : Infinity;
      if (s.kind === 'real' && this.config!.timing.repeatTimes > 0 && !s.contacts.some(c => c.status === 'acknowledged'))
        this.run1(this.notify('repeat', raiseText(this.config!, s.report, s.kind), this.cap('Update')));
    }
    this.poll(now);
    if (s.dispatch.status === 'waiting' && s.dispatchAt !== null && now >= s.dispatchAt) this.startDispatch();
    if (now - s.heartbeat > 1000) this.save();
    const drillDone = s.kind === 'drill' && now > s.startedAt + 9000 && this.notified && !this.jobs.size && s.dispatchAt === null
      && s.contacts.every((c, i) => c.status === 'acknowledged' || c.status === 'failed' || !this.channels[i]!.acknowledged);
    if (now < this.endAt && !drillDone) return true;
    s.status = 'ended';
    return false;
  }

  async run(): Promise<State> {
    if (!store.claim(this.state.id)) throw new Error('Another process already runs this incident');
    let awake = () => {};
    try { awake = this.deps.keepAwake(); } catch { /* the alert matters more */ }
    this.log('started', { kind: this.state.kind, report: this.state.report });
    this.save();
    try {
      this.setAlarm();
      if (!this.state.report.silent) this.page = await this.deps.page?.(this).catch(e => { this.log('page_failed', text(e)); return undefined; });
      for (;;) {
        let more = true;
        try { more = await this.tick(); } catch (e) { this.log('tick_error', text(e)); }
        if (!more || this.state.status !== 'active') break;
        await new Promise(r => setTimeout(r, this.deps.tickMs));
      }
      this.stopAlarm();
      await Promise.allSettled([...this.jobs]);
    } finally {
      awake();
      this.state.finishedAt = Date.now();
      this.log('finished', { status: this.state.status });
      this.save();
      store.releaseLock(this.state.id);
      // The open page asks once a second, so this lets it show how things ended.
      if (this.page) { await new Promise(r => setTimeout(r, 2000)); this.page.close(); }
    }
    return this.state;
  }
}

