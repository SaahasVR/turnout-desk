// Questions from the independent blind review (27 Nov 2026) that were answered wrongly or only partly.
// Each asks the analyst with AI wording off and checks the answer contains what the question asked for.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { useTestDatabase } from '../helpers.ts';
import { closePool } from '../../lib/db.ts';
import { askUsher } from '../../lib/usher/index.ts';

before(async () => { await useTestDatabase(); });
after(async () => { await closePool(); });

const ask = async (question: string) => (await askUsher({ question, workspace: 'original', context: null, ai: false }, { llm: null })).answer;

const cases: [string, string[], string[]?][] = [
  // missing field: refuse, never answer with the total
  ['How many attendees aged 18 to 21?', ["can't answer", 'age'], ['2,050 people attended']],
  ['How many attendees were over 25 years old?', ["can't answer"]],
  // two channels, two measures: each channel's own show-up rate
  ['Compare Campus Ambassadors vs College Partnerships on cost per registration and show-up', ['Rs 81', 'Rs 69', '75.0%', '85.6%'], ['Show-up rate: 68.75%']],
  // rank by the measure asked for, with a yes / no
  ['Is Student Referrals still the cheapest per attendee?', ['Yes: Student Referrals', 'Rs 69'], ['Campus Ambassadors at 390']],
  ['Is Paid Social the cheapest per registration?', ['No: Paid Social']],
  // change, not level
  ['Which channel improved most in the last two weeks?', ['against the same number of days before', 'change'], ['Paid Social at Rs 1,320']],
  ["Which channel's cost per registration improved most in March?", ['Most improved', 'Student Referrals']],
  // a step named in words, per channel
  ['Which channel had the biggest drop from registration to confirmation?', ['Creator Partners at 82.9%']],
  // statistics over rows
  ['Median daily spend for Organic Search', ['Median per day']],
  // calculator: back-solve and show-up what-ifs
  ["How many registrations do we need for 3,000 attendees at this year's show-up rate?", ['4,364', '4,182', '1,382 more']],
  ['How many registrations would we need for 3,000 attendees at 80% show-up?', ['3,750']],
  ['What if show-up were 75%?', ['2,225', '175 more', 'Rs 123']],
  ["If Community Groups had Paid Social's show-up rate, how many fewer attendees and what cost per attendee?", ['65 fewer', 'Rs 160'], ['-65']],
  // what-ifs give a number, a caution when the amount is large, and the observed-cost version
  ['Move the Rs 26,000 left into Student Referrals: how many extra attendees?', ['329 expected attendees', '376 attendees', 'Caution']],
  ['What happens if we double Organic Search spend?', ['Rs 14,000', 'expected attendees']],
];

for (const [q, want, notWant] of cases) {
  test(q, async () => {
    const a = await ask(q);
    for (const w of want) assert.ok(a.includes(w), `expected "${w}" in: ${a.slice(0, 400)}`);
    for (const w of notWant ?? []) assert.ok(!a.includes(w), `did not expect "${w}" in: ${a.slice(0, 400)}`);
  });
}
