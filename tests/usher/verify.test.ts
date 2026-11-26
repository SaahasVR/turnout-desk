// The checker and the number / date readers. No database needed.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Fact } from '../../lib/usher/types.ts';
import { verifyAnswer, templateFromFacts } from '../../lib/usher/verify.ts';
import { findDates, findNumbers, groupIndian, show } from '../../lib/usher/format.ts';
import { evaluate } from '../../lib/usher/tools.ts';
import { findMeasures, parseDates, splitClauses, tagCampaigns, userNumbers, findAmount } from '../../lib/usher/parse.ts';
import { findGap } from '../../lib/usher/gaps.ts';

const fact = (id: string, value: number | string | null, unit: Fact['unit'], extra: Partial<Fact> = {}): Fact => ({ id, label: id, value, unit, kind: 'data', source: 'test', filters: [], asOf: '2025-04-20', workspace: 'original', ...extra });
const FACTS: Fact[] = [
  fact('spend', 274000, 'inr'), fact('att', 2050, 'count'), fact('rate', 0.6875, 'share', { decimals: 2 }), fact('cpa', 133.6585, 'inr_per_unit'),
  fact('fired', '2025-03-02', 'date'), fact('release', 115.357, 'inr_per_unit', { decimals: 1 }), fact('ratio', 4.187, 'ratio'), fact('title', 'Call 77 colleges', 'text'),
];
const check = (text: string, userNumbers: number[] = []) => verifyAnswer({ text, facts: FACTS, userNumbers, allowedDates: ['2025-04-20'], defaultYear: 2025 });

describe('formatting', () => {
  test('Indian digit grouping', () => {
    assert.equal(groupIndian(274000), '2,74,000');
    assert.equal(groupIndian(1029015), '10,29,015');
    assert.equal(groupIndian(999), '999');
    assert.equal(groupIndian(-41200), '-41,200');
  });
  test('show() by unit', () => {
    assert.equal(show(FACTS[0]), 'Rs 2,74,000');
    assert.equal(show(FACTS[2]), '68.75%');
    assert.equal(show(FACTS[3]), 'Rs 134');
    assert.equal(show(FACTS[4]), '2 March 2025');
    assert.equal(show(FACTS[5]), 'Rs 115.4');
    assert.equal(show(FACTS[6]), '4.19 times');
    assert.equal(show(fact('x', null, 'count')), 'no value');
  });
  test('numbers: separators, glued tokens, lakh and percent', () => {
    assert.deepEqual(findNumbers('Rs 2,74,000 and 274,000 and 12.5%').map((n) => n.value), [274000, 274000, 12.5]);
    assert.deepEqual(findNumbers('C03 and wk4 and week-4').map((n) => n.value), [4]);
    assert.equal(findNumbers('Rs 3 lakh')[0].scale, 100000);
    assert.equal(findNumbers('about 50%')[0].percent, true);
  });
  test('dates in several spellings', () => {
    assert.deepEqual(findDates('on 2 March 2025, 2nd Mar, March 2, 02/03/2025 and 2025-03-02', 2025).map((d) => d.iso), ['2025-03-02', '2025-03-02', '2025-03-02', '2025-03-02', '2025-03-02']);
    assert.deepEqual(findDates('31 February 2025', 2025), []);
  });
});

describe('checker: every numeral must be a fact, a fact date or user-typed', () => {
  test('accepts fact values at the shown precision and in either grouping', () => {
    assert.ok(check('Spend was Rs 2,74,000 (274,000) for 2,050 attendees: Rs 134 each, show-up 68.75% (68.8%, 69%).').ok);
    assert.ok(check('Stopped on 2 March 2025; release reading Rs 115.4; 4.19 times.').ok);
    assert.ok(check('Spend was Rs 2.74 lakh.').ok);
  });
  test('rejects an invented number', () => {
    const r = check('Spend was Rs 2,74,000 and attendance rose 12% on last year.');
    assert.equal(r.ok, false);
    assert.deepEqual(r.unmatched, ['12%']);
  });
  test('rejects a wrongly rounded figure and a near miss', () => {
    assert.equal(check('Cost per attendee was Rs 133.').ok, false);
    assert.equal(check('Show-up was 68.7%.').ok, false, '68.75 rounds to 68.8, not 68.7');
    assert.equal(check('2,051 people attended.').ok, false);
    assert.equal(check('Spend was Rs 27,400.').ok, false);
  });
  test('rejects arithmetic the model did itself', () => {
    assert.equal(check('Spend per attendee is 274000 / 2050 = 133.66, so two attendees cost Rs 267.').ok, false);
  });
  test('rejects a date that no fact carries, accepts the date viewed', () => {
    assert.equal(check('It was stopped on 9 March 2025.').ok, false);
    assert.ok(check('As of 20 April 2025 spend was Rs 2,74,000.').ok);
    assert.ok(check('In 2025 spend was Rs 2,74,000.').ok, 'a bare year that belongs to an allowed date');
  });
  test('a percentage must match a share, not any number', () => {
    assert.equal(check('2050% of people attended.').ok, true, 'a count fact written with a percent sign still equals a fact value');
    assert.equal(check('20.5% of people attended.').ok, false);
  });
  test('numbers the user typed are allowed; others are not', () => {
    assert.ok(check('Moving Rs 60,000 would not change the Rs 2,74,000 already spent.', [60000]).ok);
    assert.equal(check('Moving Rs 60,000 would not change the Rs 2,74,000 already spent.').ok, false);
  });
  test('list markers and identifiers are not numerals; numerals inside text facts are allowed', () => {
    assert.ok(check('1. Spend Rs 2,74,000\n2. Attendees 2,050\nChannel C03 at wk4.').ok);
    assert.ok(check('Task: Call 77 colleges.').ok);
  });
  test('empty prose passes; scaled miss fails', () => {
    assert.ok(check('I cannot answer that from this data.').ok);
    assert.equal(check('Spend was Rs 3 lakh.').ok, false);
  });
  test('fallback template lists only facts', () => {
    const t = templateFromFacts(FACTS.slice(0, 2), show);
    assert.match(t, /spend: Rs 2,74,000/);
    assert.ok(check(t).ok);
    assert.match(templateFromFacts([], show), /have not guessed/);
  });
});

describe('calculate: the arithmetic evaluator', () => {
  test('precedence, brackets, unary minus', () => {
    assert.equal(evaluate('a + b * c', { a: 1, b: 2, c: 3 }), 7);
    assert.equal(evaluate('(a + b) / (c - a)', { a: 1, b: 2, c: 4 }), 1);
    assert.equal(evaluate('-a + b', { a: 1, b: 3 }), 2);
  });
  test('rejects unknown names, division by zero and junk', () => {
    assert.throws(() => evaluate('a + z', { a: 1 }), /not a declared variable/);
    assert.throws(() => evaluate('a / b', { a: 1, b: 0 }), /divides by zero/);
    assert.throws(() => evaluate('a ; drop table', { a: 1 }), /cannot read/);
    assert.throws(() => evaluate('(a + 1', { a: 1 }), /bracket/);
    assert.throws(() => evaluate('a b', { a: 1, b: 2 }), /left over/);
  });
  test('literals are reported to the caller', () => {
    const seen: number[] = [];
    evaluate('a * 100', { a: 2 }, (n) => seen.push(n));
    assert.deepEqual(seen, [100]);
  });
});

const CAMPAIGNS = [
  { campaignId: 'C01', campaignName: 'Campus Ambassadors', channel: 'ambassadors', owner: 'Meera Iyer' },
  { campaignId: 'C02', campaignName: 'Paid Social', channel: 'paid_social', owner: 'Arjun Verma' },
  { campaignId: 'C03', campaignName: 'Creator Partners', channel: 'creators', owner: 'Nisha Rao' },
  { campaignId: 'C04', campaignName: 'College Partnerships', channel: 'college_partners', owner: 'Meera Iyer' },
  { campaignId: 'C05', campaignName: 'Student Referrals', channel: 'referrals', owner: 'Dev Malhotra' },
  { campaignId: 'C06', campaignName: 'Organic Search', channel: 'organic', owner: 'Arjun Verma' },
  { campaignId: 'C07', campaignName: 'Community Groups', channel: 'community', owner: 'Nisha Rao' },
];

describe('reading a question', () => {
  test('campaign names and everyday aliases', () => {
    assert.deepEqual(tagCampaigns('paid social vs the influencer channel', CAMPAIGNS).ids, ['C02', 'C03']);
    assert.deepEqual(tagCampaigns('the invite-a-friend scheme', CAMPAIGNS).ids, ['C05']);
    assert.deepEqual(tagCampaigns('Which colleges do our registrants come from?', CAMPAIGNS).ids, [], 'a generic word is not a campaign');
    assert.match(tagCampaigns('Paid Social and Creator Partners together', CAMPAIGNS).text, /@@C02@@\+@@C03@@/);
  });
  test('dates: point in time, ranges, due dates, relative windows', () => {
    assert.equal(parseDates('registrations as of 15 March', '2025-04-20').asOf, '2025-03-15');
    assert.equal(parseDates('spend from 15 March onwards', '2025-04-20').from, '2025-03-15');
    assert.deepEqual([parseDates('between 1 Feb and 28 Feb', '2025-04-20').from, parseDates('between 1 Feb and 28 Feb', '2025-04-20').to], ['2025-02-01', '2025-02-28']);
    assert.equal(parseDates('do it, due 17 March 2025', '2025-03-15').due, '2025-03-17');
    assert.deepEqual([parseDates('spend last week', '2025-03-15').from, parseDates('spend last week', '2025-03-15').to], ['2025-03-03', '2025-03-09']);
    assert.deepEqual([parseDates('clicks in March', '2025-04-20').from, parseDates('clicks in March', '2025-04-20').to], ['2025-03-01', '2025-03-31']);
    assert.equal(parseDates('what about the week before?', '2025-04-20').shiftDays, -7);
    assert.equal(parseDates('goals before the budget was raised', '2025-04-20').budgetChangeRef, 'before');
  });
  test('numbers the user typed, with scale', () => {
    assert.deepEqual(userNumbers('move Rs 60,000 to ##D0##'), [60000]);
    assert.equal(findAmount('a budget of Rs 6,00,000'), 600000);
    assert.equal(findAmount('3 lakh more'), 300000);
    assert.equal(findAmount('20k from here'), 20000);
  });
  test('clauses keep campaign lists and grouped numbers whole', () => {
    assert.deepEqual(splitClauses('how many registrations, how many attended, and what did it cost'), ['how many registrations', 'how many attended', 'what did it cost']);
    assert.equal(splitClauses('a budget of Rs 6,00,000').length, 1);
    assert.equal(splitClauses('Out of everyone who signed up, what fraction walked through the gate').length, 1);
  });
  test('measures, including unfamiliar wording', () => {
    assert.deepEqual(findMeasures('what fraction of everyone who signed up actually walked through the gate'), ['show_rate']);
    assert.deepEqual(findMeasures('what are we paying per head'), ['cost_per_attendee']);
    assert.deepEqual(findMeasures('how much have we burned so far'), ['spend']);
    assert.deepEqual(findMeasures('what was the CAC'), ['cost_per_attendee']);
    assert.deepEqual(findMeasures('how many people got through the door'), ['attended']);
    assert.deepEqual(findMeasures('cost per registration'), ['cost_per_registration']);
    assert.deepEqual(findMeasures('how many registrations and how many confirmed'), ['registrations', 'confirmed']);
    assert.deepEqual(findMeasures('tell me a joke'), []);
  });
  test('known gaps are found, and ordinary questions are not mistaken for them', () => {
    assert.equal(findGap('Which colleges do our registrants come from?')?.key, 'college');
    assert.equal(findGap("What's the gender and age split of attendees?")?.key, 'demographics');
    assert.equal(findGap('How much sponsorship cash has been received so far?')?.key, 'sponsorship');
    assert.equal(findGap('Do reminder messages after registration improve show-up?')?.key, 'post_registration_messages');
    assert.equal(findGap('Which city do attendees travel from, and how far do they come?')?.key, 'location');
    assert.equal(findGap('Did nurture emails improve show-up?')?.key, 'engagement_effect');
    for (const q of ['How far did we get against the visitor goal?', 'What was the average cost per registration?', 'How many people attended?', 'What is the stop line?', 'How many nurture emails were sent?']) assert.equal(findGap(q), null, q);
  });
});
