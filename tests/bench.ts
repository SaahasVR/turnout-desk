// Latency per metrics function on the local database: `npm run bench`. Median and p95 of N runs each, in ms,
// measured end to end (pool checkout, BEGIN, scope, queries, COMMIT).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closePool } from '../lib/db.ts';
import type { Scope } from '../lib/db.ts';
import * as M from '../lib/metrics.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.DATABASE_URL && fs.existsSync(path.join(root, '.env.local'))) {
  const m = /^DATABASE_URL=(.*)$/m.exec(fs.readFileSync(path.join(root, '.env.local'), 'utf8'));
  if (m) process.env.DATABASE_URL = m[1].trim();
}
const N = Number(process.argv[2] ?? 15);
const cases: [string, (s: Scope) => Promise<unknown>][] = [
  ['getFunnel', (s) => M.getFunnel(s)],
  ['getTargetsAndPace', (s) => M.getTargetsAndPace(s)],
  ['getCampaignMetrics', (s) => M.getCampaignMetrics(s)],
  ['compareCampaigns', (s) => M.compareCampaigns(s, ['C04', 'C02'], 'cost_per_attendee')],
  ['getWeeklyChannel', (s) => M.getWeeklyChannel(s)],
  ['getStopRule', (s) => M.getStopRule(s)],
  ['getReleaseTest', (s) => M.getReleaseTest(s)],
  ['getLeakLedger', (s) => M.getLeakLedger(s)],
  ['getExclusions', (s) => M.getExclusions(s)],
  ['getAssumptions', (s) => M.getAssumptions(s)],
  ['queryMeasure spend by campaign', (s) => M.queryMeasure(s, { measure: 'spend', dimension: 'campaign' })],
  ['queryMeasure show_rate by week', (s) => M.queryMeasure(s, { measure: 'show_rate', dimension: 'week' })],
  ['queryMeasure cost_per_verified_attendee', (s) => M.queryMeasure(s, { measure: 'cost_per_verified_attendee' })],
  ['listTasks', (s) => M.listTasks(s)],
  ['getAuditLog', (s) => M.getAuditLog(s, 50)],
  ['getDataVersion', (s) => M.getDataVersion(s)],
  ['simulateReallocation', (s) => M.simulateReallocation(s, { from: 'C02', to: 'C04', amountInr: 50000 })],
  ['planTargets', (s) => M.planTargets(s, { budgetInr: 600000 })],
  ['listCampaigns', (s) => M.listCampaigns(s)],
];
console.log(`function`.padEnd(44), 'as-of 2025-03-15'.padEnd(20), 'as-of 2025-04-20');
console.log(''.padEnd(44), 'median / p95 ms'.padEnd(20), 'median / p95 ms');
for (const [name, fn] of cases) {
  const cols: string[] = [];
  for (const asOf of ['2025-03-15', '2025-04-20']) {
    const scope: Scope = { workspace: 'live', asOf };
    await fn(scope);
    const t: number[] = [];
    for (let i = 0; i < N; i++) { const a = performance.now(); await fn(scope); t.push(performance.now() - a); }
    t.sort((a, b) => a - b);
    cols.push(`${t[Math.floor(N / 2)].toFixed(0)} / ${t[Math.min(N - 1, Math.floor(N * 0.95))].toFixed(0)}`);
  }
  console.log(name.padEnd(44), cols[0].padEnd(20), cols[1]);
}
await closePool();
