import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import * as store from '../src/store.js';
import { config, report, start, tempHome, until, wait } from './helpers.js';

beforeEach(tempHome);

test('nobody can be reached: dispatch goes out without waiting for an answer', async () => {
  const { w, done } = start(config({ timing: { dispatchAfterNoAnswer: 600 } }), report());
  w.fail.add('ann'); w.fail.add('bob');
  const s = await done;
  assert.equal(w.dispatched.length, 1);
  assert.deepEqual(s.contacts.map(c => c.status), ['failed', 'failed']);
});

test('one broken contact does not block the other', async () => {
  const { w, done } = start(config({ dispatch: { mode: 'off' } }), report());
  w.fail.add('ann');
  const s = await done;
  assert.deepEqual(s.contacts.map(c => c.status), ['failed', 'sent']);
});

test('a slow contact does not hold up dispatch', async () => {
  const { w, done } = start(config(), report({ severity: 'life_threatening' }), 'real', {
    // Finishes only after the dispatch, so waiting for it would make it fail.
    channel: () => ({ send: () => until(() => w.dispatched.length === 1) }),
  });
  assert.deepEqual((await done).contacts.map(c => c.status), ['sent', 'sent']);
});

test('silent: no alarm, and it cannot be made loud again', async () => {
  let pages = 0;
  const { w, id, done, engine } = start(config(), report({ silent: true }), 'real', { page: async () => { pages++; return { close() {} }; } });
  store.sendUpdate(id, report({ silent: false }));
  await done;
  assert.deepEqual([w.alarms, pages], [0, 0]);
  assert.equal(engine.state.report.silent, true);
});

test('an update can go silent but cannot lower the severity', async () => {
  const { w, id, done, engine } = start(config(), report({ severity: 'life_threatening' }));
  store.sendUpdate(id, report({ severity: 'concern', silent: true }));
  await done;
  assert.equal(engine.state.report.severity, 'life_threatening');
  assert.equal(w.stopped, 1);
});

test('a drill never reaches the live service, and is marked as a drill', async () => {
  const { w, id, engine, done } = start(config(), report({ severity: 'life_threatening' }), 'drill');
  await until(() => w.sent.length === 2);
  assert.match(w.sent[0]!.title, /^DRILL/);
  assert.match(w.sent[0]!.cap, /<status>Exercise<\/status>/);
  await wait(500);
  assert.equal(w.dispatched.length, 0);
  assert.equal(engine.state.dispatch.status, 'skipped');
  store.sendCancel(id, { by: 'person', reason: 'done' });
  await done;
});

test('nothing set up: the alarm still sounds', async () => {
  const { w, id, done } = start(undefined, report());
  await until(() => w.alarms === 1);
  store.sendCancel(id, { by: 'person', reason: 'ok' });
  assert.equal((await done).status, 'cancelled');
});

test('contacts are told again until someone answers', async () => {
  const { w, done } = start(config({ dispatch: { mode: 'off' }, timing: { repeatEvery: 0.2, repeatTimes: 2 } }), report());
  await done;
  assert.equal(w.sent.filter(n => n.event === 'repeat' && n.to === 'ann').length, 2);
});

test('live dispatch stops after two in 24 hours, contacts do not', async () => {
  store.recordDispatch(); store.recordDispatch();
  const { w, done } = start(config(), report({ severity: 'life_threatening' }));
  const s = await done;
  assert.equal(w.dispatched.length, 0);
  assert.match(s.dispatch.detail!, /Limit/);
  assert.equal(w.sent.length, 2);
});

test('a second report joins the first, but a real report replaces a drill', () => {
  const a = store.createIncident('real', report());
  assert.deepEqual(store.createIncident('real', report()), { id: a.id, joined: true });
  tempHome();
  const drill = store.createIncident('drill', report());
  const real = store.createIncident('real', report());
  assert.equal(real.joined, false);
  assert.notEqual(real.id, drill.id);
});

test('an incident whose process died does not block a new one', () => {
  const a = store.createIncident('real', report());
  store.writeState({ ...store.readState(a.id)!, pid: 2 ** 30 });
  assert.equal(store.createIncident('real', report()).joined, false);
});
