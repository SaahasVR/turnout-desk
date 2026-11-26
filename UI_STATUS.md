# Turnout Desk: dashboard and management screens (UI status)

Scope of this file: `app/` pages (not `app/api/usher`, not `app/eval`), `app/api/edits/**`, `app/api/tasks/**`,
`components/**` (not `components/usher`), `lib/scope.ts`, `lib/format.ts`, `app/globals.css`, `scripts/test-ui.mjs`.
The data layer is described in STATUS.md.

## Run and test

```bash
npm run build && npm start        # needs DATABASE_URL at run time; the build is green with or without it
npm run test:ui                   # builds, serves, fetches every screen, exercises every edit route (about 20 s)
npm run test:ui -- --skip-build   # reuse the last build in .next-uitest
npm test                          # the data-layer tests (191), unchanged
```

`npm run test:ui` uses its own database (`<DATABASE_URL database>_uitest`, created on the same local Postgres and
re-seeded on each run) and its own build directory (`.next-uitest`), so it never touches the development database,
its Working copy or `.next`. `UI_BASE_URL=http://host npm run test:ui` tests a running server instead; that
server's Working copy is edited and reset, so do not point it at production.

`next.config.ts` gained two lines: `distDir: process.env.NEXT_DIST_DIR || '.next'` (lets two builds run side by
side; unset in production) and `outputFileTracingIncludes` so `deck/deck_numbers.json` ships with the `/data`
function on Vercel.

## The view (lib/scope.ts)

Every internal link carries the view in the URL; nothing is global and nothing is stored in the browser.

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `ws` | `original`, `live` | `original` | Original data (locked) or the Working copy (editable) |
| `asof` | `2025-01-20` to `2025-04-20` | `2025-04-20` | Data as of the end of that day |
| `ai` | `off` (anything else = on) | on | Read by the Usher panel; carried on every link while it is `off` |
| `q` | text | none | A question for the Usher panel to pre-fill; not carried on links |

A bad `ws` or `asof` never errors: the default is used and a notice is shown under the header.
Exports: `parseView(params)`, `href(path, view, extra?)`, `toScope(view)`, `otherParams`, `workspaceLabel`,
`FIRST_DAY`, `LAST_DAY`, `DEFAULT_VIEW`, `QUICK_DATES`, `REPLAY_DAY`, `REPLAY_QUESTION`. The file has no database
import, so client components (and Usher) can use it.

## Routes

All pages are `export const dynamic = 'force-dynamic'`; every number is read from `lib/metrics.ts` when the page is
opened. With no `DATABASE_URL` each page renders a "Database not configured" box instead of failing.

| Route | Extra parameters | What it shows |
|---|---|---|
| `/` | `budget` (whole rupees, for the ladder; not saved) | Start here strip (3 deep links), tiles, funnel with conversion, rates, goals against actuals, budget used, projection (labelled), target ladder with budget input, exclusions |
| `/campaigns` | | KPI table for the seven channels with stop-rule status; management fields; `#settings` goals and budget; `#assumptions` lines and assumptions with data / target / assumption labels |
| `/campaigns/[id]` | id or exact name | Tiles, stop-rule readings, weekly trend (inline SVG) and table, daily rows (editable in the Working copy, `#daily`) |
| `/diagnose` | | Stop-rule chart with both lines, status of each channel in plain words with Reopen, readings table, leak ledger (`#leaks`), week-on-week change, release test (`#release`) with the disclosure sentence |
| `/execute` | `status` (`todo`, `doing`, `done`, `dropped`), `channel` (campaign id) | Add a task; task table with inline edit, filters, overdue relative to the date being viewed, evidence snapshot |
| `/data` | | Copy switch, data version, edit log with before and after (`#log`), deck numbers checked live (`#deck`), how numbers are computed (`#how`) |

Start here links: `/diagnose?ws=original&asof=2025-03-15&q=The budget just went up Rs 60,000; where should it go?`,
`/campaigns?ws=live&asof=<current>`, `/?…&ai=off`.

Integration with Usher: `app/layout.tsx` renders `components/UsherDock.tsx` (client), which reads `ws` and `asof`
from the URL and renders `<UsherPanel workspace asOf />` from `@/components/usher/UsherPanel`. Because the dock is
in the root layout and all navigation and edits are client-side (`next/link`, `fetch` + `router.refresh()`), the
panel is not remounted when the screen, the date or the data changes. The panel reads `q` and `ai` itself.
`.usher-dock` is 348 px wide, sticky, full height; under 1080 px it moves below the page.

## Edit API (JSON in, JSON out; no sign-in; `cache-control: no-store`)

Every route validates the body shape itself (JSON object, known keys only, value types) and then calls the matching
function in `lib/edits.ts`, which validates values, writes the audit log and raises the data version.

Success, HTTP 200 (201 for a new task):
`{ ok: true, dataVersion, auditId, action, entity, entityId, before, after }` (the `EditResult` of lib/edits.ts).

Failure: `{ ok: false, error: { code, message, field? } }` with HTTP 400 `validation` (message can be shown as is;
`field` names the offending input, for example `changes.clicks`), 429 `edit_limit`, 503 `database`, 500 `server`.

| Route | Body |
|---|---|
| `POST /api/edits/daily-row` | `{ activityId, changes: { marketingSpendInr?, impressions?, clicks?, reportedReach?, landingPageSessions?, registrationStarts? } }` whole numbers |
| `POST /api/edits/target` | `{ targetVersion, changes: { identifiedExternalPeopleGoal?, registrationGoal?, uniqueExternalVisitorsGoal?, marketingBudgetInr? } }` |
| `POST /api/edits/campaign` | `{ campaignId, changes: { status?, owner?, plannedBudgetInr?, decisionTag?, notes? } }` (owner, plannedBudgetInr, notes may be null) |
| `POST /api/edits/assumption` | `{ key, value: number }` or `{ key, valueText: string }` |
| `POST /api/edits/reopen` | `{ campaignId, asOf: 'YYYY-MM-DD', reason? }` (asOf = the date being viewed) |
| `POST /api/edits/reset` | `{ confirm: true }` |
| `POST /api/tasks` | `{ title, owner?, dueDate?, campaignId?, status?, source?: 'manual' \| 'usher', evidence?: any JSON }` -> 201, `after` is the task |
| `PATCH /api/tasks/:id` (POST also accepted) | `{ changes: { title?, owner?, dueDate?, campaignId?, status? } }` |
| `GET /api/tasks` | query `status`, `campaignId`, `owner`, `source`, `dueBy` -> `{ ok, tasks, byStatus, dataVersion }` |

For Usher: creating a task through `POST /api/tasks` with `source: 'usher'` and an `evidence` object is the same code
path the Execute screen uses (`createTask`); the Execute screen then shows the "Usher" chip and the evidence snapshot.
Calling `createTask` from `lib/edits.ts` directly is equivalent. After any write, call `router.refresh()` so the
screen recomputes.

Tasks are not tied to a copy of the data: they can be added and edited while viewing either copy, and they survive
a reset.

## Verified (how)

- `npm run test:ui`: 214 checks, 0 failed. It covers: build with `DATABASE_URL` unset; all six page types answer
  200 with a "Database not configured" message when there is no database; all six at Original 20 April, Original
  15 March and Working copy 20 April (HTTP 200, header wording, links keep the view, analyst docked); key figures
  (2,050 verified attendees, Rs 2,74,000, funnel counts, per-channel registrations / attended / spend, Creator
  Partners stopped on 2 March and Paid Social on 30 March with Rs 34,600 and Rs 6,600, leak ledger 875 = 515 + 30 +
  30 + 183 + 88 + 29, release readings Rs 115.4 / 105.0 / 96.6 / 88.2); at 15 March Paid Social last reading Rs 178
  and Rs 201 over the last 4 weeks, with nothing later leaking in; 19 refused inputs (HTTP 400 with a field, data
  version unchanged); a spend edit changes Overview and Campaigns in the Working copy and not in the Original;
  goals, campaign fields, an assumption (stop line), reopening a channel (and an earlier date still showing it
  stopped); task create, filters, overdue by viewing date, update; the edit log; reset makes Overview, Campaigns and
  Diagnose read the same as the Original again, keeps tasks and the log.
- Deck numbers: 347 of 347 figures in `deck/deck_numbers.json` that the page compares match the live computation
  (117 headline figures plus 230 values for the weekly stop-rule readings).
- `npm run build` green with `DATABASE_URL` set and with it empty; `npm run typecheck` clean; `npm test` 191 of 191.
- Layout looked at in headless Chrome screenshots at 1280 px (Overview, Campaigns in the Working copy, Diagnose at
  both dates).

## Not done or cut

- No browser-driven test: the client-side behaviour (inline error display, Save buttons, confirm dialogs, date
  picker) was not exercised by a script, only the routes they call and the HTML they render. The phone layout was
  written (stacked below 1080 px and 760 px) but not looked at.
- Reopen asks for its optional reason with the browser's own prompt, and reset confirms with the browser's own
  confirm dialog; neither is a styled dialog.
- The plan budget input on Overview is a what-if in the URL (`budget`); saving a plan budget is done under
  Campaigns, Settings (`plan_budget_inr`).
- The Original's daily rows on the channel page are per day (through `queryMeasure`); the Working copy lists the
  underlying rows with their ids, which is what an edit needs.
- Deck comparison leaves out deck figures the metric layer has no function for (the plan bridge, sensitivities,
  idea budgets, benchmarks) and `bf.plan_show`, which the deck computes on unrounded registrations (3,013.1) while
  the assumptions table stores 3,013.
- Nothing was run against Neon or Vercel from here.
- No bug was found in `lib/metrics.ts`, `lib/edits.ts`, `lib/db.ts` or `db/`; BUGS.md was not created.
