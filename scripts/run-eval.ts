// npm run eval : runs the 45 evaluation questions in instant-answer mode against a local database and writes
// eval/results.instant.json and eval/RESULTS.md. Uses the separate test database unless EVAL_USE_DEV_DB=1.
//   node scripts/run-eval.ts [ids...] [--verbose]
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { ROOT, useTestDatabase } from '../tests/helpers.ts';

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const only = args.filter((a) => !a.startsWith('--'));

if (process.env.EVAL_USE_DEV_DB === '1') {
  for (const line of fs.existsSync(path.join(ROOT, '.env.local')) ? fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8').split('\n') : []) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
} else await useTestDatabase();
delete process.env.GEMINI_API_KEY; // instant answers only

const { closePool } = await import('../lib/db.ts');
const { askUsher } = await import('../lib/usher/index.ts');
const { runEval, reportMarkdown } = await import('../lib/usher/eval.ts');

const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/questions.json'), 'utf8'));
const report = await runEval(file.questions, {
  ask: (req) => askUsher(req, { llm: null }),
  allowEdits: true,
  where: process.env.EVAL_USE_DEV_DB === '1' ? 'local development database' : 'local test database',
  only: only.length ? only : undefined,
  onResult: (r) => {
    console.log(`${r.skipped ? 'SKIP' : r.passed ? 'pass' : 'FAIL'}  ${r.id}  ${r.category}  (${r.ms} ms)`);
    if (verbose || (!r.passed && !r.skipped)) {
      console.log(`      Q: ${r.question}`);
      console.log(`      A: ${r.answer.replace(/\n/g, '\n         ')}`);
      for (const f of r.failures) console.log(`      x ${f.rule}: ${f.detail}`);
      if (r.trapsMatched.length) console.log(`      trap: ${r.trapsMatched.join('; ')}`);
    }
  },
});
console.log('\nInstant answers, pass rate by category');
for (const c of report.byCategory) console.log(`  ${c.category.padEnd(24)} ${c.passed}/${c.n}`);
console.log(`  ${'Total'.padEnd(24)} ${report.total.passed}/${report.total.n}`);
if (!only.length) {
  let commit = '';
  try { commit = execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim(); } catch { /* not a git checkout */ }
  fs.writeFileSync(path.join(ROOT, 'eval/results.instant.json'), JSON.stringify({ ...report, commit }, null, 1) + '\n');
  fs.writeFileSync(path.join(ROOT, 'eval/RESULTS.md'), reportMarkdown(report, commit));
  console.log('\nWrote eval/results.instant.json and eval/RESULTS.md');
}
await closePool();
process.exit(report.total.passed === report.total.n ? 0 : 1);
