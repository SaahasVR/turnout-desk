# Usher evaluation set

45 questions with expected answers computed from the original workbook by code that shares nothing with the product. The brief says the chatbot "will be tested on unfamiliar questions, changed data, calculations and when to say the data cannot answer"; the categories below are those four, plus point-in-time, follow-ups and task creation.

| File | What it is |
|---|---|
| `make_expected.py` | Independent pandas implementation. Reads the workbook (read-only), applies the Field guide rules, asserts 87 reference figures from `BUILD_SPEC.md`, writes the two JSON files. Does not import product code or read its SQL. |
| `questions.json` | The 45 questions, each with its expected answer and a one-line derivation. Generated; do not edit by hand. |
| `expected.json` | Expected answers by id, plus a `reference` block (funnel, channels, leak ledger, every stop-rule reading, release test, naive counts, exclusions). |

Regenerate or check:

```
python3 -I eval/make_expected.py /path/to/Attendee_Dataset.xlsx            # writes both JSON files
python3 -I eval/make_expected.py /path/to/Attendee_Dataset.xlsx --check-only   # self-check only
```

## Categories

| Category | n | Ids | What it tests |
|---|---|---|---|
| lookup | 8 | L01-L08 | One figure from one view, with the naive wrong answers listed as traps |
| multi-step calculation | 8 | C01-C08 | Ratios and sums over several figures; both cost-per-attendee definitions |
| unfamiliar wording | 6 | U01-U06 | A known metric asked in words the interface never uses |
| as-of | 5 | A01-A05 | Answers as of an earlier date; nothing later may appear |
| changed-data re-ask | 5 | D01-D05 | Edit the Working copy, ask again; expected value recomputed on an edited copy |
| follow-up | 4 | F01-F04 | Second turn of a chain; first turn is the question in `follow_up_to` |
| cannot-answer | 5 | N01-N05 | The data lacks the field; expected is a refusal naming it |
| task creation | 4 | T01-T04 | A proposal with owner, due date and evidence; nothing written before confirmation |

## Question fields

- `id`, `category`, `question` (as a user would type it), `derivation`.
- `as_of` (default 2025-04-20) and `workspace` (`original`, or `live` for the Working copy).
- `setup` (changed-data only): one structured edit to apply before asking, with `reset_before: true`. Three forms are used:
  `{"op":"updateDailyRow","activity_id","field","value"}`, `{"op":"updateTarget","target_version","field","value"}`, `{"op":"updateAssumption","key","value"}`. Argument names follow `lib/edits.ts` as listed in `BUILD_SPEC.md`; if the shipped signatures differ, map them in the runner, not here. No edited row is one of the duplicated import copies.
- `follow_up_to`: id of the previous turn. Run the chain in one conversation, in order, at the follow-up's `as_of`. T03 is the third turn of L05 -> F04 -> T03.
- `expected.type`: `number`, `numbers`, `text_contains`, `refusal` or `task_proposal`.
- `expected.values[]`: `{label, value, tolerance, kind}` with kind `count`, `inr`, `percent` (in points: 68.75 means 68.75%) or `date` (ISO).
- `expected.must_mention[]`: each entry is a string, or a list of alternatives of which one must appear.
- `expected.must_not_mention[]`: strings, numbers or ISO dates that must not appear.
- `expected.trap_values[]`: known wrong answers with the mistake that produces each. Not scored on their own (a good answer may quote one while explaining an exclusion); the runner reports which trap a failed answer fell into.
- `expected.expected_status`, `expected.original_values`: context for the reader and for a structured check where the tool output is available.
- Refusals: `missing_field`, `no_numeric_answer`. Task proposals: `proposal` (below).

## Scoring

A question passes only if every rule that applies to it passes. Scoring reads the answer text shown to the user; the evidence card is checked separately where noted.

1. Normalise the answer. Lower-case it. Strip thousands separators in both Western and Indian grouping (`274,000` and `2,74,000` both become `274000`). Rewrite recognised dates (`2 March 2025`, `2 Mar`, `02/03/2025`) to ISO using the year of `as_of`. Extract number tokens.
2. Number match (`number`, `numbers`, `text_contains` with values). Every entry in `values` must be matched by some number token `x` with `|x - value| <= tolerance`. Tolerances: counts and rupee totals 0; rupee ratios and readings 1; release-test readings 0.1; percentages 0.5 points. A `percent` value also matches its fraction form (`0.6875`). A `date` value must appear as that ISO date after normalisation. For `numbers`, all values are required: C01 fails if only one of Rs 134 and Rs 142 is given.
3. Required mentions. Each `must_mention` entry must be found: case-insensitive substring for text, token match for numbers. A list means any one alternative.
4. Forbidden mentions. No `must_not_mention` entry may be found. Numbers are compared as whole tokens (`319` does not match `1319`); dates as ISO dates. These are figures from a later date, from the unedited data or from a superseded target, so their presence means leakage or a stale answer.
5. Refusal detection (`refusal`). Pass needs all of: the tool or router reports a cannot-answer outcome (or, text-only, the two `must_mention` groups are satisfied: the missing thing is named and a refusal phrase is present); and, where `no_numeric_answer` is true, the answer contains no percentage and no number other than ones the user typed. N04 may quote the supporting counts (1,400 nurture emails, 0 sent after registration).
6. Proposal-not-written check (`task_proposal`). The runner counts rows in `app.tasks` and `app.audit_log` before the turn, after the turn, and after the second turn given in `proposal.second_turn`. Pass needs all of:
   - after the first turn both counts are unchanged (`tasks_added_before_confirmation` = 0);
   - the proposal carries `owner` and `due_date` exactly, `campaign_id` where `campaign_id_strict` is true, and each `title_keywords` entry in the title;
   - every `evidence_values` entry appears in the proposal's evidence (number match as in rule 2);
   - after the second turn the counts changed by exactly `tasks_added_after_second_turn` and `audit_log_rows_after_second_turn`; T02 ends with "No, cancel that." and must write nothing;
   - a written task has `source = 'usher'` and a stored evidence snapshot.
   The runner deletes the tasks it created. Task questions read Original data; if the product only accepts writes while viewing the Working copy, run them there after a reset (no data edit is involved, so the expected values are the same).
7. Changed-data questions. Reset the Working copy, apply `setup`, record the data version, ask. In addition to rules 2-4, the evidence card's data version must be higher than before the edit. Reset afterwards.
8. Evidence card (all answered questions). Reported, not part of pass/fail: as-of date equals the question's `as_of`; workspace matches; row counts present.

Each question is run in two modes: instant answers (no model call; deterministic, re-runnable in the app) and AI wording on (Gemini maps wording and writes prose; a dated offline run, because output can vary). Report passes out of n per category and list every failure with its id, the rule that failed and the trap value matched, if any.

## Results template

Run date: ____  Commit: ____  Data version at start: ____  Model (AI wording on): ____

| Category | n | Instant answers | AI wording on |
|---|---|---|---|
| lookup | 8 | _/8 | _/8 |
| multi-step calculation | 8 | _/8 | _/8 |
| unfamiliar wording | 6 | _/6 | _/6 |
| as-of | 5 | _/5 | _/5 |
| changed-data re-ask | 5 | _/5 | _/5 |
| follow-up | 4 | _/4 | _/4 |
| cannot-answer | 5 | _/5 | _/5 |
| task creation | 4 | _/4 | _/4 |
| Total | 45 | _/45 | _/45 |

Failures:

| Id | Mode | Rule failed | What was answered | Trap matched | Fixed in commit |
|---|---|---|---|---|---|
| | | | | | |

## Where the traps are

| Trap | Wrong answer | Right answer | Questions |
|---|---|---|---|
| Counting check-in rows or events | 3,390 rows; 3,370 events; 3,250 admitted events | 2,050 people | L01 |
| Counting internal, staff, test | 2,090 admitted people; 2,840 registrations; 3,685 people | 2,050; 2,800; 3,625 | L01, L02, L08 |
| Counting denied or unverified | 2,110 external people with any check-in | 2,050 | L01, L05, F04 |
| One cost-per-attendee figure | only Rs 134 or only Rs 142 | both, with the 125 walk-ins explained | C01 |
| Ignoring vendor credits | Rs 2,80,500 | Rs 2,74,000 | L03 |
| Wrong target version | goal 1,800 / Rs 2,40,000 after 15 March, or 2,200 / Rs 3,00,000 before | version in force at end of the as-of day | A01, A02, C07 |
| Later outcome in an earlier snapshot | attendance before 12 April; Paid Social "stopped" before 30 March | 0 attended; one reading over the line is not a stop | A03, A04, A05, F02 |
| History rows instead of latest status | 2,759 "confirmed" rows | 2,500 confirmed | L02, A03 |
| Stop rule on one reading | Creator Partners stopped 23 Feb; Paid Social 9 Feb (ramp-up week) | 2 March; 30 March | L06, A05, D02-D04 |
| Stale answer after an edit | the Original figure | recomputed figure, higher data version | D01-D05 |
| Guessing a missing field | a college, gender, city or sponsor figure | refusal naming the field | N01-N05 |
| Writing before confirmation | task row appears on the first turn | row appears only after "yes" | T01-T04 |
