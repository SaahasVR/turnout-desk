// Number, money and date formatting, and the parsing counterparts used by the question reader and the checker.
import type { Fact } from './types.ts';

/** Indian digit grouping: 274000 -> 2,74,000. */
export function groupIndian(n: number): string {
  const neg = n < 0;
  const s = String(Math.abs(Math.round(n)));
  if (s.length <= 3) return (neg ? '-' : '') + s;
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return (neg ? '-' : '') + rest + ',' + last3;
}

function fixed(n: number, decimals: number): string {
  const neg = n < 0;
  const f = Math.abs(n).toFixed(decimals);
  const [whole, frac] = f.split('.');
  return (neg ? '-' : '') + groupIndian(Number(whole)) + (frac ? '.' + frac : '');
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** '2025-03-02' -> '2 March 2025'. */
export function longDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

export function defaultDecimals(f: Pick<Fact, 'unit' | 'value' | 'decimals'>): number {
  if (f.decimals != null) return f.decimals;
  if (typeof f.value !== 'number') return 0;
  switch (f.unit) {
    case 'share': return 1;
    case 'ratio': return 2;
    case 'count': return Number.isInteger(f.value) || Math.abs(f.value) >= 100 ? 0 : 1;
    default: return 0;
  }
}

/** The one way a fact value is turned into words. */
export function show(f: Pick<Fact, 'unit' | 'value' | 'decimals'>): string {
  const v = f.value;
  if (v === null || v === undefined) return 'no value';
  if (typeof v === 'string') return f.unit === 'date' ? longDate(v) : v;
  const d = defaultDecimals(f);
  switch (f.unit) {
    case 'inr':
    case 'inr_per_unit': return 'Rs ' + fixed(v, d);
    case 'share': return (v * 100).toFixed(d) + '%';
    case 'ratio': return v.toFixed(d) + ' times';
    default: return fixed(v, d);
  }
}

export function addDays(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const MONTH_INDEX: Record<string, number> = {};
MONTHS.forEach((m, i) => {
  MONTH_INDEX[m.toLowerCase()] = i + 1;
  MONTH_INDEX[m.slice(0, 3).toLowerCase()] = i + 1;
});
MONTH_INDEX.sept = 9;
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const s = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const t = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s ? s : null;
}

export interface DateHit { iso: string; start: number; end: number; text: string }

/** Finds dates written as 2025-03-02, 2 March 2025, 2nd Mar, March 2, 02/03/2025 (day first). Year defaults to defaultYear. */
export function findDates(text: string, defaultYear: number): DateHit[] {
  const hits: DateHit[] = [];
  const taken = (s: number, e: number) => hits.some((h) => s < h.end && e > h.start);
  const push = (value: string | null, m: RegExpExecArray) => {
    if (value && !taken(m.index, m.index + m[0].length)) hits.push({ iso: value, start: m.index, end: m.index + m[0].length, text: m[0] });
  };
  let m: RegExpExecArray | null;
  const reIso = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
  while ((m = reIso.exec(text))) push(iso(Number(m[1]), Number(m[2]), Number(m[3])), m);
  const reSlash = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g;
  while ((m = reSlash.exec(text))) push(iso(Number(m[3]), Number(m[2]), Number(m[1])), m);
  const reDmy = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?\\s+${MONTH_RE}\\b\\.?(?:,?\\s+(\\d{4})\\b)?`, 'gi');
  while ((m = reDmy.exec(text))) push(iso(m[3] ? Number(m[3]) : defaultYear, MONTH_INDEX[m[2].toLowerCase()], Number(m[1])), m);
  const reMdy = new RegExp(`\\b${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*(?:%|percent))(?:,?\\s+(\\d{4})\\b)?`, 'gi');
  while ((m = reMdy.exec(text))) push(iso(m[3] ? Number(m[3]) : defaultYear, MONTH_INDEX[m[1].toLowerCase()], Number(m[2])), m);
  return hits.sort((a, b) => a.start - b.start);
}

/** A month named on its own ("in March", "March 2025") -> first and last day. */
export function findMonths(text: string, defaultYear: number): { from: string; to: string; start: number; end: number }[] {
  const out: { from: string; to: string; start: number; end: number }[] = [];
  const re = new RegExp(`\\b${MONTH_RE}\\b\\.?(?:\\s+(\\d{4})\\b)?`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[1].toLowerCase() === 'may' && !/\b(in|during|for|of)\s+$/i.test(text.slice(0, m.index))) continue;
    const y = m[2] ? Number(m[2]) : defaultYear;
    const mo = MONTH_INDEX[m[1].toLowerCase()];
    const from = iso(y, mo, 1)!;
    const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    out.push({ from, to: iso(y, mo, last)!, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

export interface NumberHit { value: number; decimals: number; start: number; end: number; text: string; scale: number; percent: boolean }

/**
 * Numerals in a text, with thousands separators (Western or Indian) removed. Digits glued to letters (C03, wk4) are not
 * numerals. A following "lakh", "crore" or "k" sets scale; a following % or "percent" sets percent.
 */
export function findNumbers(text: string): NumberHit[] {
  const out: NumberHit[] = [];
  const re = /(?<![A-Za-z0-9_.])(\d{1,3}(?:,\d{2,3})+|\d+)(\.\d+)?(?![A-Za-z_]*\d)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 12).toLowerCase();
    if (/^[a-z]/.test(after) && !/^(k\b|lakh|lac\b|crore|cr\b|x\b|st\b|nd\b|rd\b|th\b)/.test(after)) continue; // glued to a word
    const raw = m[1].replace(/,/g, '') + (m[2] ?? '');
    const decimals = m[2] ? m[2].length - 1 : 0;
    let scale = 1;
    if (/^\s?(lakh|lac\b)/.test(after)) scale = 100000;
    else if (/^\s?(crore|cr\b)/.test(after)) scale = 10000000;
    else if (/^k\b/.test(after)) scale = 1000;
    out.push({ value: Number(raw), decimals, start: m.index, end: m.index + m[0].length, text: m[0], scale, percent: /^\s?(%|percent|per cent)/.test(after) });
  }
  return out;
}

export function roundTo(v: number, decimals: number): number {
  const p = 10 ** decimals;
  return Math.round((v + Number.EPSILON * Math.sign(v)) * p) / p;
}
