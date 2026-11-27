// Three misreads found by 20 fresh questions on the live site (27 Nov 2026), fixed with general patterns.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findMeasures, splitClauses } from '../../lib/usher/parse.ts';

test('"registered through X and actually came" stays one clause and asks for attendees', () => {
  const c = splitClauses('How many people registered through Student Referrals and actually came?');
  assert.equal(c.length, 1);
  assert.deepEqual(findMeasures(c[0]), ['attended']);
});

test('"cheaper per attendee" is a cost per attendee', () => {
  assert.ok(findMeasures('Was Student Referrals cheaper per attendee than College Partnerships').includes('cost_per_attendee'));
});

test('plain "and" still splits two questions', () => {
  assert.equal(splitClauses('How many registered and how many confirmed?').length, 2);
});
