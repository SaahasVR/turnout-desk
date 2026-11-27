// AI wording that claims the data is missing, when the tools found figures, is discarded (false refusals seen live).
import test from 'node:test';
import assert from 'node:assert/strict';
import { claimsMissing } from '../../lib/usher/index.ts';

test('flags wording that says the data cannot answer', () => {
  assert.equal(claimsMissing('The data does not contain the total registrations needed to calculate a share.'), true);
  assert.equal(claimsMissing('The data cannot answer because cost data is missing.'), true);
  assert.equal(claimsMissing('The data cannot answer which channel the ones turned away were from.'), true);
});

test('leaves ordinary answers and causal caveats alone', () => {
  assert.equal(claimsMissing('College Partnerships had the highest show-up rate at 85.6%.'), false);
  assert.equal(claimsMissing('These are associations from one season; the data cannot prove what caused the differences.'), false);
});
