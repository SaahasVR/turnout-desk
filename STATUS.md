# Turnout Desk: data layer status

Scope of this file: the data foundation (seed, schema, metric views, `lib/db.ts`, `lib/metrics.ts`, `lib/edits.ts`, tests).
The dashboard and Usher are built on top of it and are not described here.

## Run it locally

```bash
# 1. Throwaway Postgres 16 cluster (Postgres will not run as root, hence runuser)
PGD=/tmp/turnout-pg
mkdir -p $PGD && chown postgres $PGD
runuser -u postgres -- /usr/lib/postgresql/16/bin/initdb -D $PGD/data -A trust -U postgres -E UTF8 --locale=C     # first time only
runuser -u postgres -- /usr/lib/postgresql/16/bin/pg_ctl -D $PGD/data -l $PGD/log \
  -o "-p 54329 -c listen_addresses=127.0.0.1 -c unix_socket_directories=$PGD -c fsync=off" -w start
psql -h 127.0.0.1 -p 54329 -U postgres -c "create database turnout"                                              # first time only

# 2. Connection string (git-ignored)
echo "DATABASE_URL=postgres://postgres@127.0.0.1:54329/turnout" > .env.local

# 3. Install, set up, test, run
npm install
npm run db:setup          # schema + seed (first run) + views; safe to repeat
npm test                  # creates and uses a separate database "turnout_test"; about 80 s
npm run bench             # latency per function
npm run dev               # http://localhost:3000 and /api/health
npm run build && npm start
```

The cluster does not survive a sandbox restart: if nothing listens on 54329, run the `pg_ctl ... start` line again
(the data directory under /tmp usually survives; if not, repeat the first-time lines and `npm run db:setup`).

Other scripts: `npm run seed:export` (workbook to `db/seed/*.csv`), `npm run oracle` (workbook to
`tests/oracle/expected.json`), `npm run db:setup:force` (reload the seed, discarding Working-copy edits),
`npm run typecheck`. Both Python scripts read `/home/claude/data/Attendee_Dataset.xlsx` by default; pass another
path as the first argument or set `WORKBOOK`. The workbook itself is not in the repository.

## Deploying

- Vercel build command `npm run build` runs `node scripts/db-setup.mjs --if-configured` and then `next build`.
  With `DATABASE_URL` set it sets up the database first; without it, it logs
  `[db-setup] DATABASE_URL is not set: skipping database setup` and builds anyway. `SKIP_DB_SETUP=1` skips it too.
- **`DATABASE_URL` must be available to the build step on Vercel**, because that is where production is seeded.
  If the database is unreachable at build time the build fails (on purpose).
- Setup runs in one transaction under an advisory transaction lock, so it works through Neon's pooled connection and
  two builds cannot collide. First run about 1 s locally for 27,969 rows (JSON bulk insert, 4,000 rows a statement),
  later runs about 50 ms to 600 ms.
- Versioning: `app.meta.seed_version` is a hash of `db/seed/manifest.json`. Same version: source tables, Working-copy
  edits, tasks and audit log are left alone and only the `sem` views are dropped and re-created. Different version (or
  `--force-reseed`): source tables are reloaded, the Working copy is re-copied, campaign fields, assumptions and
  reopenings go back to defaults; tasks and the audit log are still kept.
- JIT must be off for these views (it cost 4 s on one query). `withScope` turns it off per transaction, so nothing
  needs configuring on Neon. Anyone querying `sem.*` by hand should `set jit = off` first.

## What works

- `db/seed/*.csv`: the nine data sheets exported verbatim (duplicates kept, timestamps with +05:30), with a manifest of
  row counts and SHA-256 hashes that setup verifies.
- `db/schema.sql`: `src.*` (raw rows per workspace `original` | `live`), `app.*` (assumptions, tasks, campaign_meta,
  audit_log, meta, channel_reopen). A trigger rejects any write to `workspace_id = 'original'` outside the seed loader.
- `db/views.sql`: `sem.people, registration_status, checkins, attendees, registrations_base, registrations,
  campaign_daily, interactions, targets, targets_current, campaigns, event, assumptions, campaign_metrics, funnel,
  exclusions, row_counts, stop_rule_readings, stop_rule_status, release_test, leak_ledger, weekly_channel`. All read
  the workspace and as-of date from two transaction settings.
- `lib/db.ts`, `lib/metrics.ts`, `lib/edits.ts` as below. `/api/health` and a placeholder home page.
- Tests: 191 passing, 0 failing; 49,308 values compared with the pandas oracle (every metrics function, six as-of
  dates, Original and a fresh Working copy). Every expected figure in BUILD_SPEC.md is reproduced; no discrepancy.

## Decisions the two engineers need to know

1. **Nothing is rounded.** Rates are fractions (0.6875), money is rupees as floats or integers; format in the UI.
   A rate with a zero denominator is `null`.
2. **Assumptions have a default and an editable value.** The Original always reads the default, the Working copy reads
   the edited value. So editing the stop line never changes Original numbers.
3. **Reset** restores the Working copy rows, assumptions and campaign fields (status, owner, planned budget, tag, notes)
   and clears reopenings. Tasks and the audit log survive. The contract did not say whether campaign fields and
   assumptions reset; I chose yes, so that "Reset to Original" means what it says.
4. **Reopening needs the date being viewed**: `reopenChannel({ campaignId, asOf })`. The channel then shows the band of
   its latest reading and stops again only after two further Sunday readings over the line, both after that date.
   Snapshots earlier than the reopening date, and the Original, still show it stopped. Stop-rule status values:
   `'stopped'` (latched) or the band `'scale' | 'change' | 'stop'` (`'stop'` = latest reading over the line but not
   latched) or `'no reading'`; use the `latched` boolean rather than comparing strings.
5. **One deliberate exception to the as-of rule**, required by the contract: `unspentAfterFire` counts spend dated after
   the stop through the latest data, so it includes days after the as-of date. `spentAfterFireToAsOf` is the as-of
   version. Show the first one labelled as hindsight. `getExclusions().rawRows` (raw table sizes) is also not as-of.
6. **One data version counter** for everything (edits, tasks, reopen, reset). `meta.dataVersion` is the same number on
   both workspaces.
7. `getExclusions` counts honour the as-of date (the prototype counted the whole workspace).
8. Campaign arguments accept an id (`'C03'`) or the exact name in any case (`'creator partners'`).
9. `simulateReallocation` accepts `from: null` for new money (the "budget just went up Rs 60,000" question).
10. Edits carry a daily cap (`EDIT_DAILY_LIMIT`, default 2000 audit rows in 24 hours; reset is exempt) and throw
    `EditLimitError`. Bad input throws `ValidationError` (`.name === 'ValidationError'`, `.field`), with a plain message
    that can be shown as is.
11. Inside `lib/` and `tests/`, relative imports carry the `.ts` extension so that Node can run them without a build
    step. From `app/` use `@/lib/metrics` and `@/lib/edits` as usual.

## Not done

- Setup "on first request" is not wired: the database is set up at build time (or by `npm run db:setup`). If it is
  missing, `/api/health` returns 503 with a hint. `runSetup()` is exported from `scripts/db-setup.mjs` if a route
  should call it, but the seed CSVs would then need adding to the Vercel function bundle.
- No add or delete of daily rows, no appending a new targets version, no editing registrations or check-ins: only the
  eight edit functions in the contract.
- Nothing was run against Neon (no route from the sandbox). Local Postgres 16 only.
- Latency was measured on local Postgres only; add network round trips on Neon (each function makes 4 to 7).

## Latency (local Postgres 16, Working copy, median / p95 of 15 runs, ms, end to end)

Re-run with `npm run bench`.

```
function                                     as-of 2025-03-15     as-of 2025-04-20
                                             median / p95 ms      median / p95 ms
getFunnel                                    77 / 108             214 / 240
getTargetsAndPace                            61 / 103             118 / 177
getCampaignMetrics                           113 / 169            146 / 233
compareCampaigns                             65 / 107             98 / 189
getWeeklyChannel                             55 / 90              89 / 104
getStopRule                                  96 / 151             246 / 429
getReleaseTest                               27 / 43              50 / 60
getLeakLedger                                100 / 137            154 / 217
getExclusions                                33 / 36              52 / 57
getAssumptions                               1 / 2                1 / 7
queryMeasure spend by campaign               6 / 7                5 / 6
queryMeasure show_rate by week               142 / 158            157 / 287
queryMeasure cost_per_verified_attendee      16 / 17              42 / 72
listTasks                                    1 / 3                1 / 1
getAuditLog                                  1 / 2                0 / 0
getDataVersion                               1 / 2                1 / 1
simulateReallocation                         95 / 124             194 / 242
planTargets                                  2 / 4                2 / 4
listCampaigns                                1 / 3                1 / 1
```

## API

All metric functions: `import { ... } from '@/lib/metrics'`. First argument is always
`scope: { workspace: 'original' | 'live'; asOf: 'YYYY-MM-DD' }`. Every result has
`meta: { workspace, asOf, dataVersion, rowCounts: Record<string, number>, filters: string[] }`.
Every type named below is exported from the same file.

```ts
// lib/db.ts
type Workspace = 'original' | 'live';
interface Scope { workspace: Workspace; asOf: string }
const DATA_START = '2025-01-15', DATA_END = '2025-04-20';
const DEFAULT_SCOPE: Scope;                       // { workspace: 'original', asOf: '2025-04-20' }
class ValidationError extends Error { code: 'validation'; field?: string }
function normalizeScope(scope?: Partial<Scope> | null): Scope;     // validates; fills defaults
function isValidDate(value: unknown): value is string;
function getPool(): Pool;
function closePool(): Promise<void>;
function withScope<T>(scope: Scope, fn: (db: ScopedClient) => Promise<T>, options?: { readOnly?: boolean }): Promise<T>;
//   one transaction; sets app.workspace_id and app.as_of for it; read-only unless readOnly: false

// lib/metrics.ts
function getFunnel(scope: Scope): Promise<FunnelResult>;                       // { funnel: Funnel, meta }
function getTargetsAndPace(scope: Scope): Promise<TargetsAndPaceResult>;       // { inForce, actuals, attainment, budget, projection, versions, event, meta }
function getCampaignMetrics(scope: Scope, campaignId?: string | null): Promise<CampaignMetricsResult>;   // { campaigns: CampaignMetrics[], totals, meta }
function compareCampaigns(scope: Scope, ids: string[], measure: string): Promise<CompareCampaignsResult>; // { measure, rows, best, worst, difference, meta }
function getWeeklyChannel(scope: Scope, campaignId?: string | null, from?: string | null, to?: string | null): Promise<WeeklyChannelResult>; // { rows, totals, meta }
function getStopRule(scope: Scope, campaignId?: string | null): Promise<StopRuleResult>;   // { status: StopRuleStatus[], readings: StopRuleReading[], lines, totalUnspentAfterFire, formula, meta }
function getReleaseTest(scope: Scope): Promise<ReleaseTestResult>;             // { checkpoints: ReleaseCheckpoint[2], pooledChannels, excludedChannels, kind, note, meta }
function getLeakLedger(scope: Scope): Promise<LeakLedgerResult>;               // { rows: LeakLedgerRow[], total: LeakLedgerRow, eventStarted, meta }
function getExclusions(scope: Scope): Promise<ExclusionsResult>;               // { rows: { ruleKey, rule, n }[], rawRows, meta }
function getAssumptions(scope: Scope): Promise<AssumptionsResult>;             // { assumptions: Assumption[], meta }
function queryMeasure(scope: Scope, args: QueryMeasureArgs): Promise<QueryMeasureResult>;
//   args: { measure: string; dimension?: Dimension | null; filters?: MeasureFilters | null; from?: string | null; to?: string | null }
//   result: { measure: MeasureInfo, dimension, rows: { key, label, value, numerator, denominator }[], total: { value, numerator, denominator }, meta }
function listTasks(scope: Scope, filter?: TaskFilter): Promise<TasksResult>;   // filter: { status?, campaignId?, owner?, source?, dueBy? } -> { tasks: Task[], byStatus, meta }
function getAuditLog(scope: Scope, limit?: number): Promise<AuditLogResult>;   // 1..500, default 50, newest first -> { entries: AuditEntry[], meta }
function getDataVersion(scope?: Scope): Promise<DataVersionResult>;            // { dataVersion, seedVersion, lastResetAt, editsSinceReset, lastEditAt, meta }
function simulateReallocation(scope: Scope, args: { from?: string | null; to: string; amountInr: number }): Promise<ReallocationResult>;
//   { amountInr, from: ReallocationSide | null, to: ReallocationSide, netExpectedAttendees, planShowRate, kind: 'assumption', formula, assumptions: string[], warnings: string[], meta }
function planTargets(scope: Scope, args?: { budgetInr?: number | null }): Promise<PlanTargetsResult>;
//   budget defaults to the plan_budget_inr assumption -> { budgetInr, baseBudgetInr, extraInr, belowBase, rungs: PlanRung[], secondTrancheRange, release, planShowRate, baseRegistrations, walkinsAssumed, formula, meta }
function listCampaigns(scope: Scope): Promise<CampaignsResult>;                // extra: { campaigns: Campaign[], meta } with status, owner, plannedBudgetInr, decisionTag, notes
function formatDay(day: string): string;                                       // '2025-03-15' -> '15 Mar 2025'

const METRIC_CATALOG: Readonly<Record<string, MeasureInfo>>;
//   MeasureInfo: { key, label, formula (plain words), kind: 'data' | 'target' | 'assumption', unit: 'count' | 'inr' | 'share' | 'inr_per_unit',
//                  better: 'higher' | 'lower' | null, dimensions: Dimension[], filters: FilterKey[], isRatio }
const MEASURE_KEYS: readonly string[];
const DIMENSIONS: readonly Dimension[];   // 'none' | 'campaign' | 'day' | 'week' | 'month' | 'status' | 'platform' | 'event_type' | 'first_touch_source' | 'result'
const FILTER_KEYS: readonly FilterKey[];  // 'campaignId' | 'status' | 'platform' | 'eventType' | 'firstTouchSource' | 'result'
const FILTER_VALUES: Record<Exclude<FilterKey, 'campaignId'>, readonly string[]>;
const TASK_STATUSES: readonly TaskStatus[];   // 'todo' | 'doing' | 'done' | 'dropped'
const TASK_SOURCES: readonly TaskSource[];    // 'manual' | 'usher'
```

Measures (31): spend, impressions, clicks, reported_reach, sessions, registration_starts, identified_people,
registrations, confirmed, cancelled, waitlisted, interested, attended_registrations, not_attended_registrations,
verified_attendees, walk_in_attendees, attendee_days, interactions, gate_records, expected_attendees (target), ctr,
session_to_start, start_to_registration, confirm_rate, cancel_rate, show_rate, show_rate_confirmed,
cost_per_registration, cost_per_attendee, cost_per_verified_attendee, cost_per_expected_attendee (target).
Each measure lists the dimensions and filters it accepts; anything else throws `ValidationError` naming the allowed
values. For a ratio split by time, each side is placed by its own date (spend by activity date, registrations by the
day they were made), and `total` is the ratio of the sums.

```ts
// lib/edits.ts  (all write to the Working copy or the task list; all return EditResult)
interface EditResult<TAfter, TBefore> { dataVersion: number; auditId: number; action: string; entity: string; entityId: string; before: TBefore; after: TAfter }
class EditLimitError extends Error { code: 'edit_limit'; limit: number }

function updateDailyRow(args: { activityId: string; changes: Partial<DailyRowValues>; actor?: string }): Promise<EditResult<DailyRow, DailyRow>>;
//   DailyRowValues: { marketingSpendInr, impressions, clicks, reportedReach, landingPageSessions, registrationStarts } (whole numbers; spend may be negative)
function updateTarget(args: { targetVersion: string; changes: Partial<TargetValues>; actor?: string }): Promise<EditResult<TargetRow, TargetRow>>;
//   TargetValues: { identifiedExternalPeopleGoal, registrationGoal, uniqueExternalVisitorsGoal, marketingBudgetInr }
//   targetVersion: 'Attendee launch plan' | 'Attendee revised plan'
function updateCampaignMeta(args: { campaignId: string; changes: Partial<CampaignMetaValues>; actor?: string }): Promise<EditResult<CampaignMetaRow, CampaignMetaRow | null>>;
//   CampaignMetaValues: { status: 'planned'|'active'|'paused'|'stopped'|'done'; owner; plannedBudgetInr; decisionTag: 'none'|'scale'|'change'|'stop'; notes }
function updateAssumption(args: { key: string; value?: number | null; valueText?: string | null; actor?: string }): Promise<EditResult<AssumptionValue, AssumptionValue>>;
//   numeric keys take value; season_start and release_excluded_campaigns take valueText
function createTask(args: { title: string; owner?: string | null; dueDate?: string | null; campaignId?: string | null; status?: TaskStatus; source?: TaskSource; evidence?: unknown; actor?: string }): Promise<EditResult<Task, null>>;
function updateTask(args: { id: number; changes: { title?; owner?; dueDate?; campaignId?; status? }; actor?: string }): Promise<EditResult<Task, Task>>;
function reopenChannel(args: { campaignId: string; asOf: string; reason?: string | null; actor?: string }): Promise<EditResult<ReopenState, ReopenState>>;
function resetLive(args?: { actor?: string }): Promise<EditResult<ResetSummary, { editsSinceReset: number }>>;
function listDailyRows(campaignId: string, from?: string | null, to?: string | null): Promise<DailyRow[]>;   // extra: Working-copy rows for the edit screen
function dailyEditLimit(): number;
const DAILY_ROW_FIELDS, TARGET_FIELDS, CAMPAIGN_META_FIELDS, TASK_FIELDS, CAMPAIGN_STATUSES, DECISION_TAGS;
```

Assumption keys: season_start, window_days, min_window_regs, scale_line, stop_line, release_excluded_campaigns,
release_line_wk3..wk6, pace_wk4, pace_wk6, plan_budget_inr, plan_base_budget_inr, plan_base_attendees,
plan_base_registrations, plan_stretch_attendees, plan_walkins, plan_tranche_cost_per_attendee,
plan_tranche_cost_low, plan_tranche_cost_mid, plan_tranche_cost_high.
