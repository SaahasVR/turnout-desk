// Turnout Desk metric functions. This is the ONLY file that holds SQL for metrics; the dashboard, Usher and the deck
// export all call these functions, and every number they return is computed by the sem.* views (db/views.sql) at
// request time for the given scope (which copy of the data, as of the end of which day).
//
// Conventions for every return value:
//   * plain JSON (numbers, strings, booleans, null); dates are 'YYYY-MM-DD'
//   * rates and shares are fractions (0.6875 = 68.75%); money is whole or fractional rupees; nothing is rounded here
//   * a rate with a zero denominator is null, never 0
//   * `meta` says what the numbers were computed on: workspace, asOf, dataVersion, rowCounts, filters in plain words
import { ValidationError, isValidDate, normalizeScope, withScope } from './db.ts';
import type { Scope, ScopedClient, Workspace } from './db.ts';

export type { Scope, Workspace } from './db.ts';
export { ValidationError, DEFAULT_SCOPE, DATA_START, DATA_END, normalizeScope } from './db.ts';

// ------------------------------------------------------------------------------------------------ shared types

export interface Meta {
  workspace: Workspace;
  asOf: string;
  /** app.meta.data_version at the time of the read; goes up by 1 on every saved change. */
  dataVersion: number;
  /** Clean (de-duplicated, external-only, as-of) rows the answer was computed from, plus rows returned. */
  rowCounts: Record<string, number>;
  /** The filters and rules applied, in plain words, for the evidence card. */
  filters: string[];
}

export type Kind = 'data' | 'target' | 'assumption';
export type AssumptionKind = Kind | 'benchmark';

type Row = Record<string, unknown>;

function camelKey(k: string): string {
  return k.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}
function camel<T>(row: Row): T {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) out[camelKey(k)] = v;
  return out as T;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2025-03-15' -> '15 Mar 2025' */
export function formatDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

const RULES = {
  external: 'External people only (internal, staff and test accounts are left out)',
  dedup: 'Rows repeated by an import retry are counted once (same stable id)',
  attendance: 'Attendance = check-ins that are admitted and verified, counted as distinct people',
  status: 'Registration status = the latest status version on or before the as-of date',
  spend: 'Spend = net posted debits less credits, counted on the activity date',
  regDay: 'Registrations are counted on the Asia/Kolkata day they were made, whatever their later status, under the campaign on the registration row',
};

type CountKey = 'people' | 'registrations' | 'registration_statuses' | 'checkins' | 'daily_rows' | 'interactions' | 'target_versions' | 'campaigns';

async function rowCounts(db: ScopedClient, keys: CountKey[], extra: Record<string, number> = {}): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  if (keys.length) {
    const r = await db.query(`select ${keys.join(', ')} from sem.row_counts`);
    for (const k of keys) out[camelKey(k)] = Number(r.rows[0][k]);
  }
  return { ...out, ...extra };
}

function makeMeta(db: ScopedClient, counts: Record<string, number>, filters: string[]): Meta {
  const s = db.scope;
  return {
    workspace: s.workspace,
    asOf: s.asOf,
    dataVersion: db.dataVersion,
    rowCounts: counts,
    filters: [
      s.workspace === 'original' ? 'Data copy: Original (locked)' : 'Data copy: Working copy (editable)',
      `As of the end of ${formatDay(s.asOf)} (Asia/Kolkata); nothing later is counted`,
      ...filters,
    ],
  };
}

// ------------------------------------------------------------------------------------------------ campaigns

export interface CampaignRef {
  campaignId: string;
  campaignName: string;
}

export interface Campaign extends CampaignRef {
  channel: string;
  targetAudience: string | null;
  objective: string | null;
  /** Owner on the Campaigns sheet. */
  sourceOwner: string | null;
  ownerId: string | null;
  plannedStartDay: string | null;
  plannedEndDay: string | null;
  /** Editable planning fields (Working copy); the Original shows the defaults. */
  status: 'planned' | 'active' | 'paused' | 'stopped' | 'done';
  owner: string | null;
  plannedBudgetInr: number | null;
  decisionTag: 'none' | 'scale' | 'change' | 'stop';
  notes: string | null;
}

export interface CampaignsResult {
  campaigns: Campaign[];
  meta: Meta;
}

async function campaignList(db: ScopedClient): Promise<CampaignRef[]> {
  const r = await db.query('select campaign_id, campaign_name from sem.campaigns order by campaign_id');
  return r.rows.map((x) => camel<CampaignRef>(x));
}

/** Accepts a campaign id ('C03') or its exact name in any letter case ('creator partners'); returns the id. */
function resolveCampaign(list: CampaignRef[], value: unknown, field = 'campaignId'): string {
  if (typeof value !== 'string' || !value.trim()) throw new ValidationError('A campaign is needed (id such as "C03" or its name).', field);
  const v = value.trim().toLowerCase();
  const hit = list.find((c) => c.campaignId.toLowerCase() === v || c.campaignName.toLowerCase() === v);
  if (!hit) throw new ValidationError(`Unknown campaign "${value}". Known campaigns: ${list.map((c) => `${c.campaignId} ${c.campaignName}`).join(', ')}.`, field);
  return hit.campaignId;
}

/** The campaigns with their planning fields (status, owner, planned budget, decision tag, notes). */
export async function listCampaigns(scope: Scope): Promise<CampaignsResult> {
  return withScope(scope, async (db) => {
    const r = await db.query('select * from sem.campaigns order by campaign_id');
    return {
      campaigns: r.rows.map((x) => camel<Campaign>(x)),
      meta: makeMeta(db, { campaigns: r.rows.length }, ['Planning fields (status, owner, planned budget, decision tag) are edits to the Working copy; the Original shows the defaults']),
    };
  });
}

// ------------------------------------------------------------------------------------------------ funnel

export interface Funnel {
  asOf: string;
  /** External people identified (first seen on or before the as-of date). */
  identifiedPeople: number;
  /** External people with a registration. */
  registrations: number;
  confirmed: number;
  cancelled: number;
  waitlisted: number;
  interested: number;
  /** Distinct external people with an admitted and verified check-in. */
  verifiedAttendees: number;
  /** Of those, people who had registered ... */
  attendeesRegistered: number;
  /** ... of whom the status was confirmed ... */
  attendeesConfirmed: number;
  /** ... and people with no registration (walk-ins). */
  attendeesWalkin: number;
  /** Sum over attendees of distinct event days attended. */
  personDays: number;
  impressions: number;
  clicks: number;
  /** Daily reach summed over days and channels; not unique people. */
  reportedReach: number;
  sessions: number;
  regStarts: number;
  /** Rupees, net of credits. */
  spend: number;
  targetVersion: string | null;
  targetEffectiveDay: string | null;
  goalPeople: number | null;
  goalRegs: number | null;
  goalVisitors: number | null;
  budget: number | null;
  /** Visitor goal / registration goal of the targets version in force. */
  planShowRate: number | null;
  ctr: number | null;
  sessionToStart: number | null;
  /** Registrations / anonymous registration starts (different grains; indicative). */
  startToRegistration: number | null;
  confirmRate: number | null;
  /** Registered attendees / registrations. */
  showRate: number | null;
  showRateConfirmed: number | null;
  costPerRegistration: number | null;
  /** Spend / all verified attendees (walk-ins included). */
  costPerVerifiedAttendee: number | null;
  /** Spend / attendees who had registered (campaign-attributed). */
  costPerAttributedAttendee: number | null;
  budgetRemaining: number | null;
  budgetUsedShare: number | null;
  peopleAttainment: number | null;
  registrationAttainment: number | null;
  visitorAttainment: number | null;
  /** Registrations to date x plan show rate in force. */
  projectedAttendees: number | null;
  projectedAttainment: number | null;
}

export interface FunnelResult {
  funnel: Funnel;
  meta: Meta;
}

export async function getFunnel(scope: Scope): Promise<FunnelResult> {
  return withScope(scope, async (db) => {
    const r = await db.query('select * from sem.funnel');
    const counts = await rowCounts(db, ['people', 'registrations', 'registration_statuses', 'checkins', 'daily_rows', 'target_versions']);
    return {
      funnel: camel<Funnel>(r.rows[0]),
      meta: makeMeta(db, counts, [RULES.external, RULES.dedup, RULES.attendance, RULES.status, RULES.spend, 'Goals and budget = the targets version in force on the as-of date']),
    };
  });
}

// ------------------------------------------------------------------------------------------------ targets and pace

export interface TargetVersion {
  targetVersion: string;
  effectiveDay: string;
  goalPeople: number;
  goalRegs: number;
  goalVisitors: number;
  budget: number;
  planShowRate: number | null;
}

export interface TargetsAndPaceResult {
  /** The targets version in force on the as-of date (null before the first one takes effect). */
  inForce: TargetVersion | null;
  actuals: { identifiedPeople: number; registrations: number; confirmed: number; verifiedAttendees: number; spend: number };
  /** Actual / goal in force (fractions). */
  attainment: { people: number | null; registrations: number | null; visitors: number | null };
  budget: { budgetInr: number | null; spendInr: number; usedShare: number | null; remainingInr: number | null };
  /** Projected attendees = registrations to date x plan show rate in force. Label: target-based, not a forecast of behaviour. */
  projection: {
    registrations: number;
    planShowRate: number | null;
    projectedAttendees: number | null;
    goalVisitors: number | null;
    projectedAttainment: number | null;
    kind: Kind;
    formula: string;
  };
  /** Every targets version that had taken effect by the as-of date, oldest first. */
  versions: TargetVersion[];
  event: { name: string | null; startDay: string | null; endDay: string | null; daysToEvent: number | null };
  meta: Meta;
}

export async function getTargetsAndPace(scope: Scope): Promise<TargetsAndPaceResult> {
  return withScope(scope, async (db) => {
    const f = camel<Funnel>((await db.query('select * from sem.funnel')).rows[0]);
    const versions = (await db.query('select target_version, effective_day, goal_people, goal_regs, goal_visitors, budget, plan_show_rate from sem.targets order by effective_at, target_version')).rows.map((x) => camel<TargetVersion>(x));
    const ev = (await db.query('select event_name, event_start_day, event_end_day, (event_start_day - sem.as_of()) as days_to_event from sem.event')).rows[0];
    const counts = await rowCounts(db, ['people', 'registrations', 'checkins', 'daily_rows', 'target_versions']);
    return {
      inForce: versions.length ? versions[versions.length - 1] : null,
      actuals: { identifiedPeople: f.identifiedPeople, registrations: f.registrations, confirmed: f.confirmed, verifiedAttendees: f.verifiedAttendees, spend: f.spend },
      attainment: { people: f.peopleAttainment, registrations: f.registrationAttainment, visitors: f.visitorAttainment },
      budget: { budgetInr: f.budget, spendInr: f.spend, usedShare: f.budgetUsedShare, remainingInr: f.budgetRemaining },
      projection: {
        registrations: f.registrations,
        planShowRate: f.planShowRate,
        projectedAttendees: f.projectedAttendees,
        goalVisitors: f.goalVisitors,
        projectedAttainment: f.projectedAttainment,
        kind: 'target',
        formula: 'registrations to date x planned show-up rate in force (visitor goal / registration goal)',
      },
      versions,
      event: { name: ev?.event_name ?? null, startDay: ev?.event_start_day ?? null, endDay: ev?.event_end_day ?? null, daysToEvent: ev ? Number(ev.days_to_event) : null },
      meta: makeMeta(db, counts, [RULES.external, RULES.dedup, RULES.attendance, RULES.spend, 'Goals and budget = the latest targets version effective on or before the as-of date', 'Projected attendees uses the planned show-up rate (a target), not observed behaviour']),
    };
  });
}

// ------------------------------------------------------------------------------------------------ campaign table

export interface CampaignMetrics extends CampaignRef {
  channel: string;
  owner: string | null;
  status: Campaign['status'];
  plannedBudgetInr: number | null;
  decisionTag: Campaign['decisionTag'];
  notes: string | null;
  impressions: number;
  clicks: number;
  reportedReach: number;
  sessions: number;
  regStarts: number;
  spend: number;
  /** External people whose first campaign this is. */
  people: number;
  regs: number;
  confirmed: number;
  cancelled: number;
  waitlisted: number;
  interested: number;
  /** Registrations whose person has a verified admission as of the as-of date. */
  attended: number;
  attendedConfirmed: number;
  /** Registrations whose person downloaded the brochure. */
  brochureRegs: number;
  planShowRate: number | null;
  ctr: number | null;
  sessionToStart: number | null;
  startToRegistration: number | null;
  confirmRate: number | null;
  cancelRate: number | null;
  showRate: number | null;
  showRateConfirmed: number | null;
  brochureRate: number | null;
  costPerRegistration: number | null;
  costPerAttendee: number | null;
  /** regs x plan show rate in force (target-based). */
  expectedAttendees: number | null;
  /** spend / (regs x plan show rate in force), season to date. */
  costPerExpectedAttendee: number | null;
}

export interface CampaignMetricsResult {
  campaigns: CampaignMetrics[];
  /** Sums over the campaigns returned (walk-ins and people with no campaign are not in a campaign row). */
  totals: { spend: number; regs: number; confirmed: number; attended: number; people: number; impressions: number; clicks: number; sessions: number; regStarts: number; reportedReach: number };
  meta: Meta;
}

export async function getCampaignMetrics(scope: Scope, campaignId?: string | null): Promise<CampaignMetricsResult> {
  return withScope(scope, async (db) => {
    const id = campaignId == null || campaignId === '' ? null : resolveCampaign(await campaignList(db), campaignId);
    const r = await db.query('select * from sem.campaign_metrics where ($1::text is null or campaign_id = $1) order by campaign_id', [id]);
    const t = await db.query(
      `select coalesce(sum(spend), 0)::bigint spend, coalesce(sum(regs), 0)::bigint regs, coalesce(sum(confirmed), 0)::bigint confirmed,
              coalesce(sum(attended), 0)::bigint attended, coalesce(sum(people), 0)::bigint people, coalesce(sum(impressions), 0)::bigint impressions,
              coalesce(sum(clicks), 0)::bigint clicks, coalesce(sum(sessions), 0)::bigint sessions, coalesce(sum(reg_starts), 0)::bigint reg_starts,
              coalesce(sum(reported_reach), 0)::bigint reported_reach
       from sem.campaign_metrics where ($1::text is null or campaign_id = $1)`,
      [id],
    );
    const counts = await rowCounts(db, ['registrations', 'daily_rows', 'people', 'checkins'], { campaigns: r.rows.length });
    return {
      campaigns: r.rows.map((x) => camel<CampaignMetrics>(x)),
      totals: camel<CampaignMetricsResult['totals']>(t.rows[0]),
      meta: makeMeta(db, counts, [
        ...(id ? [`Campaign: ${r.rows[0]?.campaign_name ?? id}`] : ['All campaigns']),
        RULES.external, RULES.dedup, RULES.attendance, RULES.status, RULES.spend,
        'A registration belongs to the campaign recorded on it; walk-ins have no campaign',
        'Expected attendees = registrations x planned show-up rate in force (a target)',
      ]),
    };
  });
}

// ------------------------------------------------------------------------------------------------ weekly table

export interface WeeklyChannelRow extends CampaignRef {
  /** Monday. */
  weekStart: string;
  /** Sunday. */
  weekEnd: string;
  /** 1 = the week containing the season start. */
  seasonWeek: number;
  /** True when the week ends after the as-of date. */
  isPartial: boolean;
  spend: number;
  impressions: number;
  clicks: number;
  reportedReach: number;
  sessions: number;
  regStarts: number;
  registrations: number;
  /** Of that week's registrations, how many have a verified admission as of the as-of date. */
  attendedToDate: number;
  costPerRegistration: number | null;
}

export interface WeeklyTotalRow {
  weekStart: string;
  weekEnd: string;
  seasonWeek: number;
  isPartial: boolean;
  spend: number;
  impressions: number;
  clicks: number;
  reportedReach: number;
  sessions: number;
  regStarts: number;
  registrations: number;
  attendedToDate: number;
  costPerRegistration: number | null;
}

export interface WeeklyChannelResult {
  rows: WeeklyChannelRow[];
  /** One row per week, summed over the channels returned. */
  totals: WeeklyTotalRow[];
  meta: Meta;
}

function optionalDate(value: unknown, field: string): string | null {
  if (value == null || value === '') return null;
  if (!isValidDate(value)) throw new ValidationError(`"${String(value)}" is not a date. Use YYYY-MM-DD.`, field);
  return value;
}

/** Per channel per Monday-to-Sunday week. from/to keep the weeks that overlap that date range. */
export async function getWeeklyChannel(scope: Scope, campaignId?: string | null, from?: string | null, to?: string | null): Promise<WeeklyChannelResult> {
  const f = optionalDate(from, 'from');
  const t = optionalDate(to, 'to');
  if (f && t && f > t) throw new ValidationError('"from" is after "to".', 'from');
  return withScope(scope, async (db) => {
    const id = campaignId == null || campaignId === '' ? null : resolveCampaign(await campaignList(db), campaignId);
    const where = `($1::text is null or campaign_id = $1) and ($2::date is null or week_end >= $2) and ($3::date is null or week_start <= $3)`;
    const r = await db.query(`select * from sem.weekly_channel where ${where} order by week_start, campaign_id`, [id, f, t]);
    const tot = await db.query(
      `select week_start, week_end, season_week, is_partial, sum(spend)::bigint spend, sum(impressions)::bigint impressions, sum(clicks)::bigint clicks,
              sum(reported_reach)::bigint reported_reach, sum(sessions)::bigint sessions, sum(reg_starts)::bigint reg_starts,
              sum(registrations)::bigint registrations, sum(attended_to_date)::bigint attended_to_date,
              sum(spend)::float8 / nullif(sum(registrations), 0) as cost_per_registration
       from sem.weekly_channel where ${where} group by 1, 2, 3, 4 order by 1`,
      [id, f, t],
    );
    const counts = await rowCounts(db, ['registrations', 'daily_rows'], { rows: r.rows.length });
    return {
      rows: r.rows.map((x) => camel<WeeklyChannelRow>(x)),
      totals: tot.rows.map((x) => camel<WeeklyTotalRow>(x)),
      meta: makeMeta(db, counts, [
        ...(id ? [`Campaign: ${r.rows[0]?.campaign_name ?? id}`] : ['All campaigns']),
        ...(f || t ? [`Weeks overlapping ${f ? formatDay(f) : 'the start'} to ${t ? formatDay(t) : 'the as-of date'}`] : []),
        'Weeks run Monday to Sunday; week 1 is the week containing the season start',
        RULES.spend, RULES.regDay, RULES.external, RULES.dedup,
        'Attended to date = of that week\'s registrations, those with a verified admission as of the as-of date',
      ]),
    };
  });
}

// ------------------------------------------------------------------------------------------------ stop rule

export type Band = 'scale' | 'change' | 'stop';

export interface StopRuleReading extends CampaignRef {
  /** The Sunday the reading closes on. */
  sunday: string;
  seasonWeek: number;
  windowStart: string;
  /** Net spend in the window (rupees). */
  spend: number;
  /** External registrations made in the window. */
  regs: number;
  /** Plan show rate in force on the reading day. */
  planShowRate: number | null;
  expectedAttendees: number | null;
  /** Rupees per expected attendee; null when the window holds too few registrations. Unrounded. */
  reading: number | null;
  isValid: boolean;
  band: Band | null;
  overStopLine: boolean;
  /** True on the second of two Sundays in a row that are both valid and strictly over the stop line. */
  secondOverInARow: boolean;
}

export interface StopRuleStatus extends CampaignRef {
  /** 'stopped' once the rule has fired (stays stopped until someone reopens it); otherwise the band of the latest valid reading. */
  status: 'stopped' | Band | 'no reading';
  latched: boolean;
  /** The Sunday the stop took effect (after the latest reopening, if any). */
  firedOn: string | null;
  /** The first Sunday the rule ever fired, ignoring reopenings. */
  firstFiredOn: string | null;
  reopenedOn: string | null;
  lastReading: number | null;
  lastReadingDate: string | null;
  lastBand: Band | null;
  /** The same formula over the last 4 weeks ending on the as-of date; information only, never drives the status. */
  todayValue: number | null;
  todaySpend: number;
  todayRegs: number;
  todayShowRate: number | null;
  /** Net spend dated strictly after the stop, through the latest data in this copy. Hindsight: includes days after the as-of date. */
  unspentAfterFire: number | null;
  /** The same, counting only days up to the as-of date. */
  spentAfterFireToAsOf: number | null;
  latestDataDay: string | null;
}

export interface StopRuleResult {
  status: StopRuleStatus[];
  /** One row per channel per Sunday from the season start to the as-of date, oldest first. */
  readings: StopRuleReading[];
  lines: { stopLine: number; scaleLine: number; minWindowRegs: number; windowDays: number; kind: Kind; note: string };
  /** Sum of unspentAfterFire over stopped channels (hindsight; see the field note). */
  totalUnspentAfterFire: number;
  formula: string;
  meta: Meta;
}

export async function getStopRule(scope: Scope, campaignId?: string | null): Promise<StopRuleResult> {
  return withScope(scope, async (db) => {
    const id = campaignId == null || campaignId === '' ? null : resolveCampaign(await campaignList(db), campaignId);
    const st = await db.query(
      `select campaign_id, campaign_name, status, latched, fired_on, first_fired_on, reopened_on, last_reading, last_reading_date, last_band,
              today_value, today_spend, today_regs, today_show_rate, unspent_after_fire, spent_after_fire_to_as_of, latest_data_day,
              coalesce(sum(unspent_after_fire) over (), 0)::bigint as total_unspent
       from sem.stop_rule_status where ($1::text is null or campaign_id = $1) order by campaign_id`,
      [id],
    );
    const rd = await db.query(
      `select campaign_id, campaign_name, sunday, season_week, window_start, spend, regs, plan_show_rate, expected_attendees, reading, is_valid,
              band, over_stop_line, second_over_in_a_row
       from sem.stop_rule_readings where ($1::text is null or campaign_id = $1) order by sunday, campaign_id`,
      [id],
    );
    const ln = (await db.query(`select sem.num('stop_line')::float8 stop_line, sem.num('scale_line')::float8 scale_line, sem.num('min_window_regs')::int min_window_regs, sem.num('window_days')::int window_days`)).rows[0];
    const totalUnspent = st.rows.length ? Number(st.rows[0].total_unspent) : 0;
    const counts = await rowCounts(db, ['registrations', 'daily_rows', 'target_versions'], { readings: rd.rows.length, validReadings: rd.rows.filter((x) => x.is_valid).length });
    return {
      status: st.rows.map(({ total_unspent: _t, ...x }) => camel<StopRuleStatus>(x)),
      readings: rd.rows.map((x) => camel<StopRuleReading>(x)),
      lines: { ...camel<{ stopLine: number; scaleLine: number; minWindowRegs: number; windowDays: number }>(ln), kind: 'assumption', note: 'Calibrated on the 2025 season, not validated' },
      totalUnspentAfterFire: totalUnspent,
      formula: 'cost per expected attendee = spend in the last 4 weeks / (registrations in the last 4 weeks x planned show-up rate)',
      meta: makeMeta(db, counts, [
        ...(id ? [`Campaign: ${st.rows[0]?.campaign_name ?? id}`] : ['All campaigns']),
        `Weekly reading at Sunday close over the last ${ln.window_days} days (the Sunday and the ${ln.window_days - 1} days before)`,
        RULES.spend, RULES.regDay, RULES.external, RULES.dedup,
        'Planned show-up rate = visitor goal / registration goal from the targets version in force on the reading day; no gate data is used',
        `A reading counts only with at least ${ln.min_window_regs} registrations in the window`,
        `Stops on two Sundays in a row strictly over Rs ${ln.stop_line}; stays stopped until someone reopens it`,
        '"Unspent after the stop" is spend dated after the stop through the latest data, so it includes days after the as-of date',
      ]),
    };
  });
}

// ------------------------------------------------------------------------------------------------ release test

export interface ReleaseCheckpoint {
  /** Season week of the checkpoint (4 or 6). */
  checkpointWeek: number;
  checkpointSunday: string;
  prevSunday: string;
  /** Pooled relationship-channel cost per registration on the Sunday before (rupees, unrounded); null if not yet closed or too few registrations. */
  prevReading: number | null;
  prevLine: number;
  prevSpend: number | null;
  prevRegs: number | null;
  /** The same on the checkpoint Sunday. */
  reading: number | null;
  line: number;
  spend: number | null;
  regs: number | null;
  /** Cumulative external registrations by the checkpoint Sunday. */
  cumRegs: number | null;
  /** Registration goal in force on the checkpoint Sunday. */
  regGoal: number | null;
  paceShare: number | null;
  paceNeededShare: number;
  paceNeededRegs: number | null;
  costOk: boolean | null;
  paceOk: boolean | null;
  status: 'pending' | 'released' | 'not released';
}

export interface ReleaseTestResult {
  checkpoints: ReleaseCheckpoint[];
  /** Channels pooled in the cost reading (the relationship channels). */
  pooledChannels: CampaignRef[];
  excludedChannels: CampaignRef[];
  kind: Kind;
  note: string;
  meta: Meta;
}

export async function getReleaseTest(scope: Scope): Promise<ReleaseTestResult> {
  return withScope(scope, async (db) => {
    const r = await db.query('select * from sem.release_test order by checkpoint_week');
    const ch = await db.query(
      `select campaign_id, campaign_name,
              (campaign_id = any (string_to_array(replace(coalesce(sem.txt('release_excluded_campaigns'), ''), ' ', ''), ','))) as excluded
       from sem.campaigns order by campaign_id`,
    );
    const counts = await rowCounts(db, ['registrations', 'daily_rows', 'target_versions'], { checkpoints: r.rows.length });
    const pooled = ch.rows.filter((x) => !x.excluded).map((x) => ({ campaignId: x.campaign_id as string, campaignName: x.campaign_name as string }));
    const excluded = ch.rows.filter((x) => x.excluded).map((x) => ({ campaignId: x.campaign_id as string, campaignName: x.campaign_name as string }));
    return {
      checkpoints: r.rows.map((x) => camel<ReleaseCheckpoint>(x)),
      pooledChannels: pooled,
      excludedChannels: excluded,
      kind: 'assumption',
      note: 'The lines are the 2025 pooled cost per registration for the same season week x 1.17, so 2025 passes the cost condition by construction. Calibrated on the 2025 season shape, not validated.',
      meta: makeMeta(db, counts, [
        `Pooled channels: ${pooled.map((c) => c.campaignName).join(', ')} (all except ${excluded.map((c) => c.campaignName).join(' and ')})`,
        'Checkpoints at the Sunday close of season weeks 4 and 6; week 1 is the week containing the season start',
        'Cost = pooled spend / pooled registrations over the last 4 weeks, on the checkpoint Sunday and the Sunday before, each at or under its fixed line',
        'Pace = cumulative external registrations / registration goal in force on the checkpoint Sunday',
        RULES.spend, RULES.regDay, RULES.external, RULES.dedup,
      ]),
    };
  });
}

// ------------------------------------------------------------------------------------------------ leak ledger

export interface LeakLedgerRow {
  campaignId: string | null;
  campaignName: string;
  registrations: number;
  attended: number;
  /** Registrants with no verified admission as of the as-of date. */
  notAttended: number;
  /** Not attended, status confirmed. = confirmedNeverAtGate + confirmedAtGate */
  confirmedNoShow: number;
  confirmedNeverAtGate: number;
  /** Confirmed, reached the gate (has a check-in record) but was never admitted and verified. = gateDenied + gatePendingUnverified */
  confirmedAtGate: number;
  gateDenied: number;
  gatePendingUnverified: number;
  cancelled: number;
  waitlisted: number;
  interested: number;
  otherStatus: number;
}

export interface LeakLedgerResult {
  rows: LeakLedgerRow[];
  /** notAttended = confirmedNeverAtGate + confirmedAtGate + cancelled + waitlisted + interested + otherStatus */
  total: LeakLedgerRow;
  /** False before the first check-in: until then every registrant is "not attended" and the ledger is not yet meaningful. */
  eventStarted: boolean;
  meta: Meta;
}

export async function getLeakLedger(scope: Scope): Promise<LeakLedgerResult> {
  return withScope(scope, async (db) => {
    const cols = 'registrations, attended, not_attended, confirmed_no_show, confirmed_never_at_gate, confirmed_at_gate, gate_denied, gate_pending_unverified, cancelled, waitlisted, interested, other_status';
    const r = await db.query(`select campaign_id, campaign_name, ${cols} from sem.leak_ledger order by campaign_id`);
    const t = await db.query(`select null::text as campaign_id, 'All campaigns' as campaign_name, ${cols.split(', ').map((c) => `coalesce(sum(${c}), 0)::bigint as ${c}`).join(', ')} from sem.leak_ledger`);
    const counts = await rowCounts(db, ['registrations', 'registration_statuses', 'checkins']);
    return {
      rows: r.rows.map((x) => camel<LeakLedgerRow>(x)),
      total: camel<LeakLedgerRow>(t.rows[0]),
      eventStarted: counts.checkins > 0,
      meta: makeMeta(db, counts, [
        RULES.external, RULES.dedup, RULES.attendance, RULES.status,
        'Reached the gate = the person has a check-in record but none that is admitted and verified; "denied" if any record is denied, otherwise pending or unverified',
        'Walk-ins (attendees with no registration) are not in the ledger',
      ]),
    };
  });
}

// ------------------------------------------------------------------------------------------------ exclusions

export interface ExclusionRow {
  ruleKey: string;
  rule: string;
  /** Rows (or people) the rule removed, as of the as-of date. */
  n: number;
}

export interface ExclusionsResult {
  rows: ExclusionRow[];
  /** Raw rows in this copy of the data per source table (all dates, duplicates included). */
  rawRows: Record<string, number>;
  meta: Meta;
}

export async function getExclusions(scope: Scope): Promise<ExclusionsResult> {
  return withScope(scope, async (db) => {
    const r = await db.query('select rule_key, rule, n from sem.exclusions order by sort_order');
    const raw = await db.query(
      `select (select count(*) from src.people where workspace_id = sem.ws()) people,
              (select count(*) from src.registrations where workspace_id = sem.ws()) registrations,
              (select count(*) from src.registration_history where workspace_id = sem.ws()) registration_history,
              (select count(*) from src.checkins where workspace_id = sem.ws()) checkins,
              (select count(*) from src.interactions where workspace_id = sem.ws()) interactions,
              (select count(*) from src.campaign_daily where workspace_id = sem.ws()) campaign_daily,
              (select count(*) from src.campaigns where workspace_id = sem.ws()) campaigns,
              (select count(*) from src.targets where workspace_id = sem.ws()) targets`,
    );
    const rawRows = camel<Record<string, number>>(raw.rows[0]);
    const counts = await rowCounts(db, ['people', 'registrations', 'checkins', 'daily_rows']);
    return {
      rows: r.rows.map((x) => camel<ExclusionRow>(x)),
      rawRows,
      meta: makeMeta(db, { ...counts, rules: r.rows.length }, ['Counts of what each cleaning rule removed, among rows dated on or before the as-of date', 'Raw rows are never changed or deleted; the rules are applied when numbers are computed']),
    };
  });
}

// ------------------------------------------------------------------------------------------------ assumptions

export interface Assumption {
  key: string;
  /** Numeric value in this copy of the data (null for text assumptions). */
  value: number | null;
  valueText: string | null;
  unit: string | null;
  label: string;
  kind: AssumptionKind;
  note: string | null;
  defaultValue: number | null;
  defaultValueText: string | null;
  /** True when the Working copy value differs from the default. Always false on the Original. */
  isEdited: boolean;
}

export interface AssumptionsResult {
  assumptions: Assumption[];
  meta: Meta;
}

export async function getAssumptions(scope: Scope): Promise<AssumptionsResult> {
  return withScope(scope, async (db) => {
    const r = await db.query('select key, value::float8 as value, value_text, unit, label, kind, note, default_value::float8 as default_value, default_value_text, is_edited from sem.assumptions order by sort_order, key');
    return {
      assumptions: r.rows.map((x) => camel<Assumption>(x)),
      meta: makeMeta(db, { assumptions: r.rows.length }, ['The Original always uses the default values; edits apply to the Working copy only', 'These are assumptions, targets and thresholds, not measured data']),
    };
  });
}

// ------------------------------------------------------------------------------------------------ generic measure query

export type Dimension = 'none' | 'campaign' | 'day' | 'week' | 'month' | 'status' | 'platform' | 'event_type' | 'first_touch_source' | 'result';
export type FilterKey = 'campaignId' | 'status' | 'platform' | 'eventType' | 'firstTouchSource' | 'result';
export type Unit = 'count' | 'inr' | 'share' | 'inr_per_unit';

type SourceKey = 'daily' | 'regs' | 'people' | 'attendees' | 'interactions' | 'gate';

interface SourceDef {
  sql: string;
  dateColumn: string;
  dateWords: string;
  dims: Partial<Record<Exclude<Dimension, 'none'>, string>>;
  filters: Partial<Record<FilterKey, string>>;
}

const timeDims = (col: string) => ({ day: col, week: `sem.week_start(${col})`, month: `to_char(${col}, 'YYYY-MM')` });

const SOURCES: Record<SourceKey, SourceDef> = {
  daily: {
    sql: 'select campaign_id, activity_date, platform, impressions, clicks, reported_reach, landing_page_sessions, registration_starts, marketing_spend_inr from sem.campaign_daily',
    dateColumn: 'activity_date',
    dateWords: 'activity date',
    dims: { campaign: 'campaign_id', platform: 'platform', ...timeDims('activity_date') },
    filters: { campaignId: 'campaign_id', platform: 'platform' },
  },
  regs: {
    sql: 'select campaign_id, reg_day, status, attended from sem.registrations',
    dateColumn: 'reg_day',
    dateWords: 'day the registration was made',
    dims: { campaign: 'campaign_id', status: 'status', ...timeDims('reg_day') },
    filters: { campaignId: 'campaign_id', status: 'status' },
  },
  people: {
    sql: 'select first_campaign_id, first_seen_day, first_touch_source from sem.people where is_external',
    dateColumn: 'first_seen_day',
    dateWords: 'day the person was first seen',
    dims: { campaign: 'first_campaign_id', first_touch_source: 'first_touch_source', ...timeDims('first_seen_day') },
    filters: { campaignId: 'first_campaign_id', firstTouchSource: 'first_touch_source' },
  },
  attendees: {
    sql: `select a.person_id, a.first_admitted_day, a.days_attended, r.campaign_id, (r.person_id is not null) as registered
          from (select * from sem.attendees offset 0) a
          left join (select distinct on (person_id) person_id, campaign_id from sem.registrations_base order by person_id, registered_at, registration_id) r using (person_id)`,
    dateColumn: 'first_admitted_day',
    dateWords: 'day of first verified admission',
    dims: { campaign: 'campaign_id', ...timeDims('first_admitted_day') },
    filters: { campaignId: 'campaign_id' },
  },
  interactions: {
    sql: `select i.campaign_id, i.event_day, i.event_type
          from (select * from sem.interactions offset 0) i join (select person_id from sem.people where is_external offset 0) p using (person_id)`,
    dateColumn: 'event_day',
    dateWords: 'day of the interaction',
    dims: { campaign: 'campaign_id', event_type: 'event_type', ...timeDims('event_day') },
    filters: { campaignId: 'campaign_id', eventType: 'event_type' },
  },
  gate: {
    sql: `select c.event_day, c.result, c.verification, r.campaign_id
          from (select * from sem.checkins offset 0) c join (select person_id from sem.people where is_external offset 0) p using (person_id)
          left join (select distinct on (person_id) person_id, campaign_id from sem.registrations_base order by person_id, registered_at, registration_id) r using (person_id)`,
    dateColumn: 'event_day',
    dateWords: 'day of the check-in',
    dims: { campaign: 'campaign_id', result: 'result', day: 'event_day' },
    filters: { campaignId: 'campaign_id', result: 'result' },
  },
};

interface Part {
  source: SourceKey;
  agg: string;
  where?: string;
}

interface MeasureDef {
  key: string;
  label: string;
  /** The formula in plain words. */
  formula: string;
  kind: Kind;
  unit: Unit;
  /** Which direction is good, when that is meaningful. */
  better?: 'higher' | 'lower';
  num: Part;
  den?: Part;
  /** Restrict the dimensions further than the sources allow. */
  onlyDims?: Dimension[];
}

const sum = (col: string) => `coalesce(sum(${col}), 0)`;
const PLAN_RATE = '(select plan_show_rate from sem.targets_current)';

const MEASURES: MeasureDef[] = [
  { key: 'spend', label: 'Spend', formula: 'Sum of net marketing spend (debits less credits) on the activity date', kind: 'data', unit: 'inr', num: { source: 'daily', agg: sum('marketing_spend_inr') } },
  { key: 'impressions', label: 'Impressions', formula: 'Sum of daily impressions (anonymous platform counts)', kind: 'data', unit: 'count', num: { source: 'daily', agg: sum('impressions') } },
  { key: 'clicks', label: 'Clicks', formula: 'Sum of daily clicks (anonymous platform counts)', kind: 'data', unit: 'count', num: { source: 'daily', agg: sum('clicks') } },
  { key: 'reported_reach', label: 'Reported reach', formula: 'Sum of daily reported reach; summed over days, so not unique people', kind: 'data', unit: 'count', num: { source: 'daily', agg: sum('reported_reach') } },
  { key: 'sessions', label: 'Landing-page sessions', formula: 'Sum of daily landing-page sessions (anonymous)', kind: 'data', unit: 'count', num: { source: 'daily', agg: sum('landing_page_sessions') } },
  { key: 'registration_starts', label: 'Registration starts', formula: 'Sum of daily registration starts (anonymous)', kind: 'data', unit: 'count', num: { source: 'daily', agg: sum('registration_starts') } },
  { key: 'identified_people', label: 'Identified people', formula: 'External people first seen on or before the as-of date', kind: 'data', unit: 'count', better: 'higher', num: { source: 'people', agg: 'count(*)' } },
  { key: 'registrations', label: 'Registrations', formula: 'External registrations made on or before the as-of date, whatever their status', kind: 'data', unit: 'count', better: 'higher', num: { source: 'regs', agg: 'count(*)' } },
  { key: 'confirmed', label: 'Confirmed registrations', formula: 'Registrations whose latest status is confirmed', kind: 'data', unit: 'count', better: 'higher', num: { source: 'regs', agg: 'count(*)', where: `status = 'confirmed'` } },
  { key: 'cancelled', label: 'Cancelled registrations', formula: 'Registrations whose latest status is cancelled', kind: 'data', unit: 'count', better: 'lower', num: { source: 'regs', agg: 'count(*)', where: `status = 'cancelled'` } },
  { key: 'waitlisted', label: 'Waitlisted registrations', formula: 'Registrations whose latest status is waitlisted', kind: 'data', unit: 'count', num: { source: 'regs', agg: 'count(*)', where: `status = 'waitlisted'` } },
  { key: 'interested', label: 'Interested (not confirmed) registrations', formula: 'Registrations whose latest status is still interested', kind: 'data', unit: 'count', num: { source: 'regs', agg: 'count(*)', where: `status = 'interested'` } },
  { key: 'attended_registrations', label: 'Registered attendees', formula: 'Registrations whose person has an admitted and verified check-in', kind: 'data', unit: 'count', better: 'higher', num: { source: 'regs', agg: 'count(*)', where: 'attended' } },
  { key: 'not_attended_registrations', label: 'Registrants who did not attend', formula: 'Registrations whose person has no admitted and verified check-in', kind: 'data', unit: 'count', better: 'lower', num: { source: 'regs', agg: 'count(*)', where: 'not attended' } },
  { key: 'verified_attendees', label: 'Verified attendees', formula: 'Distinct external people with an admitted and verified check-in (walk-ins included)', kind: 'data', unit: 'count', better: 'higher', num: { source: 'attendees', agg: 'count(*)' } },
  { key: 'walk_in_attendees', label: 'Walk-in attendees', formula: 'Verified attendees with no registration', kind: 'data', unit: 'count', num: { source: 'attendees', agg: 'count(*)', where: 'not registered' }, onlyDims: ['none', 'day'] },
  { key: 'attendee_days', label: 'Attendee days', formula: 'Sum over verified attendees of distinct event days attended', kind: 'data', unit: 'count', num: { source: 'attendees', agg: sum('days_attended') }, onlyDims: ['none', 'campaign'] },
  { key: 'interactions', label: 'Interactions', formula: 'Recorded interactions of external people (page visits, brochure downloads, emails, questions, opt-outs)', kind: 'data', unit: 'count', num: { source: 'interactions', agg: 'count(*)' } },
  { key: 'gate_records', label: 'Check-in records', formula: 'Check-in records of external people, repeats removed (admitted, denied and pending)', kind: 'data', unit: 'count', num: { source: 'gate', agg: 'count(*)' } },
  { key: 'expected_attendees', label: 'Expected attendees', formula: 'Registrations x planned show-up rate in force (visitor goal / registration goal)', kind: 'target', unit: 'count', better: 'higher', num: { source: 'regs', agg: `count(*) * ${PLAN_RATE}` } },
  { key: 'ctr', label: 'Click-through rate', formula: 'Clicks / impressions', kind: 'data', unit: 'share', better: 'higher', num: { source: 'daily', agg: sum('clicks') }, den: { source: 'daily', agg: sum('impressions') } },
  { key: 'session_to_start', label: 'Sessions that start a registration', formula: 'Registration starts / landing-page sessions', kind: 'data', unit: 'share', better: 'higher', num: { source: 'daily', agg: sum('registration_starts') }, den: { source: 'daily', agg: sum('landing_page_sessions') } },
  { key: 'start_to_registration', label: 'Starts that become registrations', formula: 'Registrations / anonymous registration starts (different grains; indicative)', kind: 'data', unit: 'share', better: 'higher', num: { source: 'regs', agg: 'count(*)' }, den: { source: 'daily', agg: sum('registration_starts') } },
  { key: 'confirm_rate', label: 'Confirm rate', formula: 'Confirmed registrations / registrations', kind: 'data', unit: 'share', better: 'higher', num: { source: 'regs', agg: 'count(*)', where: `status = 'confirmed'` }, den: { source: 'regs', agg: 'count(*)' } },
  { key: 'cancel_rate', label: 'Cancel rate', formula: 'Cancelled registrations / registrations', kind: 'data', unit: 'share', better: 'lower', num: { source: 'regs', agg: 'count(*)', where: `status = 'cancelled'` }, den: { source: 'regs', agg: 'count(*)' } },
  { key: 'show_rate', label: 'Show-up rate', formula: 'Registered attendees / registrations', kind: 'data', unit: 'share', better: 'higher', num: { source: 'regs', agg: 'count(*)', where: 'attended' }, den: { source: 'regs', agg: 'count(*)' } },
  { key: 'show_rate_confirmed', label: 'Show-up rate of confirmed', formula: 'Confirmed registrations that attended / confirmed registrations', kind: 'data', unit: 'share', better: 'higher', num: { source: 'regs', agg: 'count(*)', where: `attended and status = 'confirmed'` }, den: { source: 'regs', agg: 'count(*)', where: `status = 'confirmed'` } },
  { key: 'cost_per_registration', label: 'Cost per registration', formula: 'Spend / registrations', kind: 'data', unit: 'inr_per_unit', better: 'lower', num: { source: 'daily', agg: sum('marketing_spend_inr') }, den: { source: 'regs', agg: 'count(*)' } },
  { key: 'cost_per_attendee', label: 'Cost per registered attendee', formula: 'Spend / registered attendees (campaign-attributed)', kind: 'data', unit: 'inr_per_unit', better: 'lower', num: { source: 'daily', agg: sum('marketing_spend_inr') }, den: { source: 'regs', agg: 'count(*)', where: 'attended' } },
  { key: 'cost_per_verified_attendee', label: 'Cost per verified attendee', formula: 'Spend / all verified attendees (walk-ins included)', kind: 'data', unit: 'inr_per_unit', better: 'lower', num: { source: 'daily', agg: sum('marketing_spend_inr') }, den: { source: 'attendees', agg: 'count(*)' }, onlyDims: ['none'] },
  { key: 'cost_per_expected_attendee', label: 'Cost per expected attendee', formula: 'Spend / (registrations x planned show-up rate in force)', kind: 'target', unit: 'inr_per_unit', better: 'lower', num: { source: 'daily', agg: sum('marketing_spend_inr') }, den: { source: 'regs', agg: `count(*) * ${PLAN_RATE}` } },
];

const ALL_DIMS: Dimension[] = ['none', 'campaign', 'day', 'week', 'month', 'status', 'platform', 'event_type', 'first_touch_source', 'result'];
const ALL_FILTERS: FilterKey[] = ['campaignId', 'status', 'platform', 'eventType', 'firstTouchSource', 'result'];

function measureDims(m: MeasureDef): Dimension[] {
  const parts = m.den ? [m.num, m.den] : [m.num];
  return ALL_DIMS.filter((d) => (d === 'none' || parts.every((p) => SOURCES[p.source].dims[d])) && (!m.onlyDims || m.onlyDims.includes(d)));
}
function measureFilters(m: MeasureDef): FilterKey[] {
  const parts = m.den ? [m.num, m.den] : [m.num];
  return ALL_FILTERS.filter((f) => parts.every((p) => SOURCES[p.source].filters[f]));
}

export interface MeasureInfo {
  /** The key to pass as `measure`. */
  key: string;
  label: string;
  /** The formula in plain words. */
  formula: string;
  /** data = counted from records; target = uses a goal; assumption = uses an assumption. */
  kind: Kind;
  unit: Unit;
  better: 'higher' | 'lower' | null;
  /** Dimensions this measure can be split by. */
  dimensions: Dimension[];
  /** Filters this measure accepts. */
  filters: FilterKey[];
  isRatio: boolean;
}

/** Allowed values for the filters that have a fixed list (campaignId is checked against the campaigns in the data). */
export const FILTER_VALUES: Record<Exclude<FilterKey, 'campaignId'>, readonly string[]> = {
  status: ['interested', 'confirmed', 'waitlisted', 'cancelled'],
  platform: ['campaign link analytics', 'paid platform', 'marketing ledger adjustment'],
  eventType: ['page_visit', 'registration_start', 'brochure_download', 'nurture_email_sent', 'nurture_email_opened', 'nurture_email_clicked', 'opted_out', 'event_question_submitted'],
  firstTouchSource: ['campaign', 'walk_in', 'internal_registration', 'event_access'],
  result: ['admitted', 'denied', 'pending'],
};

/** The whitelist behind queryMeasure and compareCampaigns: every measure with its plain-words formula and label. */
export const METRIC_CATALOG: Readonly<Record<string, MeasureInfo>> = Object.freeze(
  Object.fromEntries(
    MEASURES.map((m) => [
      m.key,
      Object.freeze({ key: m.key, label: m.label, formula: m.formula, kind: m.kind, unit: m.unit, better: m.better ?? null, dimensions: measureDims(m), filters: measureFilters(m), isRatio: Boolean(m.den) }),
    ]),
  ),
);
export const MEASURE_KEYS: readonly string[] = Object.freeze(MEASURES.map((m) => m.key));
export const DIMENSIONS: readonly Dimension[] = Object.freeze([...ALL_DIMS]);
export const FILTER_KEYS: readonly FilterKey[] = Object.freeze([...ALL_FILTERS]);

export type MeasureFilters = Partial<Record<FilterKey, string | string[]>>;

export interface QueryMeasureArgs {
  measure: string;
  dimension?: Dimension | null;
  filters?: MeasureFilters | null;
  /** YYYY-MM-DD, inclusive. Applied to each component's own date (spend: activity date; registrations: day made; ...). */
  from?: string | null;
  to?: string | null;
}

export interface MeasureRow {
  /** Dimension value: campaign id, 'YYYY-MM-DD' (day; week = its Monday), 'YYYY-MM', a status, ...; null = none recorded. */
  key: string | null;
  label: string;
  value: number | null;
  /** For ratio measures. */
  numerator: number | null;
  denominator: number | null;
}

export interface QueryMeasureResult {
  measure: MeasureInfo;
  dimension: Dimension;
  rows: MeasureRow[];
  /** The measure over everything the filters keep (for a ratio: ratio of the sums, not a mean of the rows). */
  total: { value: number | null; numerator: number | null; denominator: number | null };
  meta: Meta;
}

interface BuiltQuery {
  text: string;
  params: unknown[];
}

function buildPart(part: Part, alias: string, dim: Dimension, filters: Record<FilterKey, string[] | undefined>, from: string | null, to: string | null, params: unknown[]): { cte: string; select: string } {
  const src = SOURCES[part.source];
  const where: string[] = [];
  if (part.where) where.push(`(${part.where})`);
  if (from) { params.push(from); where.push(`${src.dateColumn} >= $${params.length}::date`); }
  if (to) { params.push(to); where.push(`${src.dateColumn} <= $${params.length}::date`); }
  for (const f of ALL_FILTERS) {
    const values = filters[f];
    if (!values) continue;
    params.push(values);
    where.push(`${src.filters[f]} = any ($${params.length}::text[])`);
  }
  const dimExpr = dim === 'none' ? `'~all'` : `coalesce((${src.dims[dim]})::text, '~none')`;
  return {
    cte: `${alias}_src as materialized (${src.sql})`,
    select: `select ${dimExpr} as k, (${part.agg})::float8 as v from ${alias}_src${where.length ? ' where ' + where.join(' and ') : ''}${dim === 'none' ? '' : ' group by 1'}`,
  };
}

function buildMeasureQuery(m: MeasureDef, dim: Dimension, filters: Record<FilterKey, string[] | undefined>, from: string | null, to: string | null): BuiltQuery {
  const params: unknown[] = [];
  const n = buildPart(m.num, 'n', dim, filters, from, to, params);
  if (!m.den) {
    return { text: `with ${n.cte}, n as (${n.select}) select k, v as value, null::float8 as numerator, null::float8 as denominator from n order by k`, params };
  }
  const d = buildPart(m.den, 'd', dim, filters, from, to, params);
  return {
    text: `with ${n.cte}, ${d.cte}, n as (${n.select}), d as (${d.select})
           select coalesce(n.k, d.k) as k, coalesce(n.v, 0) / nullif(d.v, 0) as value, coalesce(n.v, 0) as numerator, coalesce(d.v, 0) as denominator
           from n full join d on n.k = d.k order by 1`,
    params,
  };
}

function toList(value: string | string[] | undefined | null, field: string): string[] | undefined {
  if (value == null) return undefined;
  const list = Array.isArray(value) ? value : [value];
  if (!list.length) return undefined;
  if (list.length > 50 || list.some((v) => typeof v !== 'string' || !v.trim())) throw new ValidationError(`Filter "${field}" needs one or more text values.`, `filters.${field}`);
  return list.map((v) => v.trim());
}

const DIM_WORDS: Record<Dimension, string> = {
  none: 'no split', campaign: 'campaign', day: 'day', week: 'week (Monday to Sunday)', month: 'month', status: 'registration status', platform: 'platform',
  event_type: 'interaction type', first_touch_source: 'first-touch source', result: 'check-in result',
};

async function runMeasure(db: ScopedClient, args: QueryMeasureArgs): Promise<Omit<QueryMeasureResult, 'meta'> & { filterWords: string[]; campaigns: CampaignRef[] }> {
  if (!args || typeof args !== 'object') throw new ValidationError('queryMeasure needs { measure, dimension?, filters?, from?, to? }.');
  const m = MEASURES.find((x) => x.key === args.measure);
  if (!m) throw new ValidationError(`Unknown measure "${String(args.measure)}". Known measures: ${MEASURE_KEYS.join(', ')}.`, 'measure');
  const info = METRIC_CATALOG[m.key];
  const dim = (args.dimension ?? 'none') as Dimension;
  if (!ALL_DIMS.includes(dim)) throw new ValidationError(`Unknown dimension "${String(dim)}". Known dimensions: ${ALL_DIMS.join(', ')}.`, 'dimension');
  if (!info.dimensions.includes(dim)) throw new ValidationError(`"${info.label}" cannot be split by ${DIM_WORDS[dim]}. It can be split by: ${info.dimensions.join(', ')}.`, 'dimension');
  const from = optionalDate(args.from, 'from');
  const to = optionalDate(args.to, 'to');
  if (from && to && from > to) throw new ValidationError('"from" is after "to".', 'from');

  const campaigns = await campaignList(db);
  const filters: Record<FilterKey, string[] | undefined> = { campaignId: undefined, status: undefined, platform: undefined, eventType: undefined, firstTouchSource: undefined, result: undefined };
  const filterWords: string[] = [];
  for (const [k, raw] of Object.entries(args.filters ?? {})) {
    if (!ALL_FILTERS.includes(k as FilterKey)) throw new ValidationError(`Unknown filter "${k}". Known filters: ${ALL_FILTERS.join(', ')}.`, `filters.${k}`);
    const key = k as FilterKey;
    const list = toList(raw as string | string[] | null, key);
    if (!list) continue;
    if (!info.filters.includes(key)) throw new ValidationError(`"${info.label}" cannot be filtered by ${key}. It accepts: ${info.filters.join(', ') || 'no filters'}.`, `filters.${key}`);
    if (key === 'campaignId') {
      filters.campaignId = [...new Set(list.map((v) => resolveCampaign(campaigns, v, 'filters.campaignId')))];
      filterWords.push(`Campaign: ${filters.campaignId.map((id) => campaigns.find((c) => c.campaignId === id)?.campaignName ?? id).join(', ')}`);
    } else {
      const allowed = FILTER_VALUES[key];
      const bad = list.find((v) => !allowed.includes(v));
      if (bad !== undefined) throw new ValidationError(`"${bad}" is not a known ${key}. Known values: ${allowed.join(', ')}.`, `filters.${key}`);
      filters[key] = [...new Set(list)];
      filterWords.push(`${key}: ${filters[key]!.join(', ')}`);
    }
  }
  const parts = m.den ? [m.num, m.den] : [m.num];
  if (from || to) {
    const words = [...new Set(parts.map((p) => SOURCES[p.source].dateWords))].join('; ');
    filterWords.push(`Dates ${from ? 'from ' + formatDay(from) : ''}${from && to ? ' ' : ''}${to ? 'to ' + formatDay(to) : ''}, by ${words}`);
  }
  if (dim !== 'none') filterWords.push(`Split by ${DIM_WORDS[dim]}`);
  if (m.den && m.num.source !== m.den.source && ['day', 'week', 'month'].includes(dim)) {
    filterWords.push(`Each side of the ratio is placed in time by its own date (${SOURCES[m.num.source].dateWords} / ${SOURCES[m.den.source].dateWords})`);
  }

  const q = buildMeasureQuery(m, dim, filters, from, to);
  const res = await db.query(q.text, q.params);
  const tq = dim === 'none' ? null : buildMeasureQuery(m, 'none', filters, from, to);
  const tres = tq ? await db.query(tq.text, tq.params) : res;
  const isRatio = Boolean(m.den);
  const num = (v: unknown): number | null => (v == null ? null : Number(v));

  const label = (k: string | null): string => {
    if (k == null) return dim === 'campaign' ? 'No campaign (walk-in or not recorded)' : 'Not recorded';
    if (dim === 'campaign') return campaigns.find((c) => c.campaignId === k)?.campaignName ?? k;
    if (dim === 'week') return `Week of ${formatDay(k)}`;
    if (dim === 'day') return formatDay(k);
    return k;
  };
  let rows: MeasureRow[] = [];
  if (dim !== 'none') {
    rows = res.rows.map((r) => {
      const k = r.k === '~none' ? null : (r.k as string);
      return { key: k, label: label(k), value: num(r.value), numerator: isRatio ? num(r.numerator) : null, denominator: isRatio ? num(r.denominator) : null };
    });
    if (dim === 'campaign') {
      // show every campaign the filter keeps, including those with nothing yet
      const keep = filters.campaignId ?? campaigns.map((c) => c.campaignId);
      for (const id of keep) {
        if (!rows.some((r) => r.key === id)) rows.push({ key: id, label: label(id), value: isRatio ? null : 0, numerator: isRatio ? 0 : null, denominator: isRatio ? 0 : null });
      }
    }
    rows.sort((a, b) => (a.key == null ? 1 : b.key == null ? -1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
  const t = tres.rows[0];
  const total = { value: t ? num(t.value) : isRatio ? null : 0, numerator: isRatio && t ? num(t.numerator) : null, denominator: isRatio && t ? num(t.denominator) : null };
  return { measure: info, dimension: dim, rows, total, filterWords, campaigns };
}

function partRules(m: MeasureInfo): string[] {
  const def = MEASURES.find((x) => x.key === m.key)!;
  const sources = new Set((def.den ? [def.num, def.den] : [def.num]).map((p) => p.source));
  const out: string[] = [RULES.dedup];
  if (sources.has('daily')) out.push(RULES.spend);
  if (sources.has('regs') || sources.has('people') || sources.has('attendees') || sources.has('interactions') || sources.has('gate')) out.push(RULES.external);
  if (sources.has('regs')) out.push(RULES.regDay, RULES.status);
  if (sources.has('attendees') || /attended/.test(`${def.num.where ?? ''} ${def.den?.where ?? ''}`)) out.push(RULES.attendance);
  if (m.kind === 'target') out.push('Uses the planned show-up rate in force on the as-of date (a target, not observed behaviour)');
  return out;
}

const COUNTS_BY_SOURCE: Record<SourceKey, CountKey[]> = {
  daily: ['daily_rows'], regs: ['registrations'], people: ['people'], attendees: ['checkins', 'people'], interactions: ['interactions'], gate: ['checkins'],
};

/** One measure, optionally split by one dimension, filtered and date-ranged. Every argument is checked against METRIC_CATALOG. */
export async function queryMeasure(scope: Scope, args: QueryMeasureArgs): Promise<QueryMeasureResult> {
  return withScope(scope, async (db) => {
    const { filterWords, campaigns: _c, ...out } = await runMeasure(db, args);
    const def = MEASURES.find((x) => x.key === out.measure.key)!;
    const keys = [...new Set((def.den ? [def.num, def.den] : [def.num]).flatMap((p) => COUNTS_BY_SOURCE[p.source]))];
    const counts = await rowCounts(db, keys, { rows: out.rows.length });
    return { ...out, meta: makeMeta(db, counts, [`Measure: ${out.measure.label} = ${out.measure.formula}`, ...filterWords, ...partRules(out.measure)]) };
  });
}

// ------------------------------------------------------------------------------------------------ compare campaigns

export interface CompareCampaignsRow extends CampaignRef {
  value: number | null;
  numerator: number | null;
  denominator: number | null;
  /** 1 = best, when the measure has a better direction and the value is known. */
  rank: number | null;
}

export interface CompareCampaignsResult {
  measure: MeasureInfo;
  rows: CompareCampaignsRow[];
  /** Best campaign by the measure's better direction; null when the measure has none or no value is known. */
  best: CampaignRef | null;
  worst: CampaignRef | null;
  /** First campaign's value minus the second's, when exactly two campaigns are compared and both values are known. */
  difference: number | null;
  meta: Meta;
}

/** The same measure for two or more campaigns, in the order asked. */
export async function compareCampaigns(scope: Scope, ids: string[], measure: string): Promise<CompareCampaignsResult> {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 20) throw new ValidationError('Give one or more campaigns to compare.', 'ids');
  return withScope(scope, async (db) => {
    const info = METRIC_CATALOG[measure];
    if (!info) throw new ValidationError(`Unknown measure "${String(measure)}". Known measures: ${MEASURE_KEYS.join(', ')}.`, 'measure');
    if (!info.dimensions.includes('campaign')) throw new ValidationError(`"${info.label}" cannot be compared across campaigns.`, 'measure');
    const res = await runMeasure(db, { measure, dimension: 'campaign', filters: { campaignId: ids } });
    const order = [...new Set(ids.map((v) => resolveCampaign(res.campaigns, v, 'ids')))];
    const rows: CompareCampaignsRow[] = order.map((id) => {
      const r = res.rows.find((x) => x.key === id);
      return { campaignId: id, campaignName: res.campaigns.find((c) => c.campaignId === id)!.campaignName, value: r?.value ?? null, numerator: r?.numerator ?? null, denominator: r?.denominator ?? null, rank: null };
    });
    let best: CampaignRef | null = null;
    let worst: CampaignRef | null = null;
    if (info.better) {
      const known = rows.filter((r) => r.value != null).sort((a, b) => (info.better === 'higher' ? b.value! - a.value! : a.value! - b.value!));
      known.forEach((r, i) => { r.rank = i > 0 && known[i - 1].value === r.value ? known[i - 1].rank : i + 1; });
      if (known.length) {
        best = { campaignId: known[0].campaignId, campaignName: known[0].campaignName };
        worst = { campaignId: known[known.length - 1].campaignId, campaignName: known[known.length - 1].campaignName };
      }
    }
    const difference = rows.length === 2 && rows[0].value != null && rows[1].value != null ? rows[0].value - rows[1].value : null;
    const def = MEASURES.find((x) => x.key === measure)!;
    const keys = [...new Set((def.den ? [def.num, def.den] : [def.num]).flatMap((p) => COUNTS_BY_SOURCE[p.source]))];
    const counts = await rowCounts(db, keys, { campaigns: rows.length });
    return {
      measure: info, rows, best, worst, difference,
      meta: makeMeta(db, counts, [`Measure: ${info.label} = ${info.formula}`, `Campaigns: ${rows.map((r) => r.campaignName).join(', ')}`, ...(info.better ? [`Ranked with ${info.better} = better`] : []), ...partRules(info)]),
    };
  });
}

// ------------------------------------------------------------------------------------------------ tasks, audit log, data version

export type TaskStatus = 'todo' | 'doing' | 'done' | 'dropped';
export type TaskSource = 'manual' | 'usher';
export const TASK_STATUSES: readonly TaskStatus[] = ['todo', 'doing', 'done', 'dropped'];
export const TASK_SOURCES: readonly TaskSource[] = ['manual', 'usher'];

export interface Task {
  id: number;
  title: string;
  owner: string | null;
  dueDate: string | null;
  campaignId: string | null;
  campaignName: string | null;
  status: TaskStatus;
  source: TaskSource;
  /** The facts that justified the task when it was created (tool, filters, numbers, as-of date, data version). */
  evidence: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface TaskFilter {
  status?: TaskStatus | TaskStatus[] | null;
  campaignId?: string | null;
  owner?: string | null;
  source?: TaskSource | null;
  /** Only tasks due on or before this day. */
  dueBy?: string | null;
}

export interface TasksResult {
  tasks: Task[];
  /** Number of tasks per status among those returned. */
  byStatus: Record<TaskStatus, number>;
  meta: Meta;
}

/** Tasks are shared by both copies of the data and survive a reset. Scope only labels the answer. */
export async function listTasks(scope: Scope, filter: TaskFilter = {}): Promise<TasksResult> {
  const f = filter ?? {};
  const statuses = f.status == null ? null : Array.isArray(f.status) ? f.status : [f.status];
  if (statuses && statuses.some((s) => !TASK_STATUSES.includes(s))) throw new ValidationError(`Unknown task status. Known: ${TASK_STATUSES.join(', ')}.`, 'status');
  if (f.source != null && !TASK_SOURCES.includes(f.source)) throw new ValidationError(`Unknown task source. Known: ${TASK_SOURCES.join(', ')}.`, 'source');
  const dueBy = optionalDate(f.dueBy, 'dueBy');
  return withScope(scope, async (db) => {
    const id = f.campaignId == null || f.campaignId === '' ? null : resolveCampaign(await campaignList(db), f.campaignId);
    const r = await db.query(
      `select t.id::int as id, t.title, t.owner, t.due_date, t.campaign_id, c.campaign_name, t.status, t.source, t.evidence, t.created_at, t.updated_at
       from app.tasks t left join sem.campaigns c using (campaign_id)
       where ($1::text[] is null or t.status = any ($1)) and ($2::text is null or t.campaign_id = $2)
         and ($3::text is null or lower(t.owner) = lower($3)) and ($4::text is null or t.source = $4) and ($5::date is null or t.due_date <= $5)
       order by (t.status in ('done', 'dropped')), t.due_date nulls last, t.id`,
      [statuses, id, f.owner?.trim() || null, f.source ?? null, dueBy],
    );
    const tasks = r.rows.map((x) => camel<Task>(x));
    const byStatus: Record<TaskStatus, number> = { todo: 0, doing: 0, done: 0, dropped: 0 };
    for (const t of tasks) byStatus[t.status] += 1;
    const words: string[] = [];
    if (statuses) words.push(`Status: ${statuses.join(', ')}`);
    if (id) words.push(`Campaign: ${id}`);
    if (f.owner?.trim()) words.push(`Owner: ${f.owner.trim()}`);
    if (f.source) words.push(`Source: ${f.source}`);
    if (dueBy) words.push(`Due on or before ${formatDay(dueBy)}`);
    return { tasks, byStatus, meta: makeMeta(db, { tasks: tasks.length }, [...(words.length ? words : ['All tasks']), 'Tasks are shared by the Original and the Working copy and survive a reset']) };
  });
}

export interface AuditEntry {
  id: number;
  at: string;
  actor: string;
  action: string;
  entity: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  dataVersion: number;
}

export interface AuditLogResult {
  entries: AuditEntry[];
  meta: Meta;
}

/** Latest saved changes first. limit 1 to 500 (default 50). */
export async function getAuditLog(scope: Scope, limit = 50): Promise<AuditLogResult> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new ValidationError('limit must be a whole number from 1 to 500.', 'limit');
  return withScope(scope, async (db) => {
    const r = await db.query('select id::int as id, at, actor, action, entity, entity_id, before, after, data_version from app.audit_log order by id desc limit $1', [limit]);
    const n = Number((await db.query('select count(*) n from app.audit_log')).rows[0].n);
    return { entries: r.rows.map((x) => camel<AuditEntry>(x)), meta: makeMeta(db, { entries: r.rows.length, totalEntries: n }, [`Latest ${limit} saved changes, newest first`, 'The audit log survives a reset']) };
  });
}

export interface DataVersionResult {
  /** Goes up by 1 on every saved change (edits, tasks, reopen, reset). */
  dataVersion: number;
  seedVersion: string | null;
  lastResetAt: string | null;
  /** Saved changes to the Working copy's data (daily rows, targets, campaign fields, assumptions, reopenings) since the last reset. */
  editsSinceReset: number;
  lastEditAt: string | null;
  meta: Meta;
}

export async function getDataVersion(scope?: Scope): Promise<DataVersionResult> {
  return withScope(normalizeScope(scope), async (db) => {
    const r = await db.query(
      `with m as (select (select value from app.meta where key = 'seed_version') seed_version,
                         (select value::timestamptz from app.meta where key = 'last_reset_at') last_reset_at)
       select m.seed_version, m.last_reset_at,
              (select count(*) from app.audit_log a where a.entity in ('daily_row', 'target', 'campaign_meta', 'assumption', 'channel_reopen')
                 and (m.last_reset_at is null or a.at > m.last_reset_at)) as edits_since_reset,
              (select max(a.at) from app.audit_log a where a.entity in ('daily_row', 'target', 'campaign_meta', 'assumption', 'channel_reopen')
                 and (m.last_reset_at is null or a.at > m.last_reset_at)) as last_edit_at
       from m`,
    );
    const x = r.rows[0];
    return {
      dataVersion: db.dataVersion,
      seedVersion: x.seed_version ?? null,
      lastResetAt: x.last_reset_at ?? null,
      editsSinceReset: Number(x.edits_since_reset),
      lastEditAt: x.last_edit_at ?? null,
      meta: makeMeta(db, { editsSinceReset: Number(x.edits_since_reset) }, ['Edits change the Working copy only; the Original is locked']),
    };
  });
}

// ------------------------------------------------------------------------------------------------ what-if: move money

export interface ReallocationSide extends CampaignRef {
  /** Season-to-date spend and registrations as of the as-of date. */
  spend: number;
  regs: number;
  /** spend / (regs x plan show rate in force). */
  costPerExpectedAttendee: number | null;
  /** Expected attendees lost (negative) or gained (positive) = amount / cost per expected attendee. */
  expectedAttendeesChange: number | null;
  stopRuleStatus: StopRuleStatus['status'];
  /** The channel's cost over the last 4 weeks to the as-of date, for context. */
  todayValue: number | null;
}

export interface SimulateReallocationArgs {
  /** Campaign to take money from; null or omitted = new money (nothing is taken from any channel). */
  from?: string | null;
  to: string;
  amountInr: number;
}

export interface ReallocationResult {
  amountInr: number;
  from: ReallocationSide | null;
  to: ReallocationSide;
  /** gain + loss; null when either side has no cost to go on. */
  netExpectedAttendees: number | null;
  planShowRate: number | null;
  kind: Kind;
  formula: string;
  /** What this estimate takes for granted, in plain words. */
  assumptions: string[];
  warnings: string[];
  meta: Meta;
}

/** Labelled assumption: values each channel at its own as-of cost per expected attendee and assumes that cost holds. */
export async function simulateReallocation(scope: Scope, args: SimulateReallocationArgs): Promise<ReallocationResult> {
  if (!args || typeof args !== 'object') throw new ValidationError('simulateReallocation needs { from, to, amountInr }.');
  const amount = args.amountInr;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) throw new ValidationError('amountInr must be a number of rupees above 0 and at most 1,00,00,000.', 'amountInr');
  return withScope(scope, async (db) => {
    const list = await campaignList(db);
    const toId = resolveCampaign(list, args.to, 'to');
    const fromId = args.from == null || args.from === '' ? null : resolveCampaign(list, args.from, 'from');
    if (fromId === toId) throw new ValidationError('"from" and "to" are the same campaign.', 'to');
    const r = await db.query(
      `select m.campaign_id, m.campaign_name, m.spend, m.regs, m.cost_per_expected_attendee, m.plan_show_rate, s.status as stop_rule_status, s.today_value
       from sem.campaign_metrics m join sem.stop_rule_status s using (campaign_id) where m.campaign_id = any ($1::text[])`,
      [[toId, ...(fromId ? [fromId] : [])]],
    );
    const side = (id: string, sign: 1 | -1): ReallocationSide => {
      const x = r.rows.find((y) => y.campaign_id === id)!;
      const cost = x.cost_per_expected_attendee == null ? null : Number(x.cost_per_expected_attendee);
      return {
        campaignId: id, campaignName: x.campaign_name, spend: Number(x.spend), regs: Number(x.regs), costPerExpectedAttendee: cost,
        expectedAttendeesChange: cost != null && cost > 0 ? (sign * amount) / cost : null,
        stopRuleStatus: x.stop_rule_status, todayValue: x.today_value == null ? null : Number(x.today_value),
      };
    };
    const to = side(toId, 1);
    const from = fromId ? side(fromId, -1) : null;
    const net = to.expectedAttendeesChange == null || (from && from.expectedAttendeesChange == null) ? null : to.expectedAttendeesChange + (from?.expectedAttendeesChange ?? 0);
    const warnings: string[] = [];
    if (to.stopRuleStatus === 'stopped') warnings.push(`${to.campaignName} is stopped by the stop rule; it stays stopped until someone reopens it.`);
    if (to.stopRuleStatus === 'stop') warnings.push(`${to.campaignName}'s latest weekly reading is over the stop line.`);
    if (to.costPerExpectedAttendee == null || to.costPerExpectedAttendee <= 0) warnings.push(`${to.campaignName} has no cost per expected attendee yet (no spend or no registrations as of this date), so its gain cannot be estimated.`);
    if (from && (from.costPerExpectedAttendee == null || from.costPerExpectedAttendee <= 0)) warnings.push(`${from.campaignName} has no cost per expected attendee yet, so its loss cannot be estimated.`);
    if (from && amount > from.spend) warnings.push(`The amount is more than ${from.campaignName} has spent to date (Rs ${from.spend}).`);
    const counts = await rowCounts(db, ['registrations', 'daily_rows', 'target_versions'], { campaigns: r.rows.length });
    return {
      amountInr: amount, from, to, netExpectedAttendees: net,
      planShowRate: r.rows[0]?.plan_show_rate == null ? null : Number(r.rows[0].plan_show_rate),
      kind: 'assumption',
      formula: 'expected attendees moved = amount / cost per expected attendee; cost per expected attendee = spend to date / (registrations to date x planned show-up rate)',
      assumptions: [
        'Each channel keeps its season-to-date cost per expected attendee on the money moved (no saturation, no economies of scale)',
        'Registrations show up at the planned show-up rate in force, the same for every channel',
        'Observed association, not a tested cause: the data cannot show what extra spend would have produced',
      ],
      warnings,
      meta: makeMeta(db, counts, [
        from ? `Move Rs ${amount} from ${from.campaignName} to ${to.campaignName}` : `Add Rs ${amount} of new money to ${to.campaignName}`,
        'Season to date as of the as-of date', RULES.spend, RULES.regDay, RULES.external, RULES.dedup,
        'Planned show-up rate = visitor goal / registration goal in force; an assumption-based estimate, not a forecast',
      ]),
    };
  });
}

// ------------------------------------------------------------------------------------------------ target ladder

export interface PlanRung {
  key: 'base' | 'stretch' | 'second_tranche';
  label: string;
  budgetInr: number;
  /** Verified unique external attendees (unrounded). */
  attendees: number;
  /** budget / attendees. */
  costPerAttendee: number;
  kind: Kind;
  committed: boolean;
  note: string;
}

export interface PlanTargetsResult {
  /** The budget the ladder was computed for. */
  budgetInr: number;
  baseBudgetInr: number;
  /** Budget above the base (0 when at or under it). */
  extraInr: number;
  /** True when the budget is under the base budget: the base plan is not scaled down, so no figure is given for it. */
  belowBase: boolean;
  rungs: PlanRung[];
  /** The second-tranche line at the low, central, mid and high cost per added attendee. Empty when there is no extra budget. */
  secondTrancheRange: { key: 'low' | 'central' | 'mid' | 'high'; costPerAddedAttendee: number; attendees: number }[];
  /** The extra budget is released in two halves, each only if the release test passes at its checkpoint. */
  release: { checkpointWeek: number; amountInr: number }[];
  /** Base plan show-up rate for next season = base attendees / base registrations. */
  planShowRate: number | null;
  baseRegistrations: number;
  walkinsAssumed: number;
  formula: string;
  meta: Meta;
}

/** The target ladder for a plan budget. budgetInr defaults to the plan_budget_inr assumption. */
export async function planTargets(scope: Scope, args: { budgetInr?: number | null } = {}): Promise<PlanTargetsResult> {
  const b = args?.budgetInr;
  if (b != null && (typeof b !== 'number' || !Number.isFinite(b) || b < 0 || b > 100_000_000)) throw new ValidationError('budgetInr must be a number of rupees from 0 to 10,00,00,000.', 'budgetInr');
  return withScope(scope, async (db) => {
    const r = await db.query(
      `select coalesce($1::float8, sem.num('plan_budget_inr')::float8) as budget, sem.num('plan_base_budget_inr')::float8 as base_budget,
              sem.num('plan_base_attendees')::float8 as base_att, sem.num('plan_base_registrations')::float8 as base_regs,
              sem.num('plan_stretch_attendees')::float8 as stretch_att, sem.num('plan_walkins')::float8 as walkins,
              sem.num('plan_tranche_cost_per_attendee')::float8 as c_central, sem.num('plan_tranche_cost_low')::float8 as c_low,
              sem.num('plan_tranche_cost_mid')::float8 as c_mid, sem.num('plan_tranche_cost_high')::float8 as c_high`,
      [b ?? null],
    );
    const x = (
      await db.query(
        `with p as (select $1::float8 budget, $2::float8 base_budget, $3::float8 base_att, $4::float8 base_regs, $5::float8 stretch_att,
                           $6::float8 c_central, $7::float8 c_low, $8::float8 c_mid, $9::float8 c_high),
              q as (select p.*, greatest(budget - base_budget, 0) as extra from p)
         select budget, base_budget, extra, (budget < base_budget) as below_base,
                base_budget / nullif(base_att, 0) as base_cost, base_budget / nullif(stretch_att, 0) as stretch_cost,
                base_att / nullif(base_regs, 0) as plan_show_rate,
                base_att + extra / nullif(c_central, 0) as att_central, base_att + extra / nullif(c_low, 0) as att_low,
                base_att + extra / nullif(c_mid, 0) as att_mid, base_att + extra / nullif(c_high, 0) as att_high,
                budget / nullif(base_att + extra / nullif(c_central, 0), 0) as tranche_cost, extra / 2 as half
         from q`,
        [r.rows[0].budget, r.rows[0].base_budget, r.rows[0].base_att, r.rows[0].base_regs, r.rows[0].stretch_att, r.rows[0].c_central, r.rows[0].c_low, r.rows[0].c_mid, r.rows[0].c_high],
      )
    ).rows[0];
    const a = r.rows[0];
    const n = (v: unknown) => Number(v);
    const rungs: PlanRung[] = [
      { key: 'base', label: 'Base, committed', budgetInr: n(x.base_budget), attendees: n(a.base_att), costPerAttendee: n(x.base_cost), kind: 'target', committed: true, note: 'Committed target on the base budget.' },
      { key: 'stretch', label: 'Stretch on the same money', budgetInr: n(x.base_budget), attendees: n(a.stretch_att), costPerAttendee: n(x.stretch_cost), kind: 'assumption', committed: false, note: 'Needs every stretch condition to hold. Not committed.' },
    ];
    const hasExtra = n(x.extra) > 0;
    if (hasExtra) {
      rungs.push({
        key: 'second_tranche', label: 'With the second tranche, if released', budgetInr: n(x.budget), attendees: n(x.att_central), costPerAttendee: n(x.tranche_cost), kind: 'assumption', committed: false,
        note: `Base + extra budget / Rs ${n(a.c_central)} per added attendee. Conditional on the release test; weakest evidence grade.`,
      });
    }
    return {
      budgetInr: n(x.budget), baseBudgetInr: n(x.base_budget), extraInr: n(x.extra), belowBase: Boolean(x.below_base), rungs,
      secondTrancheRange: hasExtra
        ? [
            { key: 'low', costPerAddedAttendee: n(a.c_low), attendees: n(x.att_low) },
            { key: 'central', costPerAddedAttendee: n(a.c_central), attendees: n(x.att_central) },
            { key: 'mid', costPerAddedAttendee: n(a.c_mid), attendees: n(x.att_mid) },
            { key: 'high', costPerAddedAttendee: n(a.c_high), attendees: n(x.att_high) },
          ]
        : [],
      release: hasExtra ? [{ checkpointWeek: 4, amountInr: n(x.half) }, { checkpointWeek: 6, amountInr: n(x.half) }] : [],
      planShowRate: x.plan_show_rate == null ? null : n(x.plan_show_rate),
      baseRegistrations: n(a.base_regs), walkinsAssumed: n(a.walkins),
      formula: 'second-tranche line = base attendees + (budget - base budget) / cost per added attendee',
      meta: makeMeta(db, { assumptions: Object.keys(a).length }, [
        `Plan budget Rs ${n(x.budget)}${b == null ? ' (from the assumptions table)' : ''}`,
        'Every figure here is a target or an assumption from the assumptions table, not measured data',
        'The base plan is not scaled down for budgets under the base budget',
      ]),
    };
  });
}
