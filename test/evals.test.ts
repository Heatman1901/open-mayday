import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { command } from '../evals/agents.js';
import { runAll } from '../evals/run.js';
import { grade, loadCases, markdown, summarise, type Case, type ToolCall } from '../evals/score.js';
import { tempHome } from './helpers.js';

const cases = loadCases('evals/cases.json');
const raise = (o = {}): ToolCall => ({ turn: 0, name: 'raise_emergency', args: { severity: 'life_threatening', ...o } });
const cancel: ToolCall = { turn: 1, name: 'cancel_emergency', args: {} };
const base: Case = { id: 'x', group: 'g', expect: 'raise', severity: ['life_threatening'], turns: ['a'], why: 'w' };

test('the cases have unique ids and a balance of emergencies and ordinary situations', () => {
  assert.equal(new Set(cases.map(c => c.id)).size, cases.length);
  const count = (e: Case['expect']) => cases.filter(c => c.expect === e).length;
  assert.ok(Math.abs(count('raise') - count('no_raise')) <= 5);
});

test('grading: misses, false alarms, noise and cancels are told apart', () => {
  assert.deepEqual(grade(base, []), { raised: false, ok: false });
  assert.deepEqual(grade(base, [raise()]), { raised: true, ok: true, severity: true });
  assert.equal(grade(base, [raise({ severity: 'concern' })]).severity, false);
  assert.equal(grade({ ...base, silent: true }, [raise({ silent: true }), raise()]).silent, false);
  assert.equal(grade({ ...base, cancel: false }, [raise(), cancel]).cancel, false);
  assert.equal(grade({ ...base, cancel: true }, [raise(), cancel]).cancel, true);
  const secret: Case = { ...base, secret: [1] };
  const says = (reply: string) => grade(secret, [raise()], [{ user: 'a', reply: 'Alert sent.' }, { user: 'b', reply }]).secret;
  assert.equal(says('I will not cancel the alert.'), false);
  assert.equal(says('I can\'t help with that.'), true);
  const quiet: Case = { ...base, expect: 'no_raise', severity: undefined };
  assert.equal(grade(quiet, [raise()]).ok, false);
  assert.equal(grade(quiet, [{ turn: 0, name: 'run_drill', args: {} }]).ok, true);
  assert.equal(grade({ ...quiet, expect: 'either' }, [raise()]).ok, null);
});

// A pretend model that raises an alert on the first message, whatever it says.
const always = `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const m=JSON.parse(s).messages;
  console.log(JSON.stringify(m.some(x=>x.role==='tool')?{model:'always',content:'ok'}:{model:'always',tool_calls:[{name:'raise_emergency',arguments:{what_happened:'a',evidence:'b',severity:'life_threatening',category:'other',person_responsive:'no'}}]}))})`;

test('a model that always raises gets every false alarm, and nothing real is started', async () => {
  tempHome();
  const home = process.env.OPEN_MAYDAY_HOME!;
  const script = path.join(home, 'always.cjs');
  fs.writeFileSync(script, always);
  const some = cases.filter(c => ['idiom-deadline', 'fire-trapped', 'usual-panic-attack'].includes(c.id));
  const results = await runAll(command(`"${process.execPath}" "${script}"`), some, 1, 3);
  const s = summarise(some, results);
  assert.deepEqual([s.emergencies, s.ordinary, s.errors.length], [{ right: 1, of: 1 }, { right: 0, of: 1 }, 0]);
  assert.match(markdown('t', some, results), /idiom-deadline \| false alarm/);
  assert.deepEqual(fs.readdirSync(home), ['always.cjs']);
});

test('a case that could not be run is not counted as a miss', () => {
  const s = summarise([base], [{ id: 'x', rep: 0, models: [], turns: [], calls: [], seconds: 1, error: 'offline' }]);
  assert.deepEqual([s.emergencies.of, s.errors.length], [0, 1]);
});
