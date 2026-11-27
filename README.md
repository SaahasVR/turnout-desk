# Turnout Desk

Festival growth dashboard, campaign and task manager, and an embedded analyst (Usher) that answers from the same metric layer. Challenge A (attendee growth), Chennai, at YMCA Grounds, Nandanam.

**Saahas Vijayalakshmi Rajaram | BE22B032 | IIT Madras** (RISA Labs Growth APM assignment)

- Live product: https://turnout-desk-saahas1.vercel.app (no sign-in)
- Three slides: [`deck/Turnout_Desk_3_slides.pdf`](deck/Turnout_Desk_3_slides.pdf)
- Evaluation page in the product: `/eval`

Three things to try: (1) Diagnose, Original data, date 15 March 2025: the day the budget was raised, with the stop rule's readings as they stood. (2) Switch to the Working copy, change a daily spend row or a goal on Campaigns, and ask Usher the same question again: every screen and the answer recompute. (3) Switch AI wording off: the answers keep their numbers, because the numbers never come from the model.

## Screenshots

The live product, for reviewers who cannot open it. Captured on 27 November 2026 from a local copy of the same build and data.

**Overview:** the funnel, goals against actuals, the budget and the target ladder.

![Overview screen](docs/screenshots/1-overview.png)

**Diagnose, as of 15 March 2025:** the stop rule's weekly readings on the day the budget was raised. Creator Partners has already been stopped (ringed on 2 March).

![Diagnose screen as of 15 March 2025](docs/screenshots/2-diagnose-15-march.png)

**The analyst:** asked "The budget just went up Rs 60,000; where should it go?" with AI wording off. Every figure comes from the same calculations as the dashboard; the evidence card under the answer lists them.

![The analyst answering a budget question](docs/screenshots/3-analyst-answer.png)

## How well the chatbot answers

Three tests, all run on 27 November 2026. A fixed set of 45 questions has expected answers computed by a separate pandas script. Two batches of new questions (20, then 15) were written after the build and judged by hand. The first-time results on the new questions are the best guide to how the chatbot handles a question it has not seen.

**New questions, first time asked (judged by hand)**

| Batch | Mode | Right | Partial | Wrong |
|---|---|---|---|---|
| First 20 | Instant answers (no model) | 12 | 5 | 3 |
| First 20 | AI wording on | 13 | 4 | 3 |
| Next 15, after fixing the first batch's misses | Instant answers (no model) | 11 | 2 | 2 |

What went wrong the first time, and what changed:

- Some questions were misread. "Registered through Student Referrals and actually came" returned registrations (350), not attendees (275). "How much of the budget is left" returned the stop rule's held-back money (Rs 41,200), not Rs 26,000. "Cheaper per attendee" and "most expensive per registration" ranked the wrong measure. "What share of attendees came from College Partnerships" returned its show-up rate.
- Partial answers gave the parts but not the result asked for: a channel's count but not its share of the total, a goal and an actual but not the gap, each channel's cost but not the overall average, a show-up rate but not the count of no-shows, the current budget when asked for the one before the raise.
- Each miss was fixed with a general rule (share of a total, overall average, gap to a goal, the earlier budget version, no-shows as a count, and the misread phrasings). Twelve regression tests cover them.
- After the fixes, all 35 new questions are answered correctly, in instant mode locally and with AI wording on against the live site. Because the fixes were made with these questions in view, that is not a held-out score; the first-time rows above are.
- A third check came from an independent reviewer who had not seen the build, on submission day. Of 21 new questions, about 9 were right, 5 partly right and 7 wrong. The main gap was arithmetic the data does not store: registrations needed for a target, a different show-up rate, a median, change over time rather than level. One answer was wrong outright: asked about attendees aged 18 to 21, it gave the total instead of saying there is no age field. Fixes, all general: a back-solve and a show-up what-if with the working shown, a median and average over any daily or weekly list, ranking by change, each channel's own rate when two are compared, a yes or no when one channel is named, a caution when a what-if amount exceeds what the channel has spent, and the attendee estimate at the channel's real cost once the event is over. Fifteen regression tests cover them. Like the batches above, this is not a held-out score.
- Testing also found a fault in AI wording. Before a fix, the model three times said the data could not answer when the figures had been found (for example "the data does not contain the total registrations"). The product now discards AI wording that claims missing data when the tools returned figures, and shows the instant answer instead. The first-batch AI row counts the answers after that fix; before it, AI wording had 4 wrong.

**The fixed set of 45**

| Category | n | Instant answers (no model) | AI wording on |
|---|---|---|---|
| Lookup | 8 | 8/8 | 8/8 |
| Multi-step calculation | 8 | 8/8 | 8/8 |
| Unfamiliar wording | 6 | 6/6 | 6/6 |
| As-of date | 5 | 5/5 | 5/5 |
| Changed data, re-asked | 5 | 5/5 | 3/5 |
| Follow-up | 4 | 4/4 | 3/4 |
| Cannot answer | 5 | 5/5 | 5/5 |
| Task creation with confirmation | 4 | 4/4 | 4/4 |
| Total | 45 | 45/45 | 42/45 |

- Instant answers scored 45/45, which is an upper bound: the set was visible while the reader was built; the first run scored 42/45 and the three failures were fixed with general rules, not answers keyed to questions.
- AI wording scored 42/45 on its first run against the live site (model `gemini-3.5-flash-lite`, the live database, the Working copy edited and reset for the changed-data questions). 38 of the 45 answers were reworded by the model; refusals and task proposals are never reworded, by design. The three failures: one dropped two of the figures asked for; one was the false "cannot answer" fixed above (it passes now); one names a weekly reading's date that the scoring rule forbids because it is also the stop date in the unedited data. Re-run after the fix, two of the three pass. A second full run that evening, after the fixes from the new questions, scored 44/45; the one failure was again the answer that drops two of the figures asked for, which makes it the most likely AI-wording failure. Model output varies from run to run, so expect a point or two either way.
- Questions, expected answers and scoring rules: `eval/EVAL_README.md`. Expected values come from `eval/make_expected.py`, which shares no code with the product and reproduces 87 of 87 reference figures from the raw workbook. The instant run is `npm run eval`; the AI run is the `/api/usher/eval` endpoint with `{ "ai": true, "ids": [...] }`.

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
- Chennai, top-down: Tamil Nadu enrols 35.8 lakh higher-education students, a gross enrolment ratio of 52.3 against 30.0 for India (AISHE 2023-24; Delhi is marginally higher at 53.0). No district-level student count was found, so the Chennai figure is an estimate: Chennai district holds 6.4% of the state's population and the Chennai urban agglomeration 12.0% (Census 2011: 46,46,732 and 86,53,521 of 7,21,47,030), which gives about 2.3 to 4.3 lakh students. This assumes students are spread like population; colleges cluster in the city, so the true figure is probably higher. The 2,050 attendees of 2025 are 0.9% of the lower estimate and the highest target in the plan (about 4,400) is 1.9%. The number of students is not what limits the plan; budget and show-up are.

## Model of record (detailed calculations)

Script: `deck/model_of_record.py` (reads the raw workbook with pandas; 83 of 83 internal checks pass). Every slide figure: `deck/deck_numbers.json`. The product's Data screen recomputes the comparable figures from its own SQL views and shows any mismatch.

| Rung | Attendees | Budget | Arithmetic |
|---|---|---|---|
| Base, committed | 2,470 | Rs 3,00,000 (Rs 121 each) | 2,050 - 233 + 521 + 132 |
| Stretch, same money | about 2,990 | Rs 3,00,000 (Rs 100 each) | base + 524 |
| Second Rs 3 lakh, conditional | up to about 4,400 | Rs 6,00,000 | 2,470 + 3,00,000 / 155 = 4,405 |

- Base: -233 = cap Paid Social (102) and cut Creator Partners (130.5). +521 = relationship channels funded at 1.5x their 2025 cost per attendee (578.3 gross less 10% overlap, 57.8). +132 = gate desk 42.0, unconfirmed registrations 50.1, commit-to-come prompt 19.2, follow-up calls 20.3.
- Stretch (+524): relationship channels hold 2025 cost with 5% overlap (+304), crew test fully used (+92), prompt lifts show-up 8 points on paid and creator registrants (+71), unconfirmed (+25), follow-up calls (+20), gate (+12).
- Second tranche: Rs 155 per added attendee is an assumption (1.8x the relationship channels' 2025 average of Rs 86.5).
- Stop rule. Each Sunday, per channel: net spend over the last 28 days / (registrations in those days x planned show-up rate). At or under Rs 130 scale; Rs 130-250 change; over Rs 250 on two Sundays running, with 50+ registrations each, stop until a person reopens it. 2025 replay: Creator Partners reads 312 then 336 and stops 2 March (Rs 34,600 unspent); Paid Social reads 265 then 319 and stops 30 March (Rs 6,600). Total Rs 41,200. No relationship channel fires.
- Release test for the second Rs 3 lakh, in two halves at weeks 4 and 6: pooled relationship-channel cost per registration at or under the season line (Rs 135, 123, 113, 103 for weeks 3-6) on two Sundays running, and registrations at 22% / 41% of goal. 2025 read Rs 115.4, 105.0, 96.6, 88.2 with pace 625 and 1,174 of 2,800. The line is 2025 x 1.17, so 2025 passes the cost condition by construction; the test asks whether the new season stays within 17% of 2025.

## Assumptions and estimates

Every figure that is not read straight from the 2025 workbook is one of three kinds, and each says why it has the value it has.

- **ESTIMATE:** a reasoned figure, set from the 2025 data or a named benchmark.
- **BENCHMARK:** taken from an outside source.
- **CHOICE:** a decision in the plan, not a prediction.

| Item | Value | Basis | Label |
|---|---|---|---|
| Baseline funnel, channel table, leak ledger | above | Read from the workbook after de-duplication and exclusions | DATA |
| Targets and budget versions (15 Jan, 15 Mar 2025) | 1,800 then 2,200 visitors; Rs 2,40,000 then Rs 3,00,000 | Targets sheet | DATA |
| Planned show-up rate used by the stop rule | 64.3%, then 68.75% | Visitor goal / registration goal in force on the day | DATA |
| Walk-ins | 125 | Held at the 2025 count; nothing in the plan targets walk-ins | ESTIMATE |
| Cost of added relationship-channel spend | 1.5x the 2025 average (base), 1.0x (stretch) | The dearest relationship channel in 2025 cost Rs 108 per attendee, 1.25 x the Rs 86.5 average. Added spend reaches students those channels did not, so it is set higher again: 1.5 x, about Rs 130. The stretch holds the 2025 average, which four of the five relationship channels met or beat | ESTIMATE |
| Overlap between channels | 10% base, 5% stretch | Cannot be measured: the workbook credits each person to exactly one campaign (0 of 2,800 registrants were touched by two). A guard for contingents and referrals reaching the same students | ESTIMATE |
| Gate losses recovered by a desk | 70% base, 90% stretch | Of the 60 people lost at the gate, 30 were left unverified (fixable at a desk) and 30 were denied and never admitted. All 30 unverified plus a third of the denied is 40 of 60; the stretch adds 80% of the denied, 54 of 60 | ESTIMATE |
| Unconfirmed registrations recovered | 60% base, 90% stretch | Of the 117, 88 were waitlisted by the organiser and 29 never moved past "interested". The waitlist began at the 81st registration and ran all season, so it was not a venue limit and confirming them is the organiser's own decision. The base confirms four in five of the waitlisted and none of the interested (about 60%), allowing for people who made other plans while waiting; the stretch confirms all the waitlisted and half the interested (about 90%) | ESTIMATE |
| Follow-up calls to interested non-registrants | 10% base, 20% stretch | 2025 turned 50.5% of form starts into registrations. These 293 people started or took the brochure and stopped, so a fifth of that rate (base) and two fifths (stretch) | ESTIMATE |
| Commit-to-come prompt lift | +4 points on Paid Social and Creator registrants (base); +8 there and +2 elsewhere (stretch) | Writing down a date and time raised follow-through by 4.0 points (Milkman et al.); text reminders raised attendance by 10.8 points (Cochrane), so the stretch takes about three quarters of that. Registrants who already show up at 75% to 86% get little | BENCHMARK |
| Crew test | about 9 crews of 10 people; scale at 6 crews by week 4 with 8 confirmed each; stop under 3 | College-fest group-dance entries are commonly capped at 8 to 16 performers (10 at Manipal's Rubaru, 12 at Sangam's La Union, 16 at Aquaregia); quiz and music crews are smaller and bring supporters, so 10 people. Rs 12,000 / Rs 130 / 10 is about 9 crews; scale and stop are two thirds and one third of that ceiling; 8 of 10 is the 2025 confirm rate rounded down; week 4 is the release-test checkpoint | ESTIMATE |
| Pay per verified arrival | Rs 130 | Equal to the scale line, the most the plan pays for an added attendee anywhere else | ESTIMATE |
| Cost per added attendee, second tranche | Rs 155 | 1.8 x the 2025 relationship-channel average (Rs 86.5). It assumes those channels absorb about four times their 2025 spend, so costs rise further than the base's 1.5x. Shown with a range: Rs 144 gives about 4,550; Rs 250 gives 3,670. The weakest estimate in the plan | ESTIMATE |
| Scale and stop lines | Rs 130 and Rs 250 per expected attendee | Rs 130 is the cost the plan assumes for added spend (the row above, anchored on the Rs 108 dearest channel), so a channel reading under it is beating the plan. Rs 250 sits just under Paid Social's 2025 Rs 274 per attendee; two Sundays running are required because Campus Ambassadors read Rs 274 once without being a bad channel. Not validated on a second season | ESTIMATE |
| Minimum registrations for a reading | 50 | Below 50, one registration moves a reading by more than 2% | ESTIMATE |
| Release lines for the second tranche | 2025 x 1.17 | 1.17 is the base plan's own cost ratio, so the test asks whether the new season stays within 17% of 2025's cost at the same week | ESTIMATE |
| Release pace | 22% of the registration goal by week 4, 41% by week 6 | 2025's own pace at the same weeks (22.3% and 41.9%), rounded down | ESTIMATE |
| Unconfirmed escalation | over 20 on any day | A sixth of the 117 left unconfirmed over the whole 2025 season, arriving on one day | ESTIMATE |
| Gate lines | second desk above 2% unresolved in an hour; target 0.5% | Two thirds and a sixth of 2025's 3.0% (60 of 1,985 arrivals) | ESTIMATE |
| Referral lines | scale at 0.045 a week, stop the reward under 0.025 | 0.045 was 2025's best week; 0.025 is where 2025 ran with no reward | ESTIMATE |
| Prompt reply lines | scale at 60%, stop under 40%; stop if opt-outs exceed 5% | No reply-rate history exists. 2025 nurture emails were opened 70.9% of the time and clicked 29.2%; a reply asks more than an open and less than a sign-up, so the lines sit between the two. The emails drew 229 opt-outs on 1,400 sends (16.4%) from people who had not registered; a message to registrants should draw far fewer, so 5% | ESTIMATE |
| Prompt timing | 3 days before | Late enough to be remembered, early enough for a freed place to go to an unconfirmed registrant | ESTIMATE |
| Scale step | Rs 10,000 | About the size of the reserve (Rs 10,200), so one step can be funded without cutting another line | ESTIMATE |
| Evidence weights | 1.0, 0.7, 0.4 | Counted in the data, extrapolated from an observed channel, outside benchmark only. The ranking framework | CHOICE |
| Budget split | Paid Social Rs 52,800, creators Rs 15,000, reserve Rs 10,200, crew test Rs 12,000, the rest to relationship channels and show-up operations | Paid Social is capped at what it spent before 3 March 2025 (Rs 52,800), the week its cost rose from Rs 222 to Rs 394 per attendee; creators keep about a quarter of their 2025 spend under the weekly stop rule; the reserve is about one Rs 10,000 scale step; the money moved goes to the channels where people turned up | CHOICE |
| Tamil Nadu gross enrolment ratio | 52.3 against 30.0 for India | AISHE 2023-24 | BENCHMARK |
| Students in Chennai | about 2.3 to 4.3 lakh | 35.8 lakh enrolled in Tamil Nadu (AISHE 2023-24) x Chennai's 6.4% to 12.0% share of the state's population (Census 2011, district and urban agglomeration). Probably low, because colleges cluster in the city | ESTIMATE |
| Venue | YMCA Grounds, Nandanam | The brief names no venue. No published capacity, but an organiser reported over 17,000 people at the KYN Live concert there in March 2025 and a 2011 concert is listed at 20,000; the plan needs room for about 1,720 people on day one (3,070 with the second tranche). Hire is outside the Rs 3,00,000 marketing budget and is not costed | CHOICE; crowd figures BENCHMARK |
| Pilot colleges for contingents | Loyola, Presidency, Madras Christian College (NIRF 2025 college ranks 14, 15, 16), Stella Maris, Ethiraj, Women's Christian College, Queen Mary's, College of Engineering Guindy, SRM Kattankulathur, SSN | Chosen on national ranking and transport access; none has been contacted | CHOICE |

## Data sources

- Assignment workbook `Attendee_Dataset.xlsx` (synthetic; records 15 January-20 April 2025). Loaded verbatim; never modified.
- [AISHE 2023-24 report](https://cdnbbsr.s3waas.gov.in/s392049debbe566ca5782a3045cf300a3c/uploads/2026/07/202607131602421770.pdf): enrolment ratios.
- [Cochrane review](https://www.cochrane.org/evidence/CD007458_mobile-phone-messaging-reminders-attendance-healthcare-appointments): text reminders, attendance 67.8% -> 78.6% (health appointments, not festivals).
- [BMC Public Health, Punjab trial](https://pmc.ncbi.nlm.nih.gov/articles/PMC11382525): WhatsApp reminders, no significant effect at a low baseline.
- [Milkman et al.](https://pmc.ncbi.nlm.nih.gov/articles/PMC3127912): writing down a date and time raised uptake 33.1% -> 37.1%.
- [Census of India 2011, Tamil Nadu districts](https://www.census2011.co.in/census/state/districtlist/tamil+nadu.html) and [Chennai urban agglomeration](https://www.census2011.co.in/census/metropolitan/435-chennai.html): population shares used for the Chennai student estimate.
- [Chennaivision, KYN Live at YMCA Grounds](https://chennaivision.com/chennai-grooves-at-the-kyn-live-fusion-music-concert/) and [Wikipedia, Yuvan: Live in Concert](https://en.wikipedia.org/wiki/Yuvan_%E2%80%93_Live_in_Concert): crowd figures at the proposed venue (17,000 and 20,000; organiser and encyclopaedia figures, not audited).
- [PheedLoop Report #05](https://pheedloop.com/blog/event-data-lab-report-5): median no-show about 28% for free events.

## Prioritization framework

Rank = added verified attendees after overlap x evidence weight, then rupees per attendee, then how soon the result can be read. Weights: 1.0 counted in the data; 0.7 extrapolated from an observed channel; 0.4 outside benchmark only.

| # | Idea | Base | Stretch | Evidence weight | Score (base x weight) | Budget (Rs) | Bet |
|---|---|---|---|---|---|---|---|
| 1 | College contingents, captains paid per verified check-in | +348 | +552 | 0.7 | 244 | 1,42,000 | Double down |
| 2 | Nobody left in limbo: 117 unconfirmed registrations, a gate desk for the 60 lost there, follow-up calls | +112 | +170 | 1.0 | 112 | 21,200 | Double down |
| 3 | Bring-two-friends link, paid on the friend's check-in | +130 | +206 | 0.7 | 91 | 34,000 | Fund |
| 4 | Commit-to-come prompt 3 days before, against a control group | +19 | +90 | 0.4 | 8 | 4,000 | Test small |
| 5 | Compete as a crew: open-stage slots for college crews, the crew lead paid Rs 130 per verified arrival | 0 | +92 | 0.4 | 0 | 12,000 | Test small |

The rest of the Rs 3,00,000: Organic Search Rs 19,000 (+42), and the reduced lines, Rs 67,800: Paid Social capped at Rs 52,800 and creators cut to Rs 15,000, which stays under the weekly stop rule. The lines sum to Rs 3,00,000. Against 2025, Rs 84,200 moves out of cold reach (Paid Social and flat-fee creators). Cuts cost 233 attendees in the base case. Rejected: cold Paid Social and flat-fee creators past the stop line; per-person engagement scoring; more pre-registration nurture email; a deposit for everyone.

**Why idea five is a crew test.** The other four ideas convert people who would already consider coming; an independent review of the deck said none gives anyone a new reason to attend. Idea five does: a stage. Dance, music, quiz and gaming crews from colleges outside the ten pilot colleges get open-stage slots, and the crew lead earns Rs 130 for each person verified at the gate, members or supporters. What is new is the slot, not the payment, which is how it differs from idea one's captains.

- There is no 2025 data for it, so it counts as zero in the base and the loss is capped at Rs 12,000.
- The +92 in the stretch is Rs 12,000 / Rs 130: a budget ceiling (about nine crews of ten), not a forecast.
- It is offered to a random half of the clubs approached, so check-ins can be compared with the half not offered. With about nine crews this shows direction, not significance.
- Its thresholds are in uptake, not cost: at a fixed Rs 130 per arrival the cost per attendee never moves, so the cost lines could never fire. Scale at 6 or more crews registered by week 4 with 8 or more people confirmed each; stop under 3 crews.
- It needs stage slots from the programming team, which marketing does not control. A check-in pays out once, even if it also came through a captain or a referral link.

Considered for the same slot and set aside: buses from campuses 30 to 150 km away (a seat costs more than Rs 130, so the arithmetic changes); a day for Class 12 students choosing a college (off-brief for a college festival, and minors need consent); a young-alumni evening (one session only, weak pull). In the version before this change, the Rs 12,000 test paid creators per verified arrival.

## Setup

```
npm install
export DATABASE_URL=postgres://...   # required (Neon, or local Postgres 16)
export GEMINI_API_KEY=...            # optional; without it Usher gives instant answers
npm run seed:export -- /path/to/Attendee_Dataset.xlsx   # workbook -> db/seed/*.csv, duplicates kept
npm run db:setup                     # schema, views, load Original, copy to Working copy
npm run dev
npm test                             # 285 tests: metric functions against the pandas oracle, plus Usher
npm run test:ui                      # 214 page and edit-route checks (needs a build: npm run build)
npm run eval                         # the 45 questions, instant answers; writes eval/RESULTS.md
python3 -I eval/make_expected.py /path/to/Attendee_Dataset.xlsx   # expected answers
```

- Optional: `GEMINI_MODEL` (default `gemini-3.5-flash-lite`), `GEMINI_FALLBACK_MODEL` (default `gemini-3.8-flash`), `GEMINI_TIMEOUT_MS` (default 20000), `USHER_DAILY_LLM_LIMIT` (default 300; past it, Usher gives instant answers).
- Node 22. `npm run build` runs the database setup first when `DATABASE_URL` is set, so a Vercel deploy seeds an empty database by itself.
- The same evaluation can be run from the product at `/eval` (instant answers).
- Reset to the original data: "Reset to Original" on the Data screen, or `npm run db:setup:force`. Tasks and the edit log survive a reset. Original is locked; no endpoint writes to it.

## Tools used

| Tool | Plan | Used for | Reused / modified / verified |
|---|---|---|---|
| Next.js 16 on Vercel | Hobby (free) | App, API routes, hosting | Written for this assignment; no starter template or UI kit |
| Neon Postgres (through Vercel's integration) | Free | Data, SQL metric views | Views verified against pandas at several dates |
| Google Gemini API, `gemini-3.5-flash-lite` then `gemini-3.8-flash` | Free tier, no billing attached; capped in code at 300 calls a day | Maps unfamiliar wording to tools; writes prose | A code check blocks any numeral that is not a tool output or user-typed |
| pandas | open source | Oracle tests, evaluation answers | Independent of the SQL |
| Claude (Anthropic), used as a coding and research assistant | Claude Max | Wrote most of the code, the SQL views, the tests, the slide builder and first drafts of this README under my direction; ran the web research; ran several rounds of adversarial review of the plan | See below |
| reportlab, matplotlib | open source | Build the three slides from `deck/deck_numbers.json` | Every slide figure is generated from the model script, none typed by hand |
| `pg`, `geist` (font) | open source | Database driver; typeface | Unmodified |

**How AI assistance was used and checked.** I set the problem framing, chose Challenge A and Chennai, picked the venue and pilot colleges, decided the order of the ideas, and chose the scope. Claude did most of the typing. What makes the output trustworthy is not who typed it but the checks around it:

- Every metric is computed twice by code that shares nothing: SQL views in the product, pandas in `tests/oracle` and `eval/make_expected.py`. 191 tests compare them at several dates.
- The model script asserts 83 figures; the Data screen compares 347 slide values against the live metric layer.
- Four early findings were wrong and were caught by finer checks; they are in the corrections log below rather than hidden.
- The palette and typeface follow RISA Labs' public website (black, white, blue `#0F5BFF`, Geist). No RISA logo or asset is used.

Nothing was reused from another project, and no code was taken from other candidates' submissions.

## Known limitations

- One season of synthetic data. Thresholds are fitted to 2025, not validated; the replay shows the stop side only.
- Show-up is observed once, on event day. In season the rule runs on the planned show-up rate, so it catches cost, not low-intent registrations.
- The second-tranche figure rests on one assumed cost (Rs 155). At Rs 250 it is 3,670, not 4,400.
- Channel overlap is assumed, not measured; attribution is the one campaign on the registration row. "Relationship channels" in this submission means the five channels outside cold reach, which includes Organic Search: it is not a relationship channel in the usual sense, but its registrants show up at the same high rate (78%).
- The weekly rule reads a channel's blended cost over four weeks, which can hide a rising cost on the added spend. The Diagnose screen's week-on-week table shows each channel's latest-week cost per registration for that.
- The attribution check on the Paid Social cap compares College Partnerships and Student Referrals registrations in the two weeks after the cap with the two weeks before. In 2025 the same weeks rose from 74 to 125 (+69%), so the cap is revisited if they rise by less than 34%, half of that; the check cannot separate cold reach from seasonality.
- The evidence weight of 1.0 for idea two reflects that its losses are counted in the data; its recovery rates are estimates. At 0.7 its score would be 79, below the referral link's 91.
- No college, city, gender, age or group field exists, so contingent and commute mechanisms are inferences to test. The venue has no published capacity; the crowd figures cited for it are press reports.
- Reported reach is summed over days; it is not unique people.
- No sign-in. The Working copy is shared by all visitors; edits carry a daily write limit.
- AI wording scored 42/45 on the fixed set and 13 of 20 right on the first batch of new questions (see the chatbot section). With AI wording on, answers sometimes carry stiff filler such as "this figure is data"; the figures are checked, the prose is not polished. It can be slow: Google's larger model returned "high demand" errors during testing, which is why the smaller model is tried first and the timeout is 20 seconds. When the model fails, is slow, or writes a number that is not in the facts, Usher shows the instant answer and says why.
- Instant answers match questions by pattern. A question that resembles a known pattern can get a confident answer to a slightly different question; the evidence card shows which figures were used. Known misses from earlier checks: "average spend per day" lists the days without the average; "registered but never confirmed" gives both counts but not the difference; "impressions per rupee" gives impressions only; "when did Paid Social start" is not understood; judgement questions ("is the stop rule too strict") return the status without a judgement.
- "Attendees by day" counts each person on their first day only.
- There are no automated browser tests; pages and edit routes are checked over HTTP, and the chat panel was checked by hand.
- The site's first request after a quiet period takes about three seconds while the database wakes.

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
| Denied or unverified check-ins | Admitted and verified only | 50 denied scans (50 people, 20 of whom were admitted later) and 30 pending scans (30 people) not counted; 60 people never got in |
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

A registration, like a signed contract, is a promise. RISA's [Series A release](https://www.prnewswire.com/news-releases/risa-labs-closes-11-1m-series-a-to-scale-ai-operating-system-for-oncology-nationwide-302659644.html) says partners "expanded from initial deployment to second and third workflows": the last row. The CEO told [Forbes](https://www.forbes.com/sites/charliefink/2026/01/13/risa-labs-raises-111-million-to-scale-ai-operating-system-for-oncology-workflows/): "We're not building a chatbot or a thin copilot". RISA's [engineering talk](https://www.ai.engineer/talks/_cVfz88_j7A-oncology-workflows-run-without-human-touch) at AI Engineer World's Fair 2026 describes a build order that starts with deterministic checks and ends with a reasoning layer, an extracted status that "became a claim to corroborate", rules "tied to their applicable period", "both supportive and contradictory facts", and "Human review remains an explicit outcome". Usher is built the same way: typed functions compute, the model only words the answer, targets apply from their effective date, diagnoses list evidence for and against, and every write waits for a person.
