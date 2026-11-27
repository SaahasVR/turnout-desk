// Answers to questions written after the build (two fresh batches, 27 Nov 2026) that were misread at first.
// Each asks the analyst with AI wording off and checks the figure the question asked for is in the answer.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { useTestDatabase } from '../helpers.ts';
import { closePool } from '../../lib/db.ts';
import { askUsher } from '../../lib/usher/index.ts';

before(async () => { await useTestDatabase(); });
after(async () => { await closePool(); });

const ask = async (question: string) => (await askUsher({ question, workspace: 'original', context: null, ai: false }, { llm: null })).answer;

const cases: [string, string][] = [
  ['What share of registrations came from Paid Social?', '24.3%'],
  ['What was the average cost per registration across all channels?', 'Across all channels: Rs 98'],
  ['By how much did we miss the visitor goal?', 'missed by 150'],
  ['What was the marketing budget before it was raised?', 'Before it was raised, the budget was Rs 2,40,000'],
  ['How many Creator Partners registrants confirmed but never came?', '115 confirmed but did not attend'],
  ['How many people registered through Student Referrals and actually came?', '275'],
  ['How much of the budget is left unspent?', 'Rs 26,000 is left'],
  ['Was Student Referrals cheaper per attendee than College Partnerships?', 'Rs 69'],
  ['What percentage of the budget did we spend?', '91.3%'],
  ['Which channel was the most expensive per registration?', 'Creator Partners at Rs 169'],
  ['What share of attendees came from College Partnerships?', '20.0%'],
  ['How far short of the registration goal were we?', 'missed by 400'],
];
for (const [q, want] of cases) test(q, async () => { const a = await ask(q); assert.ok(a.includes(want), `expected "${want}" in: ${a.slice(0, 300)}`); });
