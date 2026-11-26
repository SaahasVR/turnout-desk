// The checker: before an answer is returned, every numeral in its prose must match a fact value (at the precision
// shown), a date carried by a fact, or a number the user typed. Otherwise the prose is rejected and the caller
// falls back to a templated answer built from the facts.
import type { Fact } from './types.ts';
import { findDates, findNumbers, roundTo } from './format.ts';

export interface VerifyInput {
  text: string;
  facts: Fact[];
  userNumbers: number[];
  /** Dates that may be named: the date viewed, dates in the question. */
  allowedDates: string[];
  defaultYear: number;
}

export interface VerifyResult {
  ok: boolean;
  unmatched: string[];
  checked: number;
}

const ISO = /\b\d{4}-\d{2}-\d{2}\b/g;

function matchesValue(token: number, decimals: number, scale: number, percent: boolean, v: number, unitShare: boolean): boolean {
  const a = Math.abs(v);
  const t = Math.abs(token);
  const eq = (x: number) => Math.abs(roundTo(x, decimals) - t) < 1e-9;
  // "Rs 2.74 lakh" must both round correctly and sit within half a per cent of the fact: "Rs 3 lakh" is not 2,74,000
  if (scale !== 1) return eq(a / scale) && Math.abs(t * scale - a) <= 0.005 * a;
  if (percent) return unitShare ? eq(a * 100) : eq(a);
  if (eq(a)) return true;
  if (unitShare && eq(a * 100)) return true; // "68.8 percentage points", "68.8 per cent"
  return false;
}

export function verifyAnswer(input: VerifyInput): VerifyResult {
  const allowedDates = new Set<string>(input.allowedDates);
  const numeric: { v: number; share: boolean }[] = [];
  const textNumbers: number[] = [];
  for (const f of input.facts) {
    for (const m of JSON.stringify([f.id, f.label, f.value]).matchAll(ISO)) allowedDates.add(m[0]);
    if (typeof f.value === 'number') numeric.push({ v: f.value, share: f.unit === 'share' });
    else if (typeof f.value === 'string' && f.unit !== 'date') {
      for (const d of findDates(f.value, input.defaultYear)) allowedDates.add(d.iso);
      for (const n of findNumbers(f.value)) textNumbers.push(n.value);
    }
  }
  // strip list markers ("1. ", "2) ") at line starts
  let text = input.text.replace(/^\s*\d{1,2}[.)]\s+/gm, '');
  const unmatched: string[] = [];
  let checked = 0;
  const dates = findDates(text, input.defaultYear);
  for (const d of [...dates].reverse()) {
    checked += 1;
    if (!allowedDates.has(d.iso)) unmatched.push(d.text);
    text = text.slice(0, d.start) + ' '.repeat(d.end - d.start) + text.slice(d.end);
  }
  // a bare four-digit year that belongs to an allowed date
  const years = new Set([...allowedDates].map((d) => Number(d.slice(0, 4))));
  for (const n of findNumbers(text)) {
    checked += 1;
    if (n.decimals === 0 && n.scale === 1 && !n.percent && years.has(n.value) && n.text.length === 4) continue;
    const ok =
      numeric.some((x) => matchesValue(n.value, n.decimals, n.scale, n.percent, x.v, x.share)) ||
      input.userNumbers.some((u) => Math.abs(u - n.value) < 1e-9 || Math.abs(u - n.value * n.scale) < 1e-9) ||
      textNumbers.some((u) => Math.abs(u - n.value) < 1e-9);
    if (!ok) unmatched.push(n.text + (n.percent ? '%' : n.scale !== 1 ? ' (scaled)' : ''));
  }
  // numerals glued to letters that findNumbers skips on purpose (C03, wk4) are not claims; but "5x" style is caught above
  return { ok: unmatched.length === 0, unmatched, checked };
}

/** The fallback: a plain list built from the facts, so nothing unverified is ever shown. */
export function templateFromFacts(facts: Fact[], showFact: (f: Fact) => string, lead = 'Here is what the data shows:'): string {
  const rows = facts.filter((f) => f.value !== null).slice(0, 14);
  if (!rows.length) return 'I could not produce an answer that I can back with the data, so I have not guessed.';
  return [lead, ...rows.map((f) => `- ${f.label}: ${showFact(f)}`)].join('\n');
}
