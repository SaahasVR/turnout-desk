// The current view: which copy of the data, and the date the data is viewed as of. It travels in the URL
// (?ws=original|live&asof=YYYY-MM-DD) on every internal link, so deep links work and nothing is global.
// This file has no database import on purpose: client components and the Usher panel can use it too.

export type Workspace = 'original' | 'live';

export interface Scope {
  workspace: Workspace;
  /** YYYY-MM-DD; the end of that day in Asia/Kolkata. */
  asOf: string;
}

/** Scope plus the answer mode of the analyst (AI wording on or off). */
export interface View extends Scope {
  ai: 'on' | 'off';
  /** Set when a value in the URL was not usable and a default was used instead. */
  notice?: string;
}

/** The date control offers every day from the season start to the last day of data. */
export const FIRST_DAY = '2025-01-20';
export const LAST_DAY = '2025-04-20';

export const DEFAULT_VIEW: View = { workspace: 'original', asOf: LAST_DAY, ai: 'on' };

export const QUICK_DATES: readonly { day: string; label: string }[] = [
  { day: '2025-03-15', label: '15 March' },
  { day: '2025-03-30', label: '30 March' },
  { day: '2025-04-20', label: '20 April' },
];

/** The question the "Replay 15 March 2025" button hands to the analyst. */
export const REPLAY_DAY = '2025-03-15';
export const REPLAY_QUESTION = 'The budget just went up Rs 60,000; where should it go?';

/** Query parameters that describe the view or are one-off; everything else is page state (filters, selected channel). */
export const VIEW_PARAMS = ['ws', 'asof', 'ai', 'q'] as const;

export type RawParams = Record<string, string | string[] | undefined> | URLSearchParams | null | undefined;

export function param(params: RawParams, key: string): string | undefined {
  if (!params) return undefined;
  if (typeof (params as URLSearchParams).get === 'function') return (params as URLSearchParams).get(key) ?? undefined;
  const v = (params as Record<string, string | string[] | undefined>)[key];
  return Array.isArray(v) ? v[0] : v;
}

export function isDay(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Reads the view from URL parameters. Never throws: anything unusable falls back to the default, with a notice. */
export function parseView(params: RawParams): View {
  const ws: string | undefined = param(params, 'ws');
  const asof = param(params, 'asof');
  const ai = param(params, 'ai');
  const notices: string[] = [];
  let workspace: Workspace = DEFAULT_VIEW.workspace;
  if (ws === 'live' || ws === 'original') workspace = ws;
  else if (ws != null && ws !== '') notices.push(`"${String(ws).slice(0, 30)}" is not a copy of the data, so the Original is shown.`);
  let asOf = DEFAULT_VIEW.asOf;
  if (asof != null && asof !== '') {
    if (!isDay(asof)) notices.push(`"${asof.slice(0, 30)}" is not a date, so the latest day is shown.`);
    else if (asof < FIRST_DAY) {
      asOf = FIRST_DAY;
      notices.push('The data starts on 20 January 2025, so that day is shown.');
    } else if (asof > LAST_DAY) {
      asOf = LAST_DAY;
      notices.push('The data ends on 20 April 2025, so that day is shown.');
    } else asOf = asof;
  }
  const view: View = { workspace, asOf, ai: ai === 'off' ? 'off' : 'on' };
  if (notices.length) view.notice = notices.join(' ');
  return view;
}

/** Page-state parameters (not the view) as a plain record, for carrying across a change of date or copy. */
export function otherParams(params: RawParams): Record<string, string> {
  const out: Record<string, string> = {};
  if (!params) return out;
  const entries: [string, string | string[] | undefined][] =
    typeof (params as URLSearchParams).entries === 'function' && typeof (params as URLSearchParams).get === 'function'
      ? [...(params as URLSearchParams).entries()]
      : Object.entries(params as Record<string, string | string[] | undefined>);
  for (const [k, v] of entries) {
    if ((VIEW_PARAMS as readonly string[]).includes(k)) continue;
    const s = Array.isArray(v) ? v[0] : v;
    if (typeof s === 'string' && s !== '') out[k] = s;
  }
  return out;
}

/** An internal link that keeps the view. `extra` adds page state; a null or empty value is left out. */
export function href(path: string, view: Scope & { ai?: 'on' | 'off' }, extra?: Record<string, string | number | null | undefined>): string {
  const [base, hash] = path.split('#');
  const q = new URLSearchParams();
  q.set('ws', view.workspace);
  q.set('asof', view.asOf);
  if (view.ai === 'off') q.set('ai', 'off');
  if (extra) for (const [k, v] of Object.entries(extra)) if (v != null && v !== '') q.set(k, String(v));
  return `${base}?${q.toString()}${hash ? '#' + hash : ''}`;
}

export function workspaceLabel(workspace: Workspace): string {
  return workspace === 'live' ? 'Working copy' : 'Original data';
}

export function toScope(view: Scope): Scope {
  return { workspace: view.workspace, asOf: view.asOf };
}
