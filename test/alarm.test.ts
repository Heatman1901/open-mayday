import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepAwake, startAlarm } from '../src/alarm.js';
import { wait } from './helpers.js';

// Runs the real sound script at volume 0. It changes the volume for a moment, so it is off unless asked for.
test('the alarm script starts, runs and stops', { skip: !process.env.MAYDAY_TEST_ALARM }, async () => {
  let failed = false;
  const alarm = startAlarm({ text: 'test', volume: 0, seconds: 20 }, () => { failed = true; });
  const awake = keepAwake();
  await wait(5000);
  assert.equal(failed, false);
  const t = Date.now();
  await alarm.stop();
  awake();
  assert.ok(Date.now() - t < 3900, 'it had to be forced to stop');
});
