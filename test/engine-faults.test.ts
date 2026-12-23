import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { HttpError } from '../src/channels/http.js';
import { raise } from '../src/relay.js';
import * as store from '../src/store.js';
import { config, report, start, tempHome, until, wait } from './helpers.js';

beforeEach(tempHome);
const life = () => report({ severity: 'life_threatening' });

test('an update while the service is being contacted does not send a second dispatch', async () => {
  let sends = 0;
  const { id, done } = start(config(), life(), 'real', { dispatcher: () => ({ async send() { sends++; await wait(500); return 'r'; }, async cancel() {} }) });
  await until(() => sends === 1);
  store.sendUpdate(id, life());
  await done;
  assert.equal(sends, 1);
});

test('dispatch is tried again after a lost connection, but not after a refusal', async () => {
  for (const [error, status, more] of [[new Error('offline'), 'sent', true], [new HttpError(401, 'x'), 'failed', false]] as const) {
    let sends = 0;
    const { done } = start(config(), life(), 'real', { dispatcher: () => ({ async send() { if (++sends === 1) throw error; return 'r'; }, async cancel() {} }) });
    const s = await done;
    assert.equal(s.dispatch.status, status);
    assert.equal(sends, more ? 2 : 1);
  }
});

test('an alarm, page or keep-awake that breaks does not stop the contacts', async () => {
  const boom = () => { throw new Error('spawn failed'); };
  const { w, done } = start(config(), life(), 'real', { alarm: boom, keepAwake: boom, page: async () => boom() });
  const s = await done;
  assert.equal(w.sent.length, 2);
  assert.equal(s.alarm, 'failed');
});

test('an alarm that cannot be stopped cleanly does not crash the relay', async () => {
  const { w, id, done } = start(config(), life(), 'real', { alarm: () => ({ stop: () => Promise.reject(new Error('stuck')) }) });
  await until(() => w.sent.length === 2);
  // With the PIN, because a slow computer may already have reached the dispatch step.
  store.sendCancel(id, { by: 'person', reason: 'ok', pin: '1234' });
  assert.equal((await done).status, 'cancelled');
});

test('messages are acted on once, even if their files cannot be deleted', async () => {
  const { id, w, done } = start(config(), life());
  const real = fs.rmSync;
  const rm = mock.method(fs, 'rmSync', (f: fs.PathLike, o?: fs.RmOptions) => {
    if (String(f).includes('inbox')) throw new Error('EBUSY');
    real(f, o);
  });
  try {
    await until(() => w.sent.length === 2);
    store.sendUpdate(id, life());
    await until(() => w.sent.length === 4);
    await wait(100);
    assert.equal(w.sent.length, 4);
    store.sendCancel(id, { by: 'person', reason: 'ok', pin: '1234' });
    assert.equal((await done).status, 'cancelled');
  } finally { rm.mock.restore(); }
});

test('a damaged inbox message does not hold up the alert', async () => {
  const { id, w, done } = start(config(), report());
  const inbox = path.join(store.dirOf(id), 'inbox');
  fs.mkdirSync(inbox, { recursive: true });
  fs.writeFileSync(path.join(inbox, '1.json'), '{broken');
  fs.writeFileSync(path.join(inbox, '2.json'), '{"type":"update","report":{"address":"x"}}');
  await done;
  assert.equal(w.sent.length, 2);
  assert.ok(store.inboxEmpty(id));
});

test('after a nap the cancel window starts again, after a long sleep nobody is dispatched', async () => {
  for (const [minutes, dispatched] of [[10, 1], [120, 0]] as const) {
    const { w, engine, done } = start(config({ timing: { lifeCancel: 0.6, endAfter: 3 } }), life());
    await until(() => w.sent.length === 2);
    (engine as unknown as { lastTick: number }).lastTick -= minutes * 60_000;
    await until(() => w.alarms === 2);
    assert.equal(w.dispatched.length, 0);
    await wait(1000);
    store.sendCancel(engine.state.id, { by: 'person', reason: 'ok', pin: '1234' });
    await done;
    assert.equal(w.dispatched.length, dispatched, `${minutes} minutes`);
  }
});

test('an update without a place keeps the place from before', async () => {
  const { id, engine, done } = start(config(), report({ place_id: 'work' }));
  store.sendUpdate(id, report());
  await done;
  assert.equal(engine.state.report.place_id, 'work');
});

test('a drill leaves a running alert alone', async () => {
  const { id, engine, w } = start(config({ dispatch: { mode: 'off' }, timing: { concernCancel: 60, endAfter: 5 } }), report({ severity: 'concern' }));
  const r = await raise('drill', life());
  assert.match(r.gaps.join(), /drill was not started/);
  await wait(100);
  assert.equal(engine.state.report.severity, 'concern');
  store.sendCancel(id, { by: 'person', reason: 'ok' });
  await until(() => engine.state.finishedAt);
  assert.equal(w.sent.length, 0);
});

test('an incident can only be run once', async () => {
  const { id, done } = start(config({ timing: { endAfter: 1 } }), report());
  assert.equal(store.claim(id), false);
  await done;
});

test('if the alert cannot be saved, the alarm still sounds', async () => {
  const file = path.join(process.env.OPEN_MAYDAY_HOME!, 'a-file');
  fs.writeFileSync(file, '');
  process.env.OPEN_MAYDAY_HOME = path.join(file, 'home');
  const played: number[] = [];
  const alarm = (o: { volume: number }) => { played.push(o.volume); return { async stop() {} }; };
  assert.equal((await raise('real', life(), alarm)).status, 'failed');
  assert.deepEqual(played, [100]);
  const drill = await raise('drill', life(), alarm);
  assert.match(drill.next.join(), /only a drill/);
  assert.doesNotMatch(drill.next.join(), /now/);
  played.pop();
  await raise('real', report({ silent: true }), alarm);
  assert.equal(played.length, 1);
});
