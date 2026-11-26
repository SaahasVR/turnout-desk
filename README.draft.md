# Turnout Desk

Festival growth dashboard, campaign and task manager, and an embedded analyst (Usher) that answers from the same metric layer. Challenge A (attendee growth), Chennai.

TODO(builder): live URL, three-slide PDF link, candidate name.

## Evaluation results (45 questions; expected answers computed independently)

| Category | n | Instant answers (no model) | AI wording on |
|---|---|---|---|
| Lookup | 8 | TODO _/8 | TODO _/8 |
| Multi-step calculation | 8 | TODO _/8 | TODO _/8 |
| Unfamiliar wording | 6 | TODO _/6 | TODO _/6 |
| As-of date | 5 | TODO _/5 | TODO _/5 |
| Changed data, re-asked | 5 | TODO _/5 | TODO _/5 |
| Follow-up | 4 | TODO _/4 | TODO _/4 |
| Cannot answer | 5 | TODO _/5 | TODO _/5 |
| Task creation with confirmation | 4 | TODO _/4 | TODO _/4 |
| Total | 45 | TODO _/45 | TODO _/45 |

TODO(builder): run date, commit, Gemini model used, and the list of failures with what was fixed.

The brief says the chatbot "will be tested on unfamiliar questions, changed data, calculations and when to say the data cannot answer". Questions, expected answers and scoring rules: `eval/EVAL_README.md`. Expected values come from `eval/make_expected.py`, a pandas script that shares no code with the product and reproduces 87 of 87 reference figures from the raw workbook.

## What the 2025 data says (research)

2,800 external registrations produced 1,925 attendees; 125 more walked in: 2,050 verified unique attendees on Rs 2,74,000.

| Channel | Registrations | Attended | Show-up | Spend (Rs) | Rs per attendee |
|---|---|---|---|---|---|
| College Partnerships | 450 | 385 | 85.6% | 31,000 | 81 |
| Community Groups | 200 | 165 | 82.5% | 16,000 | 97 |
| Student Referrals | 350 | 275 | 78.6% | 19,000 | 69 |
| Organic Search | 250 | 195 | 78.0% | 14,000 | 72 |
| Campus Ambassadors | 520 | 390 | 75.0% | 42,000 | 108 |
| Paid Social | 680 | 340 | 50.0% | 93,000 | 274 |
| Creator Partners | 350 | 175 | 50.0% | 59,000 | 337 |

- Cost per attendee has two valid definitions: Rs 134 on all 2,050; Rs 142 on the 1,925 attributed to a campaign. Both are shown.
- The 875 registrants who did not attend: 575 confirmed no-shows (60 of them reached the gate and were denied or left unverified, all Campus Ambassadors), 183 cancelled, 88 waitlisted, 29 interested.
- On 15 March 2025 the budget rose from Rs 2,40,000 to Rs 3,00,000. Of Rs 84,425 spent from that day, Rs 42,100 (49.9%) went to Paid Social and Creator Partners, which produced 161 of the 942 attendees who registered from then (known only after the event).
- Chennai: Tamil Nadu's gross enrolment ratio is 52.3 against 30.0 for India (AISHE 2023-24). No district-level student count was found; none is claimed.

## Model of record (detailed calculations)

Script: `deck/model_of_record.py`. Every slide figure: `deck/deck_numbers.json`. Both read the views the dashboard uses.

| Rung | Attendees | Budget | Arithmetic |
|---|---|---|---|
| Base, committed | 2,470 | Rs 3,00,000 (Rs 121 each) | 2,050 - 233 + 521 + 132 |
| Stretch, same money | about 2,990 | Rs 3,00,000 (Rs 100 each) | base + 524 |
| Second Rs 3 lakh, conditional | up to about 4,400 | Rs 6,00,000 | 2,470 + 3,00,000 / 155 = 4,405 |

- Base: -233 = cap Paid Social (102) and cut Creator Partners (130.5). +521 = relationship channels funded at 1.5x their 2025 cost per attendee (578.3 gross less 10% overlap, 57.8). +132 = gate desk 42.0, stuck statuses 50.1, commit-to-come prompt 19.2, warm follow-up 20.3.
- Stretch (+524): relationship channels hold 2025 cost with 5% overlap (+304), per-arrival bounty (+92), prompt lifts show-up 8 points on paid and creator registrants (+71), stuck (+25), warm (+20), gate (+12).
- Second tranche: Rs 155 per added attendee is an assumption (1.8x the relationship channels' 2025 average of Rs 86.5).
- Stop rule. Each Sunday, per channel: net spend over the last 28 days / (registrations in those days x planned show-up rate). At or under Rs 130 scale; Rs 130-250 change; over Rs 250 on two Sundays running, with 50+ registrations each, stop until a person reopens it. 2025 replay: Creator Partners reads 312 then 336 and stops 2 March (Rs 34,600 unspent); Paid Social reads 265 then 319 and stops 30 March (Rs 6,600). Total Rs 41,200. No relationship channel fires.
- Release test for the second Rs 3 lakh, in two halves at weeks 4 and 6: pooled relationship-channel cost per registration at or under the season line (Rs 135, 123, 113, 103 for weeks 3-6) on two Sundays running, and registrations at 22% / 41% of goal. 2025 read Rs 115.4, 105.0, 96.6, 88.2 with pace 625 and 1,174 of 2,800. The line is 2025 x 1.17, so 2025 passes the cost condition by construction; the test asks whether the new season stays within 17% of 2025.

## Assumptions

| Item | Value | Label |
|---|---|---|
| Baseline funnel, channel table, leak ledger | above | DATA |
| Targets and budget versions (15 Jan, 15 Mar 2025) | 1,800 -> 2,200 visitors; Rs 2,40,000 -> 3,00,000 | DATA |
| Planned show-up rate used by the stop rule | 64.3%, then 68.75% (visitor goal / registration goal) | DATA (targets) |
| Walk-ins repeat | 125 | ASSUMPTION |
| Added relationship spend costs 1.5x 2025 (base), 1.0x (stretch) | Rs 86.5 x 1.5 | ASSUMPTION, extrapolated from observed channels |
| Overlap between channels | 10% base, 5% stretch | ASSUMPTION (not measurable in the data) |
| Gate and stuck-status recovery rates | in the script | ASSUMPTION |
| Commit-to-come prompt lift | +19 base, +90 stretch | BENCHMARK only (appointment and vaccination trials; weakest grade) |
| Rs 155 per added attendee, second tranche | 1.8 x Rs 86.5 | ASSUMPTION, weakest grade |
| Stop / scale lines; release lines and pace | Rs 250 / Rs 130; 2025 x 1.17, 22% / 41% | ASSUMPTION, calibrated on 2025, not validated |
| Tamil Nadu GER 52.3 vs India 30.0 | AISHE 2023-24 | BENCHMARK |
| Venue capacity | not in the data; to be confirmed | ASSUMPTION (none made) |

## Data sources

- Assignment workbook `Attendee_Dataset.xlsx` (synthetic; records 15 January-20 April 2025). Loaded verbatim; never modified.
- [AISHE 2023-24 report](https://cdnbbsr.s3waas.gov.in/s392049debbe566ca5782a3045cf300a3c/uploads/2026/07/202607131602421770.pdf): enrolment ratios.
- [Cochrane review](https://www.cochrane.org/evidence/CD007458_mobile-phone-messaging-reminders-attendance-healthcare-appointments): text reminders, attendance 67.8% -> 78.6% (health appointments, not festivals).
- [BMC Public Health, Punjab trial](https://pmc.ncbi.nlm.nih.gov/articles/PMC11382525): WhatsApp reminders, no significant effect at a low baseline.
- [Milkman et al.](https://pmc.ncbi.nlm.nih.gov/articles/PMC3127912): writing down a date and time raised uptake 33.1% -> 37.1%.
- [PheedLoop Report #05](https://pheedloop.com/blog/event-data-lab-report-5): median no-show about 28% for free events.

## Prioritization framework

Rank = added verified attendees after overlap x evidence weight, then rupees per attendee, then how soon the result can be read. Weights: 1.0 counted in the data; 0.7 extrapolated from an observed channel; 0.4 outside benchmark only.

| # | Idea | Base | Stretch | Bet |
|---|---|---|---|---|
| 1 | College contingents, captains paid per verified check-in | +348 | | Double down |
| 2 | Nobody left in limbo: 117 stuck statuses, gate desk for 60, warm follow-up | +112 | | Double down |
| 3 | Bring-two-friends link, paid on the friend's check-in | +130 | | Fund |
| 4 | Pay per verified arrival, not for reach | 0 | +92 | Test small |
| 5 | Commit-to-come prompt 3 days before, against a control group | +19 | +90 | Test small |

Also in the base: Organic Search +42; cuts -233. Rejected: cold Paid Social and flat-fee creators past the stop line; per-person engagement scoring; more pre-registration nurture email; a deposit for everyone.

TODO(builder): per-idea evidence weight, weighted score and budget split from `deck/model_of_record.py`.

## Setup

```
npm install
export DATABASE_URL=postgres://...   # required (Neon, or local Postgres 16)
export GEMINI_API_KEY=...            # optional; without it Usher gives instant answers
npm run seed:export -- /path/to/Attendee_Dataset.xlsx   # workbook -> db/seed/*.csv, duplicates kept
npm run db:setup                     # schema, views, load Original, copy to Working copy
npm run dev
npm test                             # metric functions against the pandas oracle
python3 -I eval/make_expected.py /path/to/Attendee_Dataset.xlsx   # expected answers
```

- Optional: `GEMINI_MODEL`; `USHER_DAILY_LLM_LIMIT` (default 300; past it, Usher gives instant answers).
- Reset to the original data: "Reset to Original" on the Data screen, or `npm run db:setup:force`. Tasks and the edit log survive a reset. Original is locked; no endpoint writes to it.
- TODO(builder): confirm the commands above against the final `package.json`; add the command that runs the evaluation set and the in-app path for the instant-answer run.

## Tools used

| Tool | Plan | Used for | Reused / modified / verified |
|---|---|---|---|
| Next.js on Vercel | TODO plan tier | App, API routes, daily smoke test | TODO |
| Neon Postgres | TODO plan tier | Data, SQL metric views | Views verified against pandas at several dates |
| Google Gemini | TODO model name, billing tier, spend cap | Maps unfamiliar wording to tools; writes prose | A code check blocks any numeral that is not a tool output or user-typed |
| pandas | open source | Oracle tests, evaluation answers | Independent of the SQL |
| TODO AI coding and research tools | TODO plan | TODO what each produced | TODO what was reviewed by hand |

TODO(builder): list any template, UI kit or library reused, with what was changed.

## Known limitations

- One season of synthetic data. Thresholds are fitted to 2025, not validated; the replay shows the stop side only.
- Show-up is observed once, on event day. In season the rule runs on the planned show-up rate, so it catches cost, not low-intent registrations.
- The second-tranche figure rests on one assumed cost (Rs 155). At Rs 250 it is 3,670, not 4,400.
- Channel overlap is assumed, not measured; attribution is the one campaign on the registration row.
- No college, city, gender, age or group field exists, so contingent and commute mechanisms are inferences to test. Venue capacity is unknown.
- Reported reach is summed over days; it is not unique people.
- No sign-in. The Working copy is shared by all visitors; edits carry a daily write limit.
- AI wording results are a dated offline run and can vary; instant answers are deterministic.
- TODO(builder): anything stubbed in `STATUS.md`.

## Corrections log

Four findings believed first and overturned by a finer check.

| First belief | Finer check | Now |
|---|---|---|
| Engaged people show up more (brochure 74.7% vs 61.9%) | Within channel the gap is +1.2 points | Channel-mix effect; no per-person engagement score |
| Reminder emails made no difference | All 1,400 nurture emails were sent before registration | Data says nothing about reminders after registration; Usher refuses the question |
| Paid Social did not saturate (monthly cost per form start) | Weekly: click-through fell from about 2.6-3.0% to 1.2-1.4% from 10 March; registrations from 105-124 to 26-47 a week | It saturated; visible only weekly |
| The stop rule "would have moved Rs 53,250, five weeks early" | That backtest divided by each channel's final show-up rate (50% for Paid Social), which nobody knew in March | Rebuilt on the planned show-up rate in force on the reading day: Rs 41,200, Creator Partners on 2 March, Paid Social on 30 March |

## How the dataset's traps are handled

| Trap | Handling | Effect |
|---|---|---|
| Import copies | De-duplicate on stable IDs | 2 daily, 4 history, 20 check-in rows dropped |
| Internal, staff, test people | External only | 60 people, 40 registrations excluded |
| Denied or unverified check-ins | Admitted and verified only | 50 denied, 30 pending not counted |
| Several check-ins per person | Count people | 3,250 admitted events -> 2,050 |
| Status history | Latest version by the as-of date | 2,500 confirmed, not 2,759 rows |
| Two target versions | Row in force that day | 1,800 / Rs 2,40,000 until 14 March |
| Vendor credits | Net on posting date | Rs 2,74,000, not Rs 2,80,500 |
| Later outcomes | As-of filter inside every view | 0 attendees before 12 April |
| Walk-ins | Counted, no campaign | 125; hence Rs 134 vs Rs 142 |

## Why this transfers

| Festival | Deployed software |
|---|---|
| Registered | Contract signed |
| Attended | Live |
| Stayed | Used daily |
| Returned | Second and third workflows |

A registration, like a signed contract, is a promise. RISA's Series A release says partners "expanded from initial deployment to second and third workflows": the last row. The CEO told [Forbes](https://www.forbes.com/sites/charliefink/2026/01/13/risa-labs-raises-111-million-to-scale-ai-operating-system-for-oncology-workflows/): "We're not building a chatbot or a thin copilot". RISA's engineering talk describes a deterministic decision engine ahead of LLM reasoning, an extracted status that "became a claim to corroborate", rules "tied to their applicable period", "both supportive and contradictory facts", and "Human review remains an explicit outcome". Usher is built the same way: typed functions compute, the model only words the answer, targets apply from their effective date, diagnoses list evidence for and against, and every write waits for a person.

TODO(builder): link the Series A release and the engineering talk.
