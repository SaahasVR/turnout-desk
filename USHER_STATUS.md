# Usher: status

Scope: `lib/usher/**`, `app/api/usher/**`, `components/usher/**`, `app/eval/**`, `scripts/run-eval.ts`, `tests/usher/**`.
Nothing in `lib/metrics.ts`, `lib/edits.ts`, `lib/db.ts`, `db/**` was changed. No metric-layer bug was found, so there is no `BUGS.md`.

## Architecture in ten lines

1. `POST /api/usher` takes `{question, workspace, asOf, context, ai}` and is stateless: the client sends back the `context` of the last turn.
2. `lib/usher/tools.ts`: 18 typed, validated tools over `lib/metrics.ts`; each returns `{data, facts[], meta}`. A fact is `{id, label, value, unit, kind, source, filters, asOf, workspace}`.
3. `lib/usher/parse.ts`: reads the question (campaign names and everyday aliases, dates and ranges, numbers typed, clauses, measures).
4. `lib/usher/instant.ts`: the planner. Turns the question plus context into a list of intents with arguments. No model.
5. `lib/usher/router.ts`: one handler per intent. It calls tools and fills sentence templates; a value can enter an answer only through `Out.v(factId)`.
6. `lib/usher/gaps.ts`: the known-gaps register (17 entries). Refusals are built from it: what is missing, why, what the data can say, the closest answerable question, what to collect.
7. `lib/usher/llm.ts`: Gemini over REST `generateContent` with function calling on the same tools. Used only if `GEMINI_API_KEY` is set and the visitor has not switched it off.
8. `lib/usher/verify.ts`: every numeral in the prose must equal a fact value at the shown precision, a date a fact carries, or a number the user typed. Otherwise the prose is dropped.
9. `lib/usher/confirm.ts` and `POST /api/usher/confirm`: the only write path. Re-validates the proposal, writes through `lib/edits.ts` with actor `usher`, returns the new data version.
10. `lib/usher/index.ts` (`askUsher`) ties it together: instant answer, then optional AI wording, then the checker, then the response.

Response: `{answer, mode: 'instant'|'ai', modeNote, outcome, missingField?, evidence: {tools, filters, rowCounts, asOf, workspace, dataVersion, facts}, assumptions, caveats, proposal?, written?, context, suggestions}`.
`outcome` is one of `answered, cannot_answer, proposal, confirmed, declined, not_understood, error`.

## Tools

`get_funnel, get_targets_and_pace, get_campaign_metrics, compare_campaigns, get_weekly_channel, get_stop_rule, get_release_test, get_leak_ledger, get_exclusions, get_assumptions, query_measure, calculate, simulate_reallocation, plan_targets, list_tasks, describe_data, propose_task, propose_change`.

- `query_measure`: any of the 31 catalogue measures x one dimension x filters x date range, all checked against whitelists.
- `calculate`: `+ - * /` and brackets. Every operand must be a fact id from this turn or a number the user typed; a bare literal that the user did not type is rejected. Returns a `derived` fact with the formula spelled out and the kinds of its inputs.
- `propose_task`, `propose_change`: return a proposal object and write nothing. Changes Usher may propose: set a numeric assumption, campaign status / decision tag / owner / planned budget / notes, reopen a channel, update a task. Data changes only while viewing the Working copy; tasks from either view.

## What instant answers cover

- Any catalogue measure, overall or for a channel, by channel / week / month / day / status, for a date range. Synonyms: turnout, show-up, signed up, through the door, per head, CAC, burned, kitty, influencer, invite-a-friend and so on.
- Both cost-per-attendee definitions, always together.
- Rankings (ties named), comparison of two channels (with ratio or point gap), a group of channels pooled against the rest (ratio of sums, through `calculate`), share of a total.
- Goals, budget, attainment, budget used and left, projection, planned show-up rate, event dates, targets versions.
- Funnel conversion rates; where registrants were lost (overall, by channel, at the gate, still waitlisted or interested).
- Stop rule: which channels are stopped, when and why, readings, money dated after a stop, how the rule works. Release test: either checkpoint or both.
- Target ladder for a plan budget. What-if: new money or a move between channels; "what should we scale, change or stop".
- Diagnosis of a channel or the season: evidence it is performing well, evidence it is performing badly, limits. Channel summary. Channel owner.
- Hypothetical "if A had shown up at B's rate".
- Data quality: correct counts beside naive row counts and what each rule removes.
- Point in time: the date viewed, a date in the question ("as of 15 March"), "before the budget was raised", "last week", "in March".
- Follow-ups from context: "and for X?", "how does that compare with X?", "why?", "and why not X?", "what about the week before?", "make that a task".
- Tasks: list (open, overdue, by owner, by campaign); propose a task with owner and due date parsed or defaulted (defaults are stated) and evidence attached; yes / no in chat or the Confirm / Decline buttons.
- Cannot-answer: college, gender and age, location, sponsorship, revenue / ROI, cancellation reasons, creative-level data, unique reach, causal effect, capacity, satisfaction, weather and competing events, names and contacts, device, post-registration reminders, effect of engagement, forecasts, and any date after the data ends.
- Anything else: "I could not match that ... so I have not guessed", with three questions it can answer.

## Evaluation: instant answers

`npm run eval` (writes `eval/results.instant.json` and `eval/RESULTS.md`). It uses the test database; set `EVAL_USE_DEV_DB=1` to use `DATABASE_URL`.

| Category | n | Instant answers | AI wording on |
|---|---|---|---|
| lookup | 8 | 8/8 | not run |
| multi-step calculation | 8 | 8/8 | not run |
| unfamiliar wording | 6 | 6/6 | not run |
| as-of | 5 | 5/5 | not run |
| changed-data re-ask | 5 | 5/5 | not run |
| follow-up | 4 | 4/4 | not run |
| cannot-answer | 5 | 5/5 | not run |
| task creation | 4 | 4/4 | not run |
| Total | 45 | 45/45 | not run |

Read this number with care:

- The 45 questions were visible while the reader was built, and the first run scored 42/45. The three failures (D01, D02, D03) were fixed by general changes (a clause naming both "overall" and a channel now gives both; a stopped channel always shows the money dated after its stop; a channel that has been over the line but is not stopped lists its readings). No answer is keyed to a question id, to a question's text or to an expected value.
- One wording choice was made knowing the scorer: readings are listed oldest first with only the latest date in the prose, and the full dates are in the evidence card. The scorer forbids the Original stop date `2025-03-02` in D02 and D04, where it is also a legitimate reading date; naming each reading's date would fail those two questions for a correct answer.
- On questions it had not been built against, the instant reader is weaker. A last batch of 25 fresh questions, judged by hand before any fix: 13 right, 2 confidently wrong, 10 off target or partial. The two wrong ones were fixed ("percentage of confirmed people who came" had returned the confirm rate; "what does expected attendee mean" had defined verified attendees), along with three of the off-target ones. Earlier batches (about 80 questions) went the same way: many first-pass misses, fixed by general rules.
- Known misses in instant mode today: "average spend per day" (gives the daily list, no average), "registered but never confirmed" (gives both counts, no difference), "impressions per rupee", "when did Paid Social start", "who owns the worst channel" (lists every owner), judgement questions such as "is the stop rule too strict" (gives the status, no judgement).
- The risk that matters: a question that resembles a known pattern can get a confident answer to a slightly different question. The evidence card shows which figures were used, which is the visitor's check.

The scorer (`lib/usher/eval.ts`) follows `eval/EVAL_README.md`. Setup edits in the question file use snake_case names; the runner maps them (`activity_id` to `activityId`, `marketing_spend_inr` to `marketingSpendInr`, `target_version` to `targetVersion`, `unique_external_visitors_goal` to `uniqueExternalVisitorsGoal`). It is stricter than the README in one place: a refusal needs the cannot-answer outcome and the named field and the required words, not one or the other.

`/eval` shows the stored offline run and the latest run made from the page. The button runs one category per request. Task questions create a task after "yes" and delete it (audit rows stay, the data version goes up). The five changed-data questions reset, edit and reset the Working copy, so they run only when it has no saved edits; otherwise they are skipped and the page says so. A visitor editing the Working copy during those few seconds would lose that edit.

## AI wording: what is and is not verified

Verified with a mocked `fetch` (`tests/usher/llm.test.ts`, 24 tests): request address, key in the `x-goog-api-key` header, body shape, tool declarations, the tool-call loop (the model turn is sent back unchanged with its `thoughtSignature`; each `functionResponse` carries `name` and the call `id`), timeout, 429 and 404 moving to the second model, 500, malformed and empty replies, the daily limit, two model calls per turn at most, invented numbers discarded, refusals and proposals never reworded, a model-proposed task writing nothing.

Not verified: **the real API has never been called** (the sandbox cannot reach it). Specifically unverified:

- Model names. Defaults are `gemini-3.8-flash` then `gemini-3.5-flash-lite`, taken from Google's documentation pages on 26 Nov 2026; override with `GEMINI_MODEL` and `GEMINI_FALLBACK_MODEL`.
- The exact REST casing of `toolConfig.functionCallingConfig.mode` and of `functionResponse.id` (one documentation page says `id`, another `call_id`). If the second call is rejected, AI wording falls back to instant answers on every unrecognised question; recognised questions (one call, no tools) would still work.
- No sampling parameters are sent (the documentation says they are deprecated).
- Whether the model picks sensible tools, and the pass rate with AI wording on. The AI column above is empty for that reason.
- Latency against the 8-second timeout.

Behaviour: an unrecognised question goes to the model with the tools (call 1), tools run in code, facts go back (call 2), the prose is checked. A recognised question gets one rewording call. Any failure shows the instant answer with the reason in `modeNote`. The daily counter lives in `app.meta` (`usher_llm_calls_<UTC date>`), limit `USHER_DAILY_LLM_LIMIT` (default 300); every HTTP request to the model counts.

## Tests

`npm test`: 285 passing (191 existing + 94 under `tests/usher/`). `npm run build` passes with and without `DATABASE_URL` and `GEMINI_API_KEY`.
The panel was driven once in headless Chrome against a local build (question from `q`, `ai=off`, evidence card, proposal card, Decline, a refusal); there are no automated browser tests.

## Unfinished or cut

- AI-wording evaluation run (needs a key and network).
- No answer cache, no server-side conversation log (the design drawn from had both).
- `get_weekly_channel` is a tool but the instant reader uses `query_measure` for weekly splits.
- The checker allows numerals that appear inside text facts (task titles), and a count written with a percent sign passes if the number equals a fact.
- Proposals are not signed: the client could alter one before confirming. The server validates it again and only whitelisted changes are possible, with the audit log recording what was written.
- Verified attendees split by day count each person on the first day admitted (the answer says so); day-two unique attendance is not offered.
- The panel is fixed to the right edge and overlays page content at narrow widths.
- A second engineer's test run on the shared test database can deadlock with `npm run eval`; set `TEST_DATABASE_URL` to a separate database when both run.
