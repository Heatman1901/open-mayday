import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import * as store from '../src/store.js';
import { config, report, start, tempHome, until } from './helpers.js';

beforeEach(tempHome);
// These compare recorded times. Looking at what has happened "so far" fails when the computer is busy.

test('life-threatening: alarm and contacts at once, dispatch after the cancel window', async () => {
  const { w, done } = start(config(), report({ severity: 'life_threatening' }));
  const s = await done;
  assert.equal(s.status, 'ended');
  assert.deepEqual([w.alarms, w.sent.length, w.dispatched.length], [1, 2, 1]);
  assert.ok(w.sent.every(n => n.at <= w.dispatchedAt[0]!));
  assert.ok(w.dispatchedAt[0]! - s.startedAt >= 295);
});

test('urgent: contacts wait for the cancel window, dispatch waits for an answer', async () => {
  const { w, done } = start(config(), report());
  const s = await done;
  assert.deepEqual([w.sent.length, w.dispatched.length], [2, 1]);
  assert.ok(w.sent.every(n => n.at - s.startedAt >= 295));
  assert.ok(w.dispatchedAt[0]! - s.startedAt >= 795);
});

test('urgent: a contact who answers holds the dispatch', async () => {
  const { w, done } = start(config(), report());
  w.acks.add('ann');
  const s = await done;
  assert.equal(w.dispatched.length, 0);
  assert.equal(s.dispatch.status, 'held');
  assert.equal(s.contacts[0]!.status, 'acknowledged');
});

test('life-threatening: a contact who answers does not stop the dispatch', async () => {
  const { w, done } = start(config(), report({ severity: 'life_threatening' }));
  w.acks.add('ann');
  await done;
  assert.equal(w.dispatched.length, 1);
});

test('a held dispatch starts again if things turn life-threatening', async () => {
  const { w, id, done, engine } = start(config({ timing: { endAfter: 2.5 } }), report());
  w.acks.add('ann');
  await until(() => engine.state.dispatch.status === 'held');
  store.sendUpdate(id, report({ severity: 'life_threatening' }));
  await done;
  assert.equal(w.dispatched.length, 1);
  assert.ok(w.sent.some(n => n.event === 'update'));
});

test('concern: never dispatches', async () => {
  const { w, done } = start(config(), report({ severity: 'concern' }));
  const s = await done;
  assert.equal(w.sent.length, 2);
  assert.equal(w.dispatched.length, 0);
  assert.equal(s.dispatch.status, 'skipped');
});

test('cancel inside the window: nobody is contacted', async () => {
  const { w, id, done } = start(config(), report());
  store.sendCancel(id, { by: 'agent', reason: 'They said they are fine' });
  const s = await done;
  assert.equal(s.status, 'cancelled');
  assert.deepEqual([w.sent.length, w.dispatched.length, w.stopped], [0, 0, 1]);
  assert.equal(store.activeIncident(), undefined);
});

test('cancel after contacts were told: they get a follow-up', async () => {
  const { w, id, done } = start(config({ timing: { lifeCancel: 60 } }), report({ severity: 'life_threatening' }));
  await until(() => w.sent.length === 2);
  store.sendCancel(id, { by: 'agent', reason: 'They woke up' });
  await done;
  const last = w.sent.filter(n => n.event === 'cancel');
  assert.equal(last.length, 2);
  assert.match(last[0]!.body, /still check/);
  assert.equal(w.dispatched.length, 0);
});

for (const [who, pin, stopped] of [['agent', undefined, false], ['person', '0000', false], ['person', '1234', true]] as const)
  test(`after dispatch, cancel by ${who} with PIN ${pin}: the alert ${stopped ? 'ends' : 'goes on'}`, async () => {
    const { w, id, done, engine } = start(config({ timing: { endAfter: 1 } }), report({ severity: 'life_threatening' }));
    await until(() => engine.dispatched);
    store.sendCancel(id, { by: who, reason: 'ok', pin });
    const s = await done;
    assert.equal(w.dispatchCancelled.length, stopped ? 1 : 0);
    assert.equal(s.status, stopped ? 'cancelled' : 'ended');
    assert.equal(s.dispatch.status, stopped ? 'cancelled' : 'sent');
  });
