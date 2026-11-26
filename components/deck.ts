// "Deck numbers": the figures the slides use, recomputed from the Original as of the last day of data, beside the
// value stored in deck/deck_numbers.json. The file is read when the page is opened; nothing is cached.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getCampaignMetrics, getFunnel, getLeakLedger, getReleaseTest, getStopRule, getTargetsAndPace, planTargets } from '@/lib/metrics';
import type { Scope } from '@/lib/metrics';
import { DEFAULT_VIEW } from '@/lib/scope';

export interface DeckEntry {
  key: string;
  value: unknown;
  unit?: string;
  label?: string;
  derivation?: string;
  display?: string;
}

export interface DeckRow {
  group: string;
  key: string;
  what: string;
  unit: string;
  deck: unknown;
  live: unknown;
  /** null when the key is not in the deck file. */
  match: boolean | null;
  /** The date the live value was computed as of. */
  asOf: string;
}

export interface DeckComparison {
  rows: DeckRow[];
  /** One row per weekly stop-rule reading in the deck file. */
  readingRows: DeckRow[];
  matched: number;
  mismatched: number;
  missing: number;
  fileNote: string | null;
  fileError: string | null;
  baselineDay: string;
  raiseDay: string | null;
}

function same(a: unknown, b: unknown): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
  return String(a) === String(b);
}

export async function loadDeckComparison(): Promise<DeckComparison> {
  const baselineDay = DEFAULT_VIEW.asOf;
  const empty: DeckComparison = { rows: [], readingRows: [], matched: 0, mismatched: 0, missing: 0, fileNote: null, fileError: null, baselineDay, raiseDay: null };
  let numbers: Record<string, DeckEntry>;
  let fileNote: string | null = null;
  try {
    const raw = await readFile(path.join(process.cwd(), 'deck', 'deck_numbers.json'), 'utf8');
    const parsed = JSON.parse(raw) as { meta?: { checks?: string; script?: string }; numbers?: Record<string, DeckEntry> };
    numbers = parsed.numbers ?? {};
    fileNote = [parsed.meta?.script ? `written by ${parsed.meta.script}` : null, parsed.meta?.checks ?? null].filter(Boolean).join('; ') || null;
  } catch (err) {
    return { ...empty, fileError: `deck/deck_numbers.json could not be read (${err instanceof Error ? err.message : 'unknown error'}).` };
  }

  const end: Scope = { workspace: 'original', asOf: baselineDay };
  const [funnelR, campaigns, stopEnd, release, leak, targets, basePlan] = await Promise.all([getFunnel(end), getCampaignMetrics(end), getStopRule(end), getReleaseTest(end), getLeakLedger(end), getTargetsAndPace(end), planTargets(end)]);
  const f = funnelR.funnel;
  const tranche = await planTargets(end, { budgetInr: basePlan.baseBudgetInr * 2 });
  // the day the budget was raised = the day the latest goals took effect
  const lastVersion = targets.versions.length ? targets.versions[targets.versions.length - 1] : null;
  const firstVersion = targets.versions.length ? targets.versions[0] : null;
  const raiseDay = targets.versions.length > 1 && lastVersion ? lastVersion.effectiveDay : null;
  const stopRaise = raiseDay ? await getStopRule({ workspace: 'original', asOf: raiseDay }) : null;

  const rows: DeckRow[] = [];
  const readingRows: DeckRow[] = [];
  const add = (group: string, key: string, live: unknown, what?: string, asOf = baselineDay, into = rows) => {
    const d = numbers[key];
    into.push({ group, key, what: what ?? d?.derivation ?? key, unit: d?.unit ?? '', deck: d ? d.value : undefined, live, match: d ? same(d.value, live) : null, asOf });
  };

  // ---- baseline funnel
  const g1 = 'Baseline funnel';
  add(g1, 'f25.reach', f.reportedReach);
  add(g1, 'f25.impressions', f.impressions);
  add(g1, 'f25.clicks', f.clicks);
  add(g1, 'f25.sessions', f.sessions);
  add(g1, 'f25.starts', f.regStarts);
  add(g1, 'f25.identified_all', f.identifiedPeople);
  add(g1, 'f25.regs', f.registrations);
  add(g1, 'f25.confirmed', f.confirmed);
  add(g1, 'f25.att_reg', f.attendeesRegistered);
  add(g1, 'f25.walkins', f.attendeesWalkin);
  add(g1, 'f25.att', f.verifiedAttendees);
  add(g1, 'f25.show_per_reg', f.showRate);
  add(g1, 'f25.spend', f.spend);

  // ---- both cost-per-attendee figures
  const g2 = 'Cost per attendee';
  add(g2, 'cost.per_verified', f.costPerVerifiedAttendee);
  add(g2, 'cost.per_campaign', f.costPerAttributedAttendee);

  // ---- goals
  const g3 = 'Goals and budget';
  add(g3, 'tg.budget_before', firstVersion?.budget ?? null);
  add(g3, 'tg.budget_after', lastVersion?.budget ?? null);
  add(g3, 'tg.raise_date', raiseDay);
  add(g3, 'tg.reg_goal_before', firstVersion?.goalRegs ?? null);
  add(g3, 'tg.reg_goal_after', lastVersion?.goalRegs ?? null);
  add(g3, 'tg.visitor_goal', lastVersion?.goalVisitors ?? null);
  add(g3, 'tg.show_before', firstVersion?.planShowRate ?? null);
  add(g3, 'tg.show_after', lastVersion?.planShowRate ?? null);

  // ---- channels: the deck names each channel under a short code (ch.<code>.name)
  const codes = Object.keys(numbers)
    .map((k) => /^ch\.([a-z]+)\.name$/.exec(k)?.[1])
    .filter((c): c is string => Boolean(c));
  const byName = new Map(campaigns.campaigns.map((c) => [c.campaignName.toLowerCase(), c]));
  const statusEnd = new Map(stopEnd.status.map((s) => [s.campaignId, s]));
  const codeToId = new Map<string, string>();
  for (const code of codes) {
    const name = String(numbers[`ch.${code}.name`].value);
    const c = byName.get(name.toLowerCase());
    if (!c) {
      add('Channels', `ch.${code}.name`, null, `${name}: no channel with this name in the data`);
      continue;
    }
    codeToId.set(code, c.campaignId);
    const g = `Channel: ${c.campaignName}`;
    add(g, `ch.${code}.regs`, c.regs);
    add(g, `ch.${code}.att`, c.attended);
    add(g, `ch.${code}.spend`, c.spend);
    add(g, `ch.${code}.confirmed`, c.confirmed);
    add(g, `ch.${code}.show`, c.showRate);
    add(g, `ch.${code}.cpa`, c.costPerAttendee);
  }

  // ---- stop rule
  const g4 = 'Stop rule';
  add(g4, 'rule.scale_line', stopEnd.lines.scaleLine);
  add(g4, 'rule.stop_line', stopEnd.lines.stopLine);
  add(g4, 'rule.min_regs', stopEnd.lines.minWindowRegs);
  add(g4, 'rule.window_days', stopEnd.lines.windowDays);
  for (const code of codes) {
    const id = codeToId.get(code);
    const s = id ? statusEnd.get(id) : undefined;
    if (!s) continue;
    add(g4, `stop.${code}.fired`, s.firstFiredOn, `${s.campaignName}: the Sunday the stop rule fired (none if it never fired)`);
    if (numbers[`stop.${code}.unspent`]) add(g4, `stop.${code}.unspent`, s.unspentAfterFire, `${s.campaignName}: net spend dated after the stop, through the latest data (hindsight)`);
  }
  add(g4, 'stop.frozen_net', stopEnd.totalUnspentAfterFire);
  add(g4, 'stop.n_fired', stopEnd.status.filter((s) => s.firstFiredOn).length);

  // ---- every weekly reading the deck file lists
  for (const key of Object.keys(numbers)) {
    const m = /^stop\.([a-z]+)\.(\d{4}-\d{2}-\d{2})$/.exec(key);
    if (!m) continue;
    const id = codeToId.get(m[1]);
    const r = id ? stopEnd.readings.find((x) => x.campaignId === id && x.sunday === m[2]) : undefined;
    const name = r?.campaignName ?? m[1];
    const validInDeck = numbers[`${key}.valid`]?.value === 1;
    // a reading on too few registrations does not count; the metric layer returns no value for it, so only counted readings are compared
    if (validInDeck) add('Weekly readings', key, r?.reading ?? null, `${name}, ${m[2]}: cost per expected attendee`, baselineDay, readingRows);
    add('Weekly readings', `${key}.regs`, r?.regs ?? null, `${name}, ${m[2]}: registrations in the last 4 weeks`, baselineDay, readingRows);
    add('Weekly readings', `${key}.valid`, r ? (r.isValid ? 1 : 0) : null, `${name}, ${m[2]}: 1 if the reading counts`, baselineDay, readingRows);
  }

  // ---- the day the budget was raised
  if (raiseDay && stopRaise) {
    const g5 = 'On the day the budget was raised';
    const ps = codeToId.get('ps');
    const cr = codeToId.get('cr');
    const psStatus = stopRaise.status.find((s) => s.campaignId === ps);
    add(g5, 'm15.ps_last', psStatus?.lastReading ?? null, undefined, raiseDay);
    add(g5, 'm15.ps_last_date', psStatus?.lastReadingDate ?? null, undefined, raiseDay);
    add(g5, 'm15.ps_today', psStatus?.todayValue ?? null, undefined, raiseDay);
    add(g5, 'm15.cr_over_count', stopRaise.readings.filter((r) => r.campaignId === cr && r.isValid && r.overStopLine).length, undefined, raiseDay);
    const next = stopEnd.readings.filter((r) => r.campaignId === ps && r.sunday > raiseDay).sort((a, b) => (a.sunday < b.sunday ? -1 : 1))[0];
    add(g5, 'm15.ps_next', next?.reading ?? null);
    const crStatus = stopRaise.status.find((s) => s.campaignId === cr);
    add(g5, 'stop.cr.fired', crStatus?.firedOn ?? null, `${crStatus?.campaignName ?? 'Channel'}: already stopped on that day; the Sunday the rule fired`, raiseDay);
  }

  // ---- release test
  const g6 = 'Release test';
  const [c4, c6] = release.checkpoints;
  if (c4) {
    add(g6, 'rel_test.checkpoint_a', c4.checkpointWeek);
    add(g6, 'rel_test.wk3.cpr25', c4.prevReading);
    add(g6, 'rel_test.wk3.line', c4.prevLine);
    add(g6, 'rel_test.wk4.cpr25', c4.reading);
    add(g6, 'rel_test.wk4.line', c4.line);
    add(g6, 'rel_test.pace4', c4.paceNeededShare);
    add(g6, 'rel_test.pace4.cum25', c4.cumRegs);
    add(g6, 'rel_test.pace4.share25', c4.paceShare);
  }
  if (c6) {
    add(g6, 'rel_test.checkpoint_b', c6.checkpointWeek);
    add(g6, 'rel_test.wk5.cpr25', c6.prevReading);
    add(g6, 'rel_test.wk5.line', c6.prevLine);
    add(g6, 'rel_test.wk6.cpr25', c6.reading);
    add(g6, 'rel_test.wk6.line', c6.line);
    add(g6, 'rel_test.pace6', c6.paceNeededShare);
    add(g6, 'rel_test.pace6.cum25', c6.cumRegs);
    add(g6, 'rel_test.pace6.share25', c6.paceShare);
  }
  add(g6, 'rel_test.half', tranche.release[0]?.amountInr ?? null);

  // ---- leak ledger
  const g7 = 'Where registrants were lost';
  const lt = leak.total;
  add(g7, 'leak.total', lt.notAttended);
  add(g7, 'leak.confirmed_noshow', lt.confirmedNoShow);
  add(g7, 'leak.never_arrived', lt.confirmedNeverAtGate);
  add(g7, 'leak.at_gate', lt.confirmedAtGate);
  add(g7, 'gate.lost_denied', lt.gateDenied);
  add(g7, 'gate.lost_pending', lt.gatePendingUnverified);
  add(g7, 'leak.cancelled', lt.cancelled);
  add(g7, 'leak.waitlisted', lt.waitlisted);
  add(g7, 'leak.interested', lt.interested);

  // ---- plan ladder (targets and assumptions)
  const g8 = 'Target ladder';
  add(g8, 'plan.budget', tranche.baseBudgetInr);
  add(g8, 'base.att', tranche.rungs.find((r) => r.key === 'base')?.attendees ?? null);
  add(g8, 'stretch.att', tranche.rungs.find((r) => r.key === 'stretch')?.attendees ?? null);
  add(g8, 't2.cost', tranche.secondTrancheRange.find((r) => r.key === 'central')?.costPerAddedAttendee ?? null);
  add(g8, 't2.line', tranche.rungs.find((r) => r.key === 'second_tranche')?.attendees ?? null);

  const all = [...rows, ...readingRows];
  return {
    rows,
    readingRows,
    matched: all.filter((r) => r.match === true).length,
    mismatched: all.filter((r) => r.match === false).length,
    missing: all.filter((r) => r.match === null).length,
    fileNote,
    fileError: null,
    baselineDay,
    raiseDay,
  };
}
