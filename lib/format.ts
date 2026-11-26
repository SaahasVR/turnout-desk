// Display formatting only. The metric layer returns unrounded numbers; rounding happens here, at the last moment.
// Written by hand (no Intl) so the server and the browser always print the same text.

export const NA = 'n/a';

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Indian digit grouping: 274000 -> 2,74,000. */
export function groupIndian(whole: string): string {
  if (whole.length <= 3) return whole;
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

/** A count or amount with Indian grouping. */
export function num(v: number | null | undefined, digits = 0): string {
  if (!isNum(v)) return NA;
  const fixed = Math.abs(v).toFixed(digits);
  const [whole, frac] = fixed.split('.');
  const zero = Number(fixed) === 0;
  return `${v < 0 && !zero ? '-' : ''}${groupIndian(whole)}${frac ? '.' + frac : ''}`;
}

/** Rupees: Rs 2,74,000. */
export function inr(v: number | null | undefined, digits = 0): string {
  if (!isNum(v)) return NA;
  const s = num(Math.abs(v), digits);
  const zero = Number(Math.abs(v).toFixed(digits)) === 0;
  return `${v < 0 && !zero ? '-' : ''}Rs ${s}`;
}

/** A fraction as a percentage to one decimal: 0.6875 -> 68.8%. */
export function pct(v: number | null | undefined, digits = 1): string {
  if (!isNum(v)) return NA;
  return `${(v * 100).toFixed(digits)}%`;
}

/** A signed whole-number change: +12, -3, 0. */
export function signed(v: number | null | undefined, digits = 0): string {
  if (!isNum(v)) return NA;
  const s = num(Math.abs(v), digits);
  if (Number(Math.abs(v).toFixed(digits)) === 0) return s;
  return `${v > 0 ? '+' : '-'}${s}`;
}

export function signedInr(v: number | null | undefined): string {
  if (!isNum(v)) return NA;
  if (Math.round(v) === 0) return 'Rs 0';
  return `${v > 0 ? '+' : '-'}Rs ${num(Math.abs(v))}`;
}

/** Division for display, null when it cannot be done. */
export function ratio(a: number | null | undefined, b: number | null | undefined): number | null {
  if (!isNum(a) || !isNum(b) || b === 0) return null;
  return a / b;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** '2025-03-15' -> '15 Mar 2025'. */
export function day(iso: string | null | undefined): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return NA;
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1].slice(0, 3)} ${y}`;
}

/** '2025-03-02' -> '2 March 2025'. */
export function dayLong(iso: string | null | undefined): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return NA;
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** '2025-03-02' -> '2 Mar'. */
export function dayShort(iso: string | null | undefined): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return NA;
  const [, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1].slice(0, 3)}`;
}

/** An ISO timestamp as Indian time: '26 Nov 2026, 18:53 IST'. */
export function dateTime(iso: string | null | undefined): string {
  if (!iso) return NA;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return NA;
  const ist = new Date(t + 330 * 60_000).toISOString();
  return `${day(ist.slice(0, 10))}, ${ist.slice(11, 16)} IST`;
}

export function text(v: string | null | undefined): string {
  return v == null || v === '' ? NA : v;
}

/** data / target / assumption, as shown on labels. */
export function kindLabel(kind: string | null | undefined): string {
  if (kind === 'data') return 'data';
  if (kind === 'target') return 'target';
  if (kind === 'assumption') return 'assumption';
  if (kind === 'benchmark') return 'benchmark';
  return NA;
}

const UNIT_WORDS: Record<string, string> = {
  INR: 'Rs',
  'INR per expected attendee': 'Rs per expected attendee',
  'INR per registration': 'Rs per registration',
  'INR per added attendee': 'Rs per added attendee',
};
export function unitLabel(unit: string | null | undefined): string {
  if (!unit) return '';
  return UNIT_WORDS[unit] ?? unit;
}

/** A stored value as text, whatever it is (used in the edit log). */
export function plainValue(v: unknown): string {
  if (v == null || v === '') return NA;
  if (typeof v === 'number') return Number.isInteger(v) ? num(v) : String(Math.round(v * 10000) / 10000);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
}
