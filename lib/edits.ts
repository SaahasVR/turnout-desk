// Turnout Desk writes. Every change goes through here: it is validated, applied to the Working copy (workspace 'live')
// or to the task list, written to the audit log with before and after, and bumps the data version, all in ONE
// transaction. The Original is locked: nothing here can write a row with workspace_id = 'original' (a database
// trigger rejects it as well).
import { DATA_END, ValidationError, isValidDate, withScope } from './db.ts';
import type { ScopedClient } from './db.ts';
import { TASK_SOURCES, TASK_STATUSES } from './metrics.ts';
import type { Task, TaskSource, TaskStatus } from './metrics.ts';

export { ValidationError } from './db.ts';

export interface EditResult<TAfter = unknown, TBefore = TAfter | null> {
  /** The new data version (previous + 1). */
  dataVersion: number;
  auditId: number;
  action: string;
  entity: 'daily_row' | 'target' | 'campaign_meta' | 'assumption' | 'task' | 'channel_reopen' | 'workspace';
  entityId: string;
  before: TBefore;
  after: TAfter;
}

/** Thrown when the daily limit on saved changes is reached (there is no sign-in, so writes are capped). */
export class EditLimitError extends Error {
  readonly code = 'edit_limit';
  limit: number;
  constructor(limit: number) {
    super(`The daily limit of ${limit} saved changes has been reached. Try again tomorrow, or reset to Original.`);
    this.name = 'EditLimitError';
    this.limit = limit;
  }
}

export function dailyEditLimit(): number {
  const n = Number(process.env.EDIT_DAILY_LIMIT ?? 2000);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 2000;
}

interface Change<TAfter, TBefore> {
  action: string;
  entity: EditResult['entity'];
  entityId: string;
  before: TBefore;
  after: TAfter;
}

function cleanActor(actor: unknown): string {
  if (actor == null || actor === '') return 'visitor';
  if (typeof actor !== 'string' || actor.length > 60) throw new ValidationError('actor must be a short text.', 'actor');
  return actor.trim() || 'visitor';
}

async function write<TAfter, TBefore>(
  actor: unknown,
  fn: (db: ScopedClient) => Promise<Change<TAfter, TBefore>>,
  opts: { asOf?: string; skipLimit?: boolean } = {},
): Promise<EditResult<TAfter, TBefore>> {
  const who = cleanActor(actor);
  return withScope(
    { workspace: 'live', asOf: opts.asOf ?? DATA_END },
    async (db) => {
      // serialise writers on the version row
      await db.query(`select value from app.meta where key = 'data_version' for update`);
      if (!opts.skipLimit) {
        const limit = dailyEditLimit();
        const n = Number((await db.query(`select count(*) n from app.audit_log where at > now() - interval '24 hours' and actor <> 'setup' and action <> 'reset'`)).rows[0].n);
        if (n >= limit) throw new EditLimitError(limit);
      }
      const change = await fn(db);
      const version = Number((await db.query(`update app.meta set value = (value::int + 1)::text where key = 'data_version' returning value::int as v`)).rows[0].v);
      const audit = await db.query(
        `insert into app.audit_log (actor, action, entity, entity_id, before, after, data_version) values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7) returning id::int as id`,
        [who, change.action, change.entity, change.entityId, JSON.stringify(change.before ?? null), JSON.stringify(change.after ?? null), version],
      );
      return { dataVersion: version, auditId: audit.rows[0].id, ...change };
    },
    { readOnly: false },
  );
}

// ------------------------------------------------------------------------------------------------ validators

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function pickChanges<K extends string>(changes: unknown, allowed: readonly K[]): Partial<Record<K, unknown>> {
  if (!isObject(changes)) throw new ValidationError('changes must be an object of fields to set.', 'changes');
  const out: Partial<Record<K, unknown>> = {};
  for (const [k, v] of Object.entries(changes)) {
    if (!allowed.includes(k as K)) throw new ValidationError(`"${k}" cannot be edited. Editable fields: ${allowed.join(', ')}.`, `changes.${k}`);
    if (v !== undefined) out[k as K] = v;
  }
  if (!Object.keys(out).length) throw new ValidationError(`Nothing to change. Editable fields: ${allowed.join(', ')}.`, 'changes');
  return out;
}

function int(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new ValidationError(`${field} must be a whole number.`, field);
  if (value < min || value > max) throw new ValidationError(`${field} must be between ${min} and ${max}.`, field);
  return value;
}

function text(value: unknown, field: string, max: number, required = false): string | null {
  if (value == null || (typeof value === 'string' && !value.trim())) {
    if (required) throw new ValidationError(`${field} is needed.`, field);
    return null;
  }
  if (typeof value !== 'string') throw new ValidationError(`${field} must be text.`, field);
  const v = value.trim();
  if (v.length > max) throw new ValidationError(`${field} is too long (at most ${max} characters).`, field);
  return v;
}

function oneOf<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) throw new ValidationError(`${field} must be one of: ${allowed.join(', ')}.`, field);
  return value as T;
}

function day(value: unknown, field: string): string | null {
  if (value == null || value === '') return null;
  if (!isValidDate(value)) throw new ValidationError(`${field} must be a date (YYYY-MM-DD).`, field);
  return value;
}

async function liveCampaignId(db: ScopedClient, value: unknown, field = 'campaignId'): Promise<string> {
  if (typeof value !== 'string' || !value.trim()) throw new ValidationError('A campaign is needed (id such as "C03" or its name).', field);
  const r = await db.query(`select distinct campaign_id, campaign_name from src.campaigns where workspace_id = 'live' and (lower(campaign_id) = lower($1) or lower(campaign_name) = lower($1))`, [value.trim()]);
  if (!r.rows.length) throw new ValidationError(`Unknown campaign "${value}".`, field);
  return r.rows[0].campaign_id;
}

// ------------------------------------------------------------------------------------------------ daily marketing rows

export interface DailyRowValues {
  marketingSpendInr: number;
  impressions: number;
  clicks: number;
  reportedReach: number;
  landingPageSessions: number;
  registrationStarts: number;
}
export interface DailyRow extends DailyRowValues {
  activityId: string;
  campaignId: string;
  activityDate: string;
  platform: string | null;
}

const DAILY_COLUMNS: Record<keyof DailyRowValues, string> = {
  marketingSpendInr: 'marketing_spend_inr', impressions: 'impressions', clicks: 'clicks', reportedReach: 'reported_reach',
  landingPageSessions: 'landing_page_sessions', registrationStarts: 'registration_starts',
};
export const DAILY_ROW_FIELDS = Object.keys(DAILY_COLUMNS) as (keyof DailyRowValues)[];

const DAILY_SELECT = `select activity_id as "activityId", campaign_id as "campaignId", activity_date as "activityDate", platform,
  marketing_spend_inr as "marketingSpendInr", impressions, clicks, reported_reach as "reportedReach",
  landing_page_sessions as "landingPageSessions", registration_starts as "registrationStarts"
  from src.campaign_daily where workspace_id = 'live' and activity_id = $1 order by row_id limit 1`;

/** Daily marketing rows of the Working copy for one campaign (for the edit screen). Reads src directly; no metric is computed. */
export async function listDailyRows(campaignId: string, from?: string | null, to?: string | null): Promise<DailyRow[]> {
  const f = day(from, 'from');
  const t = day(to, 'to');
  return withScope({ workspace: 'live', asOf: DATA_END }, async (db) => {
    const id = await liveCampaignId(db, campaignId);
    const r = await db.query(
      `select distinct on (activity_id) activity_id as "activityId", campaign_id as "campaignId", activity_date as "activityDate", platform,
              marketing_spend_inr as "marketingSpendInr", impressions, clicks, reported_reach as "reportedReach",
              landing_page_sessions as "landingPageSessions", registration_starts as "registrationStarts"
       from src.campaign_daily where workspace_id = 'live' and campaign_id = $1 and ($2::date is null or activity_date >= $2) and ($3::date is null or activity_date <= $3)
       order by activity_id, row_id`,
      [id, f, t],
    );
    return (r.rows as DailyRow[]).sort((a, b) => (a.activityDate < b.activityDate ? -1 : a.activityDate > b.activityDate ? 1 : a.activityId < b.activityId ? -1 : 1));
  });
}

/**
 * Change numbers on one daily marketing row of the Working copy (spend may be negative: a credit).
 * If an import retry repeated the row, every copy is changed so the repeat stays an exact repeat.
 */
export async function updateDailyRow(args: { activityId: string; changes: Partial<DailyRowValues>; actor?: string }): Promise<EditResult<DailyRow, DailyRow>> {
  if (!isObject(args)) throw new ValidationError('updateDailyRow needs { activityId, changes }.');
  const activityId = text(args.activityId, 'activityId', 60, true)!;
  const changes = pickChanges(args.changes, DAILY_ROW_FIELDS);
  const sets: string[] = [];
  const params: unknown[] = [activityId];
  for (const [k, v] of Object.entries(changes) as [keyof DailyRowValues, unknown][]) {
    const n = k === 'marketingSpendInr' ? int(v, k, -10_000_000, 10_000_000) : int(v, k, 0, 100_000_000);
    params.push(n);
    sets.push(`${DAILY_COLUMNS[k]} = $${params.length}`);
  }
  return write(args.actor, async (db) => {
    const before = (await db.query(DAILY_SELECT, [activityId])).rows[0] as DailyRow | undefined;
    if (!before) throw new ValidationError(`No daily marketing row with id "${activityId}" in the Working copy.`, 'activityId');
    await db.query(`update src.campaign_daily set ${sets.join(', ')} where workspace_id = 'live' and activity_id = $1`, params);
    const after = (await db.query(DAILY_SELECT, [activityId])).rows[0] as DailyRow;
    if (after.clicks > after.impressions) throw new ValidationError('clicks cannot be more than impressions.', 'changes.clicks');
    return { action: 'update', entity: 'daily_row', entityId: activityId, before, after };
  });
}

// ------------------------------------------------------------------------------------------------ targets

export interface TargetValues {
  identifiedExternalPeopleGoal: number;
  registrationGoal: number;
  uniqueExternalVisitorsGoal: number;
  marketingBudgetInr: number;
}
export interface TargetRow extends TargetValues {
  targetVersion: string;
  effectiveAt: string;
}

const TARGET_COLUMNS: Record<keyof TargetValues, string> = {
  identifiedExternalPeopleGoal: 'identified_external_people_goal', registrationGoal: 'registration_goal',
  uniqueExternalVisitorsGoal: 'unique_external_visitors_goal', marketingBudgetInr: 'marketing_budget_inr',
};
export const TARGET_FIELDS = Object.keys(TARGET_COLUMNS) as (keyof TargetValues)[];

const TARGET_SELECT = `select target_version as "targetVersion", effective_at as "effectiveAt",
  identified_external_people_goal as "identifiedExternalPeopleGoal", registration_goal as "registrationGoal",
  unique_external_visitors_goal as "uniqueExternalVisitorsGoal", marketing_budget_inr as "marketingBudgetInr"
  from src.targets where workspace_id = 'live' and target_version = $1 order by row_id limit 1`;

/** Change goals or budget on one targets version of the Working copy (its effective date does not move). */
export async function updateTarget(args: { targetVersion: string; changes: Partial<TargetValues>; actor?: string }): Promise<EditResult<TargetRow, TargetRow>> {
  if (!isObject(args)) throw new ValidationError('updateTarget needs { targetVersion, changes }.');
  const version = text(args.targetVersion, 'targetVersion', 120, true)!;
  const changes = pickChanges(args.changes, TARGET_FIELDS);
  const sets: string[] = [];
  const params: unknown[] = [version];
  for (const [k, v] of Object.entries(changes) as [keyof TargetValues, unknown][]) {
    const n = k === 'marketingBudgetInr' ? int(v, k, 0, 100_000_000) : int(v, k, 1, 10_000_000);
    params.push(n);
    sets.push(`${TARGET_COLUMNS[k]} = $${params.length}`);
  }
  return write(args.actor, async (db) => {
    const before = (await db.query(TARGET_SELECT, [version])).rows[0] as TargetRow | undefined;
    if (!before) throw new ValidationError(`No targets version called "${version}" in the Working copy.`, 'targetVersion');
    await db.query(`update src.targets set ${sets.join(', ')} where workspace_id = 'live' and target_version = $1`, params);
    const after = (await db.query(TARGET_SELECT, [version])).rows[0] as TargetRow;
    return { action: 'update', entity: 'target', entityId: version, before, after };
  });
}

// ------------------------------------------------------------------------------------------------ campaign planning fields

export const CAMPAIGN_STATUSES = ['planned', 'active', 'paused', 'stopped', 'done'] as const;
export const DECISION_TAGS = ['none', 'scale', 'change', 'stop'] as const;

export interface CampaignMetaValues {
  status: (typeof CAMPAIGN_STATUSES)[number];
  owner: string | null;
  plannedBudgetInr: number | null;
  decisionTag: (typeof DECISION_TAGS)[number];
  notes: string | null;
}
export interface CampaignMetaRow extends CampaignMetaValues {
  campaignId: string;
}
export const CAMPAIGN_META_FIELDS = ['status', 'owner', 'plannedBudgetInr', 'decisionTag', 'notes'] as const;

const META_SELECT = `select campaign_id as "campaignId", status, owner, planned_budget_inr as "plannedBudgetInr", decision_tag as "decisionTag", notes
  from app.campaign_meta where campaign_id = $1`;

/** Change a campaign's planning fields (status, owner, planned budget, decision tag, notes) in the Working copy. */
export async function updateCampaignMeta(args: { campaignId: string; changes: Partial<CampaignMetaValues>; actor?: string }): Promise<EditResult<CampaignMetaRow, CampaignMetaRow | null>> {
  if (!isObject(args)) throw new ValidationError('updateCampaignMeta needs { campaignId, changes }.');
  const changes = pickChanges(args.changes, CAMPAIGN_META_FIELDS);
  const clean: Record<string, unknown> = {};
  if ('status' in changes) clean.status = oneOf(changes.status, 'status', CAMPAIGN_STATUSES);
  if ('owner' in changes) clean.owner = text(changes.owner, 'owner', 80);
  if ('plannedBudgetInr' in changes) clean.planned_budget_inr = changes.plannedBudgetInr == null ? null : int(changes.plannedBudgetInr, 'plannedBudgetInr', 0, 100_000_000);
  if ('decisionTag' in changes) clean.decision_tag = oneOf(changes.decisionTag, 'decisionTag', DECISION_TAGS);
  if ('notes' in changes) clean.notes = text(changes.notes, 'notes', 2000);
  return write(args.actor, async (db) => {
    const id = await liveCampaignId(db, args.campaignId);
    const before = ((await db.query(META_SELECT, [id])).rows[0] as CampaignMetaRow | undefined) ?? null;
    if (!before) {
      await db.query(`insert into app.campaign_meta (campaign_id, owner) select $1, (select owner_name from src.campaigns where workspace_id = 'live' and campaign_id = $1 order by row_id limit 1)`, [id]);
    }
    const cols = Object.keys(clean);
    await db.query(`update app.campaign_meta set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() where campaign_id = $1`, [id, ...cols.map((c) => clean[c])]);
    const after = (await db.query(META_SELECT, [id])).rows[0] as CampaignMetaRow;
    return { action: 'update', entity: 'campaign_meta', entityId: id, before, after };
  });
}

// ------------------------------------------------------------------------------------------------ assumptions

export interface AssumptionValue {
  key: string;
  value: number | null;
  valueText: string | null;
}

const ASSUMPTION_SELECT = `select key, value::float8 as value, value_text as "valueText" from app.assumptions where key = $1`;

/**
 * Change one assumption, threshold or plan parameter in the Working copy. The Original keeps the default.
 * Numeric keys take `value`; the two text keys (season_start, release_excluded_campaigns) take `valueText`.
 */
export async function updateAssumption(args: { key: string; value?: number | null; valueText?: string | null; actor?: string }): Promise<EditResult<AssumptionValue, AssumptionValue>> {
  if (!isObject(args)) throw new ValidationError('updateAssumption needs { key, value } or { key, valueText }.');
  const key = text(args.key, 'key', 80, true)!;
  return write(args.actor, async (db) => {
    const row = (await db.query('select key, default_value, default_value_text from app.assumptions where key = $1', [key])).rows[0];
    if (!row) {
      const keys = (await db.query('select key from app.assumptions order by sort_order')).rows.map((r) => r.key);
      throw new ValidationError(`Unknown assumption "${key}". Known keys: ${keys.join(', ')}.`, 'key');
    }
    const before = (await db.query(ASSUMPTION_SELECT, [key])).rows[0] as AssumptionValue;
    if (row.default_value_text != null) {
      // text assumption
      let v = text(args.valueText, 'valueText', 200, key === 'season_start');
      if (key === 'season_start') {
        if (!isValidDate(v)) throw new ValidationError('season_start must be a date (YYYY-MM-DD).', 'valueText');
      } else if (key === 'release_excluded_campaigns') {
        const ids = (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
        const known = (await db.query(`select distinct campaign_id from src.campaigns where workspace_id = 'live'`)).rows.map((r) => r.campaign_id as string);
        const bad = ids.find((id) => !known.includes(id));
        if (bad) throw new ValidationError(`"${bad}" is not a campaign id. Known ids: ${known.sort().join(', ')}.`, 'valueText');
        v = ids.join(',');
      }
      await db.query('update app.assumptions set value_text = $2, updated_at = now() where key = $1', [key, v ?? '']);
    } else {
      const v = args.value;
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new ValidationError(`${key} needs a number.`, 'value');
      if (v < 0 || v > 1_000_000_000) throw new ValidationError(`${key} must be between 0 and 1,00,00,00,000.`, 'value');
      if (key.startsWith('pace_') && v > 1) throw new ValidationError(`${key} is a share of the registration goal: give a number from 0 to 1 (for example 0.22).`, 'value');
      if (key === 'window_days' && (!Number.isInteger(v) || v < 7 || v > 91)) throw new ValidationError('window_days must be a whole number of days from 7 to 91.', 'value');
      if (key === 'min_window_regs' && (!Number.isInteger(v) || v < 1)) throw new ValidationError('min_window_regs must be a whole number of at least 1.', 'value');
      if (/^(plan_base_attendees|plan_base_registrations|plan_stretch_attendees|plan_tranche_cost_|plan_base_budget_inr|release_line_|stop_line|scale_line)/.test(key) && v <= 0) throw new ValidationError(`${key} must be above 0.`, 'value');
      if (key === 'stop_line' || key === 'scale_line') {
        const other = Number((await db.query('select value::float8 v from app.assumptions where key = $1', [key === 'stop_line' ? 'scale_line' : 'stop_line'])).rows[0].v);
        if ((key === 'stop_line' && v <= other) || (key === 'scale_line' && v >= other)) throw new ValidationError('The stop line must be above the scale line.', 'value');
      }
      await db.query('update app.assumptions set value = $2, updated_at = now() where key = $1', [key, v]);
    }
    const after = (await db.query(ASSUMPTION_SELECT, [key])).rows[0] as AssumptionValue;
    return { action: 'update', entity: 'assumption', entityId: key, before, after };
  });
}

// ------------------------------------------------------------------------------------------------ tasks

const TASK_SELECT = `select t.id::int as id, t.title, t.owner, t.due_date as "dueDate", t.campaign_id as "campaignId",
  (select campaign_name from src.campaigns c where c.workspace_id = 'live' and c.campaign_id = t.campaign_id order by row_id limit 1) as "campaignName",
  t.status, t.source, t.evidence, t.created_at as "createdAt", t.updated_at as "updatedAt" from app.tasks t where t.id = $1`;

export interface CreateTaskArgs {
  title: string;
  owner?: string | null;
  dueDate?: string | null;
  campaignId?: string | null;
  status?: TaskStatus;
  source?: TaskSource;
  /** The evidence snapshot behind the task (tool, filters, numbers, as-of date, data version). Any JSON, at most 20 kB. */
  evidence?: unknown;
  actor?: string;
}

function evidenceJson(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  let s: string;
  try {
    s = JSON.stringify(value);
  } catch {
    throw new ValidationError('evidence must be plain JSON.', 'evidence');
  }
  if (s === undefined) throw new ValidationError('evidence must be plain JSON.', 'evidence');
  if (s.length > 20_000) throw new ValidationError('evidence is too large (at most 20 kB).', 'evidence');
  return s;
}

export async function createTask(args: CreateTaskArgs): Promise<EditResult<Task, null>> {
  if (!isObject(args)) throw new ValidationError('createTask needs { title, ... }.');
  const title = text(args.title, 'title', 200, true)!;
  const owner = text(args.owner, 'owner', 80);
  const due = day(args.dueDate, 'dueDate');
  const status = args.status == null ? 'todo' : oneOf(args.status, 'status', TASK_STATUSES);
  const source = args.source == null ? 'manual' : oneOf(args.source, 'source', TASK_SOURCES);
  const evidence = evidenceJson(args.evidence);
  return write(args.actor, async (db) => {
    const campaignId = args.campaignId == null || args.campaignId === '' ? null : await liveCampaignId(db, args.campaignId);
    const r = await db.query(
      `insert into app.tasks (title, owner, due_date, campaign_id, status, source, evidence) values ($1, $2, $3, $4, $5, $6, $7::jsonb) returning id::int as id`,
      [title, owner, due, campaignId, status, source, evidence],
    );
    const after = (await db.query(TASK_SELECT, [r.rows[0].id])).rows[0] as Task;
    return { action: 'create', entity: 'task', entityId: String(after.id), before: null, after };
  });
}

export interface TaskChanges {
  title?: string;
  owner?: string | null;
  dueDate?: string | null;
  campaignId?: string | null;
  status?: TaskStatus;
}
export const TASK_FIELDS = ['title', 'owner', 'dueDate', 'campaignId', 'status'] as const;

export async function updateTask(args: { id: number; changes: TaskChanges; actor?: string }): Promise<EditResult<Task, Task>> {
  if (!isObject(args)) throw new ValidationError('updateTask needs { id, changes }.');
  const id = int(args.id, 'id', 1, 2_000_000_000);
  const changes = pickChanges(args.changes, TASK_FIELDS);
  const clean: Record<string, unknown> = {};
  if ('title' in changes) clean.title = text(changes.title, 'title', 200, true);
  if ('owner' in changes) clean.owner = text(changes.owner, 'owner', 80);
  if ('dueDate' in changes) clean.due_date = day(changes.dueDate, 'dueDate');
  if ('status' in changes) clean.status = oneOf(changes.status, 'status', TASK_STATUSES);
  return write(args.actor, async (db) => {
    const before = (await db.query(TASK_SELECT, [id])).rows[0] as Task | undefined;
    if (!before) throw new ValidationError(`No task with id ${id}.`, 'id');
    if ('campaignId' in changes) clean.campaign_id = changes.campaignId == null || changes.campaignId === '' ? null : await liveCampaignId(db, changes.campaignId);
    const cols = Object.keys(clean);
    await db.query(`update app.tasks set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1`, [id, ...cols.map((c) => clean[c])]);
    const after = (await db.query(TASK_SELECT, [id])).rows[0] as Task;
    return { action: 'update', entity: 'task', entityId: String(id), before, after };
  });
}

// ------------------------------------------------------------------------------------------------ reopen a stopped channel

export interface ReopenState {
  campaignId: string;
  campaignName: string;
  asOf: string;
  status: string;
  latched: boolean;
  firedOn: string | null;
  reopenedOn: string | null;
  reason?: string | null;
}

const STATUS_SELECT = `select campaign_id as "campaignId", campaign_name as "campaignName", sem.as_of()::text as "asOf", status, latched,
  fired_on as "firedOn", reopened_on as "reopenedOn" from sem.stop_rule_status where campaign_id = $1`;

/**
 * Reopen a channel the stop rule has stopped, in the Working copy, as of the date being viewed.
 * From then on the channel shows the band of its latest reading; it stops again only after two further
 * Sunday readings in a row over the stop line, both after the reopening date. Snapshots earlier than
 * the reopening date still show it stopped.
 */
export async function reopenChannel(args: { campaignId: string; asOf: string; reason?: string | null; actor?: string }): Promise<EditResult<ReopenState, ReopenState>> {
  if (!isObject(args)) throw new ValidationError('reopenChannel needs { campaignId, asOf, reason? }.');
  if (!isValidDate(args.asOf)) throw new ValidationError('asOf must be the date being viewed (YYYY-MM-DD).', 'asOf');
  const reason = text(args.reason, 'reason', 500);
  return write(
    args.actor,
    async (db) => {
      const id = await liveCampaignId(db, args.campaignId);
      const before = (await db.query(STATUS_SELECT, [id])).rows[0] as ReopenState;
      if (!before.latched) throw new ValidationError(`${before.campaignName} is not stopped as of ${args.asOf}; there is nothing to reopen.`, 'campaignId');
      await db.query('insert into app.channel_reopen (campaign_id, as_of_date, reason) values ($1, $2, $3)', [id, args.asOf, reason]);
      const after = { ...((await db.query(STATUS_SELECT, [id])).rows[0] as ReopenState), reason };
      return { action: 'reopen', entity: 'channel_reopen', entityId: id, before, after };
    },
    { asOf: args.asOf },
  );
}

// ------------------------------------------------------------------------------------------------ reset

export interface ResetSummary {
  rowsCopied: number;
  editsDiscarded: number;
  reopeningsCleared: number;
}

/**
 * Reset the Working copy to the Original, in one transaction: delete the live rows, copy the Original again, put
 * assumptions and campaign planning fields back to their defaults and clear reopenings. Tasks and the audit log survive.
 */
export async function resetLive(args: { actor?: string } = {}): Promise<EditResult<ResetSummary, { editsSinceReset: number }>> {
  return write(
    args?.actor,
    async (db) => {
      const edits = Number(
        (await db.query(
          `select count(*) n from app.audit_log a where a.entity in ('daily_row', 'target', 'campaign_meta', 'assumption', 'channel_reopen')
             and a.at > coalesce((select value::timestamptz from app.meta where key = 'last_reset_at'), '-infinity')`,
        )).rows[0].n,
      );
      const copied = Number((await db.query('select app.copy_original_to_live() as n')).rows[0].n);
      await db.query('select app.reset_campaign_meta()');
      const reopened = (await db.query('delete from app.channel_reopen')).rowCount ?? 0;
      await db.query('update app.assumptions set value = default_value, value_text = default_value_text, updated_at = now() where value is distinct from default_value or value_text is distinct from default_value_text');
      await db.query(`insert into app.meta (key, value) values ('last_reset_at', clock_timestamp()::text) on conflict (key) do update set value = excluded.value`);
      return { action: 'reset', entity: 'workspace', entityId: 'live', before: { editsSinceReset: edits }, after: { rowsCopied: copied, editsDiscarded: edits, reopeningsCleared: reopened } };
    },
    { skipLimit: true },
  );
}
