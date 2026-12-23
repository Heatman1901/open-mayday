import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { keepAwake, startAlarm } from '../src/alarm.js';
import { wait } from './helpers.js';

// Runs the real sound script at volume 0. It changes the volume for a moment, so it is off unless asked for.
test('the alarm script starts, runs, stops and puts the volume back', { skip: !process.env.MAYDAY_TEST_ALARM }, async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'om-alarm-')), 'steps.txt');
  process.env.MAYDAY_STEPS = file;
  const steps = () => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
  let failed = false;
  const alarm = startAlarm({ text: 'test', volume: 0, seconds: 60 }, () => { failed = true; });
  const awake = keepAwake();
  // A slow computer can need many seconds to start PowerShell.
  for (let i = 0; i < 300 && !failed && !steps().includes('running'); i++) await wait(100);
  assert.match(steps(), /running/);
  await wait(2000);
  assert.equal(failed, false, steps());
  const asked = new Date().toISOString();
  await alarm.stop();
  awake();
  assert.match(steps(), /volume restored/, `it had to be forced to stop, asked at ${asked}:\n${steps()}`);
});
