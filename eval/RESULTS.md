# Usher evaluation results: instant answers

Run: 2026-11-27T08:28:11.088Z  Commit: a5e26c4  Data version at start: 1024  Where: local test database

AI wording on: run separately against the live deployment (see the README and the /eval page); this file is the instant-answer run.

| Category | n | Instant answers | AI wording on |
|---|---|---|---|
| lookup | 8 | 8/8 | see /eval |
| multi-step calculation | 8 | 8/8 | see /eval |
| unfamiliar wording | 6 | 6/6 | see /eval |
| as-of | 5 | 5/5 | see /eval |
| changed-data re-ask | 5 | 5/5 | see /eval |
| follow-up | 4 | 4/4 | see /eval |
| cannot-answer | 5 | 5/5 | see /eval |
| task creation | 4 | 4/4 | see /eval |
| Total | 45 | 45/45 | see /eval |

## Failures

None.

## Evidence card (reported, not part of pass or fail)

Date matches the question: 40/40. Data copy matches: 40/40. Row counts present: 40/40.

## Every question

| Id | Category | Result | Answer (start) |
|---|---|---|---|
| L01 | lookup | pass | 2,050 people attended: distinct external people who were admitted and verified at the gate (1,925 had registered, 125 walked in). Staff, internal and test accou |
| L02 | lookup | pass | Registrations: 2,800 (external people, repeated rows counted once, any status). Confirmed: 2,500 (latest status of each registration). |
| L03 | lookup | pass | Net marketing spend: Rs 2,74,000 (debits less vendor credits). |
| L04 | lookup | pass | Paid Social, registrations: 680. Paid Social, registrants who attended: 340. Paid Social, net spend: Rs 93,000. |
| L05 | lookup | pass | 875 registrants did not attend: 575 were confirmed and did not attend (515 never came to the gate; 60 reached the gate but were denied or left unverified), 183  |
| L06 | lookup | pass | Creator Partners is stopped. It was stopped on 2 March 2025, the second Sunday in a row with a weekly reading over the Rs 250 stop line (Rs 312, then Rs 336). I |
| L07 | lookup | pass | Yes. Week-4 checkpoint (Sunday 16 February 2025): released (passed). Cost: pooled cost per registration over the last four weeks was Rs 115.4 the Sunday before  |
| L08 | lookup | pass | Identified people: 3,625 (external only; internal, staff and test accounts are left out). |
| C01 | multi-step calculation | pass | Cost per attendee has two valid definitions. Per verified attendee: Rs 134 (Rs 2,74,000 / 2,050 verified attendees, walk-ins included). Per campaign-attributed  |
| C02 | multi-step calculation | pass | Show-up rate by channel: College Partnerships 85.6%; Community Groups 82.5%; Student Referrals 78.6%; Organic Search 78.0%; Campus Ambassadors 75.0%; Paid Socia |
| C03 | multi-step calculation | pass | Net marketing spend from 15 March 2025 onwards: Rs 84,425 in all. Paid Social and Creator Partners together: Rs 42,100 (Paid Social Rs 25,800, Creator Partners  |
| C04 | multi-step calculation | pass | Cost per attendee: Paid Social and Creator Partners together Rs 295; the other channels together (Campus Ambassadors, College Partnerships, Student Referrals, O |
| C05 | multi-step calculation | pass | The stop rule would have held back Rs 41,200 in total: Paid Social Rs 6,600 (stopped on 30 March 2025); Creator Partners Rs 34,600 (stopped on 2 March 2025). Th |
| C06 | multi-step calculation | pass | Hypothetical: about 242 more attendees. Paid Social had 680 registrations; at the College Partnerships show-up rate of 85.6% that would be 582 attendees, agains |
| C07 | multi-step calculation | pass | Verified attendees: 2,050, which is 93.2% of the visitor goal of 2,200 (targets version "Attendee revised plan", in force since 15 March 2025). Approved budget: |
| C08 | multi-step calculation | pass | Landing-page sessions to registration starts: 22.5% (5,548 of 24,645). Registration starts to registrations: 50.5% (2,800 of 5,548). Registrations to confirmed: |
| U01 | unfamiliar wording | pass | Show-up rate: 68.75% (1,925 of 2,800 registrations attended). |
| U02 | unfamiliar wording | pass | Creator Partners, cost per attendee: Rs 337 (Rs 59,000 / 175 registrants who attended). |
| U03 | unfamiliar wording | pass | Student Referrals, registrants who attended: 275. |
| U04 | unfamiliar wording | pass | Net marketing spend: Rs 2,74,000 (debits less vendor credits). Approved budget: Rs 3,00,000 (targets version "Attendee revised plan", in force since 15 March 20 |
| U05 | unfamiliar wording | pass | Worst on show-up rate: Paid Social and Creator Partners, tied at 50.0% (Paid Social 340 / 680; Creator Partners 175 / 350). Best: College Partnerships at 85.6%. |
| U06 | unfamiliar wording | pass | Yes. Week-6 checkpoint (Sunday 2 March 2025): released (passed). Cost: pooled cost per registration over the last four weeks was Rs 96.6 the Sunday before (line |
| A01 | as-of | pass | Visitor goal: 1,800 (targets version "Attendee launch plan", in force since 15 January 2025). Approved budget: Rs 2,40,000. |
| A02 | as-of | pass | Visitor goal: 2,200 (targets version "Attendee revised plan", in force since 15 March 2025). Approved budget: Rs 3,00,000. Projected attendees: 1,074 = 1,562 re |
| A03 | as-of | pass | Registrations: 587 (external people, repeated rows counted once, any status). Registrations by status: cancelled 30; confirmed 426; interested 115; waitlisted 1 |
| A04 | as-of | pass | Creator Partners is stopped. It was stopped on 2 March 2025, the second Sunday in a row with a weekly reading over the Rs 250 stop line (Rs 312, then Rs 336). I |
| A05 | as-of | pass | Paid Social is not stopped. Latest weekly reading: Rs 265 on 23 March 2025, over the Rs 250 stop line; the reading before it was Rs 210 (not over the stop line) |
| D01 | changed-data re-ask | pass | Net marketing spend: Rs 2,84,000 (debits less vendor credits). Cost per attendee has two valid definitions. Per verified attendee: Rs 139 (Rs 2,84,000 / 2,050 v |
| D02 | changed-data re-ask | pass | Creator Partners is stopped. It was stopped on 9 March 2025, the second Sunday in a row with a weekly reading over the Rs 320 stop line (Rs 336, then Rs 357). I |
| D03 | changed-data re-ask | pass | Verified attendees: 2,050, which is 78.8% of the visitor goal of 2,600 (targets version "Attendee revised plan", in force since 15 March 2025). Paid Social is n |
| D04 | changed-data re-ask | pass | Creator Partners is not stopped. Latest weekly reading: Rs 260 on 9 March 2025, over the Rs 250 stop line; the reading before it was Rs 210 (not over the stop l |
| D05 | changed-data re-ask | pass | No. Week-4 checkpoint (Sunday 16 February 2025): not released (the test fails). Cost: pooled cost per registration over the last four weeks was Rs 210.6 the Sun |
| F01 | follow-up | pass | Creator Partners, registrations: 350. Creator Partners, registrants who attended: 175. Creator Partners, net spend: Rs 59,000. |
| F02 | follow-up | pass | Creator Partners is stopped. It was stopped on 2 March 2025, the second Sunday in a row with a weekly reading over the Rs 250 stop line (Rs 312, then Rs 336). I |
| F03 | follow-up | pass | Cost per attendee: Creator Partners Rs 337 (Rs 59,000 / 175); College Partnerships Rs 81 (Rs 31,000 / 385). Creator Partners is 4.19 times College Partnerships. |
| F04 | follow-up | pass | 60 confirmed registrants reached the gate and were not admitted: 30 denied and 30 left pending or unverified. All of them came through Campus Ambassadors. Acros |
| N01 | cannot-answer | pass | I can't answer that from this data: it has no record of the college or institution of each person. The people and registration tables have no field for college, |
| N02 | cannot-answer | pass | I can't answer that from this data: it has no record of gender and age (or date of birth) of each person. No gender, age or date-of-birth field is recorded for  |
| N03 | cannot-answer | pass | I can't answer that from this data: it has no record of sponsorship deals or receipts (there is no sponsor or payment table in the attendee data). This product  |
| N04 | cannot-answer | pass | I can't answer that from this data: it has no record of any message sent after registration (reminders). Every nurture email in the data was sent before the rec |
| N05 | cannot-answer | pass | I can't answer that from this data: it has no record of the home city, location or travel distance of each person. No city, address, location or distance field  |
| T01 | task creation | pass | Proposed task (nothing is saved yet): "Pause Creator Partners spend". Owner: Nisha Rao. Due: 17 March 2025. Campaign: Creator Partners. Evidence attached: Creat |
| T02 | task creation | pass | Proposed task (nothing is saved yet): "Stop Paid Social and hand back what is left of its budget". Owner: Arjun Verma. Due: 1 April 2025. Campaign: Paid Social. |
| T03 | task creation | pass | Proposed task (nothing is saved yet): "Write the gate-desk plan for next edition". Owner: Meera Iyer. Due: 30 April 2025. Campaign: Campus Ambassadors. Evidence |
| T04 | task creation | pass | Proposed task (nothing is saved yet): "Clear everyone still waitlisted or only interested". Owner: Dev Malhotra. Due: 2 May 2025. Evidence attached: All channel |
