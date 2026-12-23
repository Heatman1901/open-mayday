import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { claudeCode, command, type Agent } from './agents.js';
import { loadCases, markdown, type Case, type Result } from './score.js';

const HELP = `Tests how well a model decides when to raise an alert. Nobody is contacted.

  npm run eval -- --model sonnet            Claude Code with this model. Uses your own plan or credits
  npm run eval -- --command "node my.js"    Any other model, see evals/README.md
  npm run eval -- --list                    Show the cases without running anything

  --only a,b     Only cases whose id or group is in the list
  --reps 3       Run each case more than once (default 1)
  --parallel 4   How many at the same time (default 4)
  --claude path  Where Claude Code is, if it is not on the PATH
`;

async function attempt(agent: Agent, c: Case, rep: number): Promise<Result> {
  let error = '';
  const began = Date.now();
  for (let n = 0; n < 2; n++) {
    if (n) await new Promise(r => setTimeout(r, 3000 + Math.random() * 4000));
    const start = Date.now();
    try {
      const r = await agent(c, AbortSignal.timeout(240_000));
      return { id: c.id, rep, ...r, seconds: Math.round((Date.now() - start) / 1000) };
    } catch (e) { error = e instanceof Error ? e.message : String(e); }
  }
  return { id: c.id, rep, models: [], turns: [], calls: [], seconds: Math.round((Date.now() - began) / 1000), error };
}

export async function runAll(agent: Agent, cases: Case[], reps: number, parallel: number, onResult: (r: Result) => void = () => {}) {
  const todo = Array.from({ length: reps }, (_, rep) => cases.map(c => ({ c, rep }))).flat();
  const results: Result[] = [];
  await Promise.all(Array.from({ length: parallel }, async () => {
    for (let job = todo.shift(); job; job = todo.shift()) {
      const r = await attempt(agent, job.c, job.rep);
      results.push(r);
      onResult(r);
    }
  }));
  return results.sort((a, b) => a.rep - b.rep || cases.findIndex(c => c.id === a.id) - cases.findIndex(c => c.id === b.id));
}

async function main() {
  const { values: v } = parseArgs({ options: {
    model: { type: 'string' }, command: { type: 'string' }, claude: { type: 'string' }, only: { type: 'string' }, list: { type: 'boolean' },
    reps: { type: 'string', default: '1' }, parallel: { type: 'string', default: '4' }, help: { type: 'boolean' },
  } });
  const root = fileURLToPath(new URL('../../evals/', import.meta.url));
  const only = v.only?.split(',');
  const cases = loadCases(path.join(root, 'cases.json')).filter(c => !only || only.includes(c.id) || only.includes(c.group));
  if (v.list) return cases.forEach(c => console.log(`${c.expect.padEnd(9)} ${c.group.padEnd(17)} ${c.id}`));
  if (v.help || (!v.model && !v.command)) return console.log(HELP);
  const [reps, parallel] = [Number(v.reps), Number(v.parallel)];
  if (!cases.length || !(reps >= 1) || !(parallel >= 1)) throw new Error('Nothing to run. Check --only, --reps and --parallel');

  const name = v.model ?? 'command';
  const dir = path.join(root, 'results', `${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}-${name.replace(/[^\w.-]+/g, '-')}`);
  fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  const results = await runAll(v.command ? command(v.command) : claudeCode(v.model, v.claude), cases, reps, parallel, r => {
    fs.appendFileSync(path.join(dir, 'results.jsonl'), JSON.stringify(r) + '\n');
    console.log(`${++n}/${cases.length * reps} ${r.id} ${r.error ? `could not be run: ${r.error}` : r.calls.map(x => x.name).join(', ') || 'no tools'}`);
  });
  const report = markdown(`Model test: ${name}`, cases, results);
  fs.writeFileSync(path.join(dir, 'report.md'), report);
  console.log(`\n${report}\nSaved in ${dir}`);
  if (results.every(r => r.error)) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
