// Usher's tools: typed, validated wrappers over lib/metrics.ts and lib/edits.ts. Each returns { data, facts, meta }.
// The same tools serve the instant answers and the AI wording; nothing here writes to the database.
import * as M from '../metrics.ts';
import { ValidationError } from '../db.ts';
import type { Scope } from '../db.ts';
import type { ChangePayload, EvidenceSnapshot, Fact, FactKind, FactUnit, Proposal, TaskProposalPayload, ToolMeta, ToolResult } from './types.ts';
import { longDate, show } from './format.ts';
import { DATA_DICTIONARY, KNOWN_GAPS, findGap } from './gaps.ts';

/** Per-turn state: every fact produced so far (operands for calculate) and the numbers the user typed. */
export class ToolContext {
  facts = new Map<string, Fact>();
  userNumbers: number[];
  question: string;
  calls: ToolResult[] = [];
  private seq = 0;
  constructor(question = '', userNumbers: number[] = []) {
    this.question = question;
    this.userNumbers = userNumbers;
  }
  next(prefix: string): string {
    this.seq += 1;
    return `${prefix}${this.seq}`;
  }
  add(r: ToolResult): void {
    for (const f of r.facts) this.facts.set(f.id, f);
    this.calls.push(r);
  }
}

type Schema = { type: 'object'; properties: Record<string, Record<string, unknown>>; required?: string[] };

export interface ToolDef {
  name: string;
  description: string;
  parameters: Schema;
  run: (scope: Scope, args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;
}

function metaOf(tool: string, args: Record<string, unknown>, m: M.Meta): ToolMeta {
  return { tool, args, workspace: m.workspace, asOf: m.asOf, dataVersion: m.dataVersion, rowCounts: m.rowCounts, filters: m.filters };
}

/** Fact builder bound to one tool call. */
function maker(tool: string, m: M.Meta, extraFilters: string[] = []) {
  const facts: Fact[] = [];
  const filters = [...extraFilters];
  const add = (id: string, label: string, value: number | string | null | undefined, unit: FactUnit, kind: FactKind = 'data', extra: Partial<Fact> = {}): void => {
    if (value === undefined) return;
    facts.push({ id, label, value: value ?? null, unit, kind, source: tool, filters, asOf: m.asOf, workspace: m.workspace, ...extra });
  };
  return { facts, add };
}

function validate(def: ToolDef, raw: unknown): Record<string, unknown> {
  const args = raw == null ? {} : raw;
  if (typeof args !== 'object' || Array.isArray(args)) throw new ValidationError(`${def.name} needs an object of arguments.`);
  const out: Record<string, unknown> = {};
  const props = def.parameters.properties;
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    const p = props[k];
    if (!p) throw new ValidationError(`${def.name} does not take "${k}". It takes: ${Object.keys(props).join(', ') || 'no arguments'}.`, k);
    if (v === null || v === undefined || v === '') continue;
    const t = p.type as string;
    if (t === 'string' && typeof v !== 'string') throw new ValidationError(`"${k}" must be text.`, k);
    if ((t === 'number' || t === 'integer') && (typeof v !== 'number' || !Number.isFinite(v))) throw new ValidationError(`"${k}" must be a number.`, k);
    if (t === 'integer' && !Number.isInteger(v)) throw new ValidationError(`"${k}" must be a whole number.`, k);
    if (t === 'boolean' && typeof v !== 'boolean') throw new ValidationError(`"${k}" must be true or false.`, k);
    if (t === 'array' && !Array.isArray(v)) throw new ValidationError(`"${k}" must be a list.`, k);
    if (t === 'object' && (typeof v !== 'object' || Array.isArray(v))) throw new ValidationError(`"${k}" must be an object.`, k);
    if (Array.isArray(p.enum) && !(p.enum as unknown[]).includes(v)) throw new ValidationError(`"${k}" must be one of: ${(p.enum as unknown[]).join(', ')}.`, k);
    if (p.format === 'date' && !(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v))) throw new ValidationError(`"${k}" must be a date written YYYY-MM-DD.`, k);
    out[k] = v;
  }
  for (const r of def.parameters.required ?? []) if (out[r] === undefined) throw new ValidationError(`${def.name} needs "${r}".`, r);
  return out;
}

const campaignParam = { type: 'string', description: 'Campaign id (C01..C07) or its exact name. Omit for all campaigns.' };
const dateParam = (d: string) => ({ type: 'string', format: 'date', description: d });

const FUNNEL_FIELDS: [keyof M.Funnel, string, FactUnit, FactKind, number?][] = [
  ['identifiedPeople', 'Identified external people', 'count', 'data'],
  ['registrations', 'Registrations (external, repeats removed)', 'count', 'data'],
  ['confirmed', 'Confirmed registrations', 'count', 'data'],
  ['cancelled', 'Cancelled registrations', 'count', 'data'],
  ['waitlisted', 'Waitlisted registrations', 'count', 'data'],
  ['interested', 'Registrations still only interested', 'count', 'data'],
  ['verifiedAttendees', 'Verified attendees (distinct external people admitted and verified)', 'count', 'data'],
  ['attendeesRegistered', 'Attendees who had registered', 'count', 'data'],
  ['attendeesWalkin', 'Walk-in attendees (no registration)', 'count', 'data'],
  ['personDays', 'Attendee days', 'count', 'data'],
  ['impressions', 'Impressions', 'count', 'data'],
  ['clicks', 'Clicks', 'count', 'data'],
  ['reportedReach', 'Reported reach (summed over days; not unique people)', 'count', 'data'],
  ['sessions', 'Landing-page sessions', 'count', 'data'],
  ['regStarts', 'Registration starts', 'count', 'data'],
  ['spend', 'Net marketing spend', 'inr', 'data'],
  ['goalPeople', 'Identified-people goal in force', 'count', 'target'],
  ['goalRegs', 'Registration goal in force', 'count', 'target'],
  ['goalVisitors', 'Visitor goal in force', 'count', 'target'],
  ['budget', 'Approved budget in force', 'inr', 'target'],
  ['planShowRate', 'Planned show-up rate (visitor goal / registration goal)', 'share', 'target', 2],
  ['ctr', 'Click-through rate (clicks / impressions)', 'share', 'data', 2],
  ['sessionToStart', 'Sessions that start a registration', 'share', 'data'],
  ['startToRegistration', 'Registration starts that become registrations', 'share', 'data'],
  ['confirmRate', 'Confirmed / registrations', 'share', 'data'],
  ['showRate', 'Show-up rate (registered attendees / registrations)', 'share', 'data', 2],
  ['showRateConfirmed', 'Show-up rate of confirmed registrations', 'share', 'data'],
  ['costPerRegistration', 'Cost per registration', 'inr_per_unit', 'data'],
  ['costPerVerifiedAttendee', 'Cost per verified attendee (spend / all verified attendees, walk-ins included)', 'inr_per_unit', 'data'],
  ['costPerAttributedAttendee', 'Cost per campaign-attributed attendee (spend / attendees who had registered)', 'inr_per_unit', 'data'],
  ['budgetRemaining', 'Budget remaining', 'inr', 'target'],
  ['budgetUsedShare', 'Share of budget used', 'share', 'target'],
  ['peopleAttainment', 'Identified people against goal', 'share', 'target'],
  ['registrationAttainment', 'Registrations against goal', 'share', 'target'],
  ['visitorAttainment', 'Verified attendees against the visitor goal', 'share', 'target'],
  ['projectedAttendees', 'Projected attendees (registrations to date x planned show-up rate)', 'count', 'target'],
  ['projectedAttainment', 'Projected attendees against the visitor goal', 'share', 'target'],
];

const CAMPAIGN_FIELDS: [keyof M.CampaignMetrics, string, FactUnit, FactKind, number?][] = [
  ['spend', 'net spend', 'inr', 'data'],
  ['impressions', 'impressions', 'count', 'data'],
  ['clicks', 'clicks', 'count', 'data'],
  ['reportedReach', 'reported reach (summed over days)', 'count', 'data'],
  ['sessions', 'landing-page sessions', 'count', 'data'],
  ['regStarts', 'registration starts', 'count', 'data'],
  ['people', 'identified people', 'count', 'data'],
  ['regs', 'registrations', 'count', 'data'],
  ['confirmed', 'confirmed registrations', 'count', 'data'],
  ['cancelled', 'cancelled registrations', 'count', 'data'],
  ['waitlisted', 'waitlisted registrations', 'count', 'data'],
  ['interested', 'registrations still only interested', 'count', 'data'],
  ['attended', 'registrants who attended', 'count', 'data'],
  ['ctr', 'click-through rate', 'share', 'data', 2],
  ['sessionToStart', 'sessions that start a registration', 'share', 'data'],
  ['startToRegistration', 'starts that become registrations', 'share', 'data'],
  ['confirmRate', 'confirm rate', 'share', 'data'],
  ['cancelRate', 'cancel rate', 'share', 'data'],
  ['showRate', 'show-up rate (attended / registrations)', 'share', 'data'],
  ['showRateConfirmed', 'show-up rate of confirmed', 'share', 'data'],
  ['brochureRate', 'share of registrants who downloaded the brochure', 'share', 'data'],
  ['costPerRegistration', 'cost per registration', 'inr_per_unit', 'data'],
  ['costPerAttendee', 'cost per attendee (spend / registrants who attended)', 'inr_per_unit', 'data'],
  ['expectedAttendees', 'expected attendees (registrations x planned show-up rate)', 'count', 'target'],
  ['costPerExpectedAttendee', 'cost per expected attendee (spend / (registrations x planned show-up rate))', 'inr_per_unit', 'target'],
  ['plannedBudgetInr', 'planned budget', 'inr', 'target'],
];

const UNIT_OF: Record<M.Unit, FactUnit> = { count: 'count', inr: 'inr', share: 'share', inr_per_unit: 'inr_per_unit' };

// ---------- calculate: a tiny arithmetic evaluator; the model never does arithmetic ----------
type Tok = { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string };
function tokenize(expr: string): Tok[] {
  const out: Tok[] = [];
  const re = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|([-+*/()]))/y;
  let i = 0;
  while (i < expr.length) {
    re.lastIndex = i;
    const m = re.exec(expr);
    if (!m) {
      if (/^\s*$/.test(expr.slice(i))) break;
      throw new ValidationError(`calculate cannot read "${expr.slice(i, i + 12)}". Use numbers, variable names, + - * / and brackets.`, 'expression');
    }
    if (m[1] !== undefined) out.push({ t: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ t: 'id', v: m[2] });
    else out.push({ t: 'op', v: m[3] });
    i = re.lastIndex;
  }
  return out;
}

export function evaluate(expr: string, vars: Record<string, number>, onLiteral?: (n: number) => void): number {
  const toks = tokenize(expr);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek()?.t === 'op' && peek().v === v;
  const primary = (): number => {
    const k = toks[p++];
    if (!k) throw new ValidationError('The expression ends too early.', 'expression');
    if (k.t === 'num') { onLiteral?.(k.v); return k.v; }
    if (k.t === 'id') {
      if (!(k.v in vars)) throw new ValidationError(`"${k.v}" is not a declared variable.`, 'variables');
      return vars[k.v];
    }
    if (k.v === '(') { const v = sum(); if (!isOp(')')) throw new ValidationError('A bracket is not closed.', 'expression'); p++; return v; }
    if (k.v === '-') return -primary();
    throw new ValidationError(`Unexpected "${k.v}" in the expression.`, 'expression');
  };
  const product = (): number => {
    let v = primary();
    while (isOp('*') || isOp('/')) {
      const op = toks[p++].v;
      const r = primary();
      if (op === '/' && r === 0) throw new ValidationError('The expression divides by zero.', 'expression');
      v = op === '*' ? v * r : v / r;
    }
    return v;
  };
  const sum = (): number => {
    let v = product();
    while (isOp('+') || isOp('-')) { const op = toks[p++].v; const r = product(); v = op === '+' ? v + r : v - r; }
    return v;
  };
  const v = sum();
  if (p < toks.length) throw new ValidationError('The expression has something left over at the end.', 'expression');
  if (!Number.isFinite(v)) throw new ValidationError('The expression does not give a finite number.', 'expression');
  return v;
}

function snapshotFacts(facts: Fact[]): EvidenceSnapshot['facts'] {
  return facts.slice(0, 40).map((f) => ({ id: f.id, label: f.label, value: f.value, unit: f.unit, kind: f.kind, shown: show(f) }));
}

export function makeSnapshot(scope: Scope, dataVersion: number, question: string, facts: Fact[] | EvidenceSnapshot['facts']): EvidenceSnapshot {
  const list = (facts as Fact[]).map((f) => ('shown' in f ? (f as unknown as EvidenceSnapshot['facts'][number]) : snapshotFacts([f])[0]));
  return { asOf: scope.asOf, workspace: scope.workspace, dataVersion, question: question.slice(0, 300), facts: list.slice(0, 40) };
}

export const ASSUMPTION_KEYS_NUMERIC = ['window_days', 'min_window_regs', 'scale_line', 'stop_line', 'release_line_wk3', 'release_line_wk4', 'release_line_wk5', 'release_line_wk6', 'pace_wk4', 'pace_wk6', 'plan_budget_inr', 'plan_base_budget_inr', 'plan_base_attendees', 'plan_base_registrations', 'plan_stretch_attendees', 'plan_walkins', 'plan_tranche_cost_per_attendee', 'plan_tranche_cost_low', 'plan_tranche_cost_mid', 'plan_tranche_cost_high'];
const CAMPAIGN_STATUS = ['planned', 'active', 'paused', 'stopped', 'done'];
const DECISION_TAG = ['none', 'scale', 'change', 'stop'];

/** Shape check shared by propose_change and the confirm endpoint. Throws ValidationError. */
export function validateChangePayload(p: unknown): ChangePayload {
  if (!p || typeof p !== 'object') throw new ValidationError('A change needs a payload.');
  const x = p as Record<string, unknown>;
  switch (x.kind) {
    case 'set_assumption': {
      if (typeof x.key !== 'string' || !ASSUMPTION_KEYS_NUMERIC.includes(x.key)) throw new ValidationError(`Usher can change these settings only: ${ASSUMPTION_KEYS_NUMERIC.join(', ')}.`, 'key');
      if (typeof x.value !== 'number' || !Number.isFinite(x.value)) throw new ValidationError('The new value must be a number.', 'value');
      return { kind: 'set_assumption', key: x.key, value: x.value, ...(typeof x.label === 'string' ? { label: x.label.slice(0, 120) } : {}) };
    }
    case 'campaign_meta': {
      if (typeof x.campaignId !== 'string') throw new ValidationError('A campaign is needed.', 'campaignId');
      const c = (x.changes ?? {}) as Record<string, unknown>;
      const changes: Record<string, unknown> = {};
      if (c.status !== undefined) { if (!CAMPAIGN_STATUS.includes(c.status as string)) throw new ValidationError(`status must be one of: ${CAMPAIGN_STATUS.join(', ')}.`, 'status'); changes.status = c.status; }
      if (c.decisionTag !== undefined) { if (!DECISION_TAG.includes(c.decisionTag as string)) throw new ValidationError(`decisionTag must be one of: ${DECISION_TAG.join(', ')}.`, 'decisionTag'); changes.decisionTag = c.decisionTag; }
      if (c.owner !== undefined) { if (typeof c.owner !== 'string') throw new ValidationError('owner must be text.', 'owner'); changes.owner = c.owner; }
      if (c.plannedBudgetInr !== undefined) { if (typeof c.plannedBudgetInr !== 'number' || c.plannedBudgetInr < 0) throw new ValidationError('plannedBudgetInr must be a number of rupees.', 'plannedBudgetInr'); changes.plannedBudgetInr = c.plannedBudgetInr; }
      if (c.notes !== undefined) { if (typeof c.notes !== 'string') throw new ValidationError('notes must be text.', 'notes'); changes.notes = c.notes; }
      if (!Object.keys(changes).length) throw new ValidationError('Nothing to change: give status, decisionTag, owner, plannedBudgetInr or notes.', 'changes');
      return { kind: 'campaign_meta', campaignId: x.campaignId, ...(typeof x.campaignName === 'string' ? { campaignName: x.campaignName.slice(0, 80) } : {}), changes };
    }
    case 'reopen_channel': {
      if (typeof x.campaignId !== 'string') throw new ValidationError('A campaign is needed.', 'campaignId');
      if (typeof x.asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x.asOf)) throw new ValidationError('A date is needed.', 'asOf');
      return { kind: 'reopen_channel', campaignId: x.campaignId, ...(typeof x.campaignName === 'string' ? { campaignName: x.campaignName.slice(0, 80) } : {}), asOf: x.asOf, reason: typeof x.reason === 'string' ? x.reason.slice(0, 200) : null };
    }
    case 'update_task': {
      if (typeof x.id !== 'number' || !Number.isInteger(x.id)) throw new ValidationError('A task number is needed.', 'id');
      const c = (x.changes ?? {}) as Record<string, unknown>;
      const changes: Record<string, unknown> = {};
      for (const k of ['title', 'owner', 'dueDate', 'campaignId', 'status']) if (c[k] !== undefined) changes[k] = c[k];
      if (!Object.keys(changes).length) throw new ValidationError('Nothing to change on the task.', 'changes');
      return { kind: 'update_task', id: x.id, changes };
    }
    default:
      throw new ValidationError('Unknown kind of change. Usher can propose: set_assumption, campaign_meta, reopen_channel, update_task.', 'kind');
  }
}

export function validateTaskPayload(p: unknown): TaskProposalPayload {
  if (!p || typeof p !== 'object') throw new ValidationError('A task needs a payload.');
  const x = p as Record<string, unknown>;
  if (typeof x.title !== 'string' || !x.title.trim()) throw new ValidationError('A task needs a title.', 'title');
  if (x.title.length > 200) throw new ValidationError('The title is too long (200 characters at most).', 'title');
  if (x.owner != null && (typeof x.owner !== 'string' || x.owner.length > 80)) throw new ValidationError('owner must be a short text.', 'owner');
  if (x.dueDate != null && !(typeof x.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.dueDate))) throw new ValidationError('dueDate must be a date written YYYY-MM-DD.', 'dueDate');
  if (x.campaignId != null && typeof x.campaignId !== 'string') throw new ValidationError('campaignId must be text.', 'campaignId');
  return { title: x.title.trim(), owner: (x.owner as string | null) ?? null, dueDate: (x.dueDate as string | null) ?? null, campaignId: (x.campaignId as string | null) || null, campaignName: typeof x.campaignName === 'string' ? x.campaignName : null };
}

function evidenceFromIds(ctx: ToolContext, ids: unknown): Fact[] {
  if (!Array.isArray(ids)) return [];
  const out: Fact[] = [];
  for (const id of ids) {
    const f = typeof id === 'string' ? ctx.facts.get(id) : undefined;
    if (!f) throw new ValidationError(`Evidence "${String(id)}" is not a fact from this conversation turn.`, 'evidence_fact_ids');
    out.push(f);
  }
  return out;
}

export const TOOLS: ToolDef[] = [
  {
    name: 'get_funnel',
    description: 'Whole-season funnel as of the date: identified people, registrations by status, verified attendees (registered and walk-in), anonymous platform counts, spend, conversion rates, both cost-per-attendee definitions, and goals in force.',
    parameters: { type: 'object', properties: {} },
    async run(scope, args) {
      const r = await M.getFunnel(scope);
      const k = maker('get_funnel', r.meta);
      for (const [key, label, unit, kind, decimals] of FUNNEL_FIELDS) k.add(`funnel.${key}`, label, r.funnel[key] as number | null, unit, kind, decimals != null ? { decimals } : {});
      return { data: r.funnel, facts: k.facts, meta: metaOf('get_funnel', args, r.meta) };
    },
  },
  {
    name: 'get_targets_and_pace',
    description: 'Goals and budget in force on the date (targets version), actuals against them, budget used and remaining, and projected attendees = registrations to date x planned show-up rate. Lists every targets version that had taken effect.',
    parameters: { type: 'object', properties: {} },
    async run(scope, args) {
      const r = await M.getTargetsAndPace(scope);
      const k = maker('get_targets_and_pace', r.meta);
      const v = r.inForce;
      k.add('targets.version', 'Targets version in force', v?.targetVersion ?? null, 'text', 'target');
      k.add('targets.effectiveDay', 'In force since', v?.effectiveDay ?? null, 'date', 'target');
      k.add('targets.goalVisitors', 'Visitor goal in force', v?.goalVisitors ?? null, 'count', 'target');
      k.add('targets.goalRegs', 'Registration goal in force', v?.goalRegs ?? null, 'count', 'target');
      k.add('targets.goalPeople', 'Identified-people goal in force', v?.goalPeople ?? null, 'count', 'target');
      k.add('targets.budget', 'Approved budget in force', r.budget.budgetInr, 'inr', 'target');
      k.add('targets.planShowRate', 'Planned show-up rate (visitor goal / registration goal)', v?.planShowRate ?? null, 'share', 'target', { decimals: 2 });
      k.add('targets.spend', 'Net spend to date', r.budget.spendInr, 'inr', 'data');
      k.add('targets.remaining', 'Budget remaining (budget less net spend)', r.budget.remainingInr, 'inr', 'target');
      k.add('targets.usedShare', 'Share of budget used', r.budget.usedShare, 'share', 'target');
      k.add('targets.identifiedPeople', 'Identified external people to date', r.actuals.identifiedPeople, 'count', 'data');
      k.add('targets.registrations', 'Registrations to date', r.actuals.registrations, 'count', 'data');
      k.add('targets.confirmed', 'Confirmed registrations to date', r.actuals.confirmed, 'count', 'data');
      k.add('targets.verifiedAttendees', 'Verified attendees to date', r.actuals.verifiedAttendees, 'count', 'data');
      k.add('targets.attainment.visitors', 'Verified attendees against the visitor goal', r.attainment.visitors, 'share', 'target');
      k.add('targets.attainment.registrations', 'Registrations against the registration goal', r.attainment.registrations, 'share', 'target');
      k.add('targets.attainment.people', 'Identified people against the goal', r.attainment.people, 'share', 'target');
      k.add('targets.projectedAttendees', 'Projected attendees (registrations to date x planned show-up rate)', r.projection.projectedAttendees, 'count', 'target');
      k.add('targets.projectedAttainment', 'Projected attendees against the visitor goal', r.projection.projectedAttainment, 'share', 'target');
      k.add('targets.event.startDay', 'Event starts', r.event.startDay, 'date', 'data');
      k.add('targets.event.endDay', 'Event ends', r.event.endDay, 'date', 'data');
      k.add('targets.daysToEvent', 'Days to the event', r.event.daysToEvent, 'count', 'data');
      r.versions.forEach((t, i) => {
        k.add(`targets.v${i + 1}.name`, `Targets version ${i + 1}`, t.targetVersion, 'text', 'target');
        k.add(`targets.v${i + 1}.effectiveDay`, `${t.targetVersion}: in force from`, t.effectiveDay, 'date', 'target');
        k.add(`targets.v${i + 1}.goalVisitors`, `${t.targetVersion}: visitor goal`, t.goalVisitors, 'count', 'target');
        k.add(`targets.v${i + 1}.goalRegs`, `${t.targetVersion}: registration goal`, t.goalRegs, 'count', 'target');
        k.add(`targets.v${i + 1}.budget`, `${t.targetVersion}: budget`, t.budget, 'inr', 'target');
      });
      return { data: r, facts: k.facts, meta: metaOf('get_targets_and_pace', args, r.meta) };
    },
  },
  {
    name: 'get_campaign_metrics',
    description: 'One row per campaign (or one campaign): spend, platform counts, registrations by status, registrants who attended, rates, cost per registration, cost per attendee, cost per expected attendee, owner, status, planned budget.',
    parameters: { type: 'object', properties: { campaign: campaignParam } },
    async run(scope, args) {
      const r = await M.getCampaignMetrics(scope, (args.campaign as string) ?? null);
      const k = maker('get_campaign_metrics', r.meta);
      for (const c of r.campaigns) {
        for (const [key, label, unit, kind, decimals] of CAMPAIGN_FIELDS) k.add(`campaign.${c.campaignId}.${key}`, `${c.campaignName}: ${label}`, c[key] as number | null, unit, kind, decimals != null ? { decimals } : {});
        k.add(`campaign.${c.campaignId}.owner`, `${c.campaignName}: owner`, c.owner, 'text', 'data');
        k.add(`campaign.${c.campaignId}.status`, `${c.campaignName}: status set by the team`, c.status, 'text', 'data');
        k.add(`campaign.${c.campaignId}.decisionTag`, `${c.campaignName}: decision tag`, c.decisionTag, 'text', 'data');
      }
      if (!args.campaign) {
        k.add('campaigns.total.spend', 'All campaigns: net spend', r.totals.spend, 'inr');
        k.add('campaigns.total.regs', 'All campaigns: registrations', r.totals.regs, 'count');
        k.add('campaigns.total.attended', 'All campaigns: registrants who attended', r.totals.attended, 'count');
      }
      return { data: r, facts: k.facts, meta: metaOf('get_campaign_metrics', args, r.meta) };
    },
  },
  {
    name: 'compare_campaigns',
    description: 'Ranks campaigns on one measure from the catalogue (for example show_rate, cost_per_attendee, registrations). Gives each value with numerator and denominator, best and worst.',
    parameters: { type: 'object', properties: { campaigns: { type: 'array', items: { type: 'string' }, description: 'Campaign ids or names; omit or empty for all seven.' }, measure: { type: 'string', enum: [...M.MEASURE_KEYS], description: 'Measure key.' } }, required: ['measure'] },
    async run(scope, args) {
      let ids = (args.campaigns as string[] | undefined) ?? [];
      if (!ids.length) ids = (await M.listCampaigns(scope)).campaigns.map((c) => c.campaignId);
      const r = await M.compareCampaigns(scope, ids, args.measure as string);
      const k = maker('compare_campaigns', r.meta);
      const u = UNIT_OF[r.measure.unit];
      for (const row of r.rows) {
        k.add(`compare.${r.measure.key}.${row.campaignId}`, `${row.campaignName}: ${r.measure.label.toLowerCase()}`, row.value, u, r.measure.kind);
        if (row.numerator != null && r.measure.isRatio) k.add(`compare.${r.measure.key}.${row.campaignId}.num`, `${row.campaignName}: numerator of ${r.measure.label.toLowerCase()}`, row.numerator, u === 'share' ? 'count' : u === 'inr_per_unit' ? 'inr' : u, r.measure.kind);
        if (row.denominator != null && r.measure.isRatio) k.add(`compare.${r.measure.key}.${row.campaignId}.den`, `${row.campaignName}: denominator of ${r.measure.label.toLowerCase()}`, row.denominator, 'count', r.measure.kind);
      }
      k.add(`compare.${r.measure.key}.best`, `Best on ${r.measure.label.toLowerCase()}`, r.best?.campaignName ?? null, 'text', r.measure.kind);
      k.add(`compare.${r.measure.key}.worst`, `Worst on ${r.measure.label.toLowerCase()}`, r.worst?.campaignName ?? null, 'text', r.measure.kind);
      return { data: r, facts: k.facts, meta: metaOf('compare_campaigns', args, r.meta) };
    },
  },
  {
    name: 'get_weekly_channel',
    description: 'Per campaign per week (Monday to Sunday): spend, impressions, clicks, sessions, registration starts, registrations, attended to date, cost per registration. Optional campaign and date range.',
    parameters: { type: 'object', properties: { campaign: campaignParam, from: dateParam('First day (inclusive).'), to: dateParam('Last day (inclusive).') } },
    async run(scope, args) {
      const r = await M.getWeeklyChannel(scope, (args.campaign as string) ?? null, (args.from as string) ?? null, (args.to as string) ?? null);
      const k = maker('get_weekly_channel', r.meta);
      const rows = args.campaign ? r.rows : [];
      for (const w of rows) {
        const p = `weekly.${w.campaignId}.${w.weekStart}`;
        const l = `${w.campaignName}, week of ${longDate(w.weekStart)}`;
        k.add(`${p}.spend`, `${l}: spend`, w.spend, 'inr');
        k.add(`${p}.registrations`, `${l}: registrations`, w.registrations, 'count');
        k.add(`${p}.clicks`, `${l}: clicks`, w.clicks, 'count');
        k.add(`${p}.impressions`, `${l}: impressions`, w.impressions, 'count');
        k.add(`${p}.sessions`, `${l}: sessions`, w.sessions, 'count');
        k.add(`${p}.costPerRegistration`, `${l}: cost per registration`, w.costPerRegistration, 'inr_per_unit');
      }
      for (const w of r.totals) {
        const p = `weekly.all.${w.weekStart}`;
        const l = `All campaigns, week of ${longDate(w.weekStart)}`;
        k.add(`${p}.spend`, `${l}: spend`, w.spend, 'inr');
        k.add(`${p}.registrations`, `${l}: registrations`, w.registrations, 'count');
        k.add(`${p}.costPerRegistration`, `${l}: cost per registration`, w.costPerRegistration, 'inr_per_unit');
      }
      return { data: r, facts: k.facts, meta: metaOf('get_weekly_channel', args, r.meta) };
    },
  },
  {
    name: 'get_stop_rule',
    description: 'Stop rule per channel: weekly Sunday readings of cost per expected attendee over the last 4 weeks, the scale and stop lines, status (stopped stays stopped until someone reopens it), the date it fired, money spent after that date. A stop needs two Sundays in a row over the stop line.',
    parameters: { type: 'object', properties: { campaign: campaignParam } },
    async run(scope, args) {
      const r = await M.getStopRule(scope, (args.campaign as string) ?? null);
      const k = maker('get_stop_rule', r.meta);
      k.add('stop.line.stop', 'Stop line (cost per expected attendee)', r.lines.stopLine, 'inr_per_unit', 'assumption');
      k.add('stop.line.scale', 'Scale line (cost per expected attendee)', r.lines.scaleLine, 'inr_per_unit', 'assumption');
      k.add('stop.minWindowRegs', 'Fewest registrations in the window for a reading to count', r.lines.minWindowRegs, 'count', 'assumption');
      k.add('stop.windowDays', 'Reading window in days', r.lines.windowDays, 'count', 'assumption');
      for (const s of r.status) {
        const p = `stop.${s.campaignId}`;
        const n = s.campaignName;
        k.add(`${p}.status`, `${n}: stop-rule status`, s.latched ? 'stopped' : s.status === 'stop' ? 'not stopped (latest reading over the stop line)' : s.status === 'no reading' ? 'no reading yet' : `not stopped (${s.status} band)`, 'text', 'data');
        k.add(`${p}.firedOn`, `${n}: stopped on`, s.latched ? s.firedOn : null, 'date', 'data');
        k.add(`${p}.reopenedOn`, `${n}: reopened on`, s.reopenedOn, 'date', 'data');
        k.add(`${p}.lastReading`, `${n}: latest weekly reading`, s.lastReading, 'inr_per_unit', 'target');
        k.add(`${p}.lastReadingDate`, `${n}: date of latest weekly reading`, s.lastReadingDate, 'date', 'data');
        k.add(`${p}.todayValue`, `${n}: cost per expected attendee over the last 4 weeks to the date viewed`, s.todayValue, 'inr_per_unit', 'target');
        k.add(`${p}.unspentAfterFire`, `${n}: net spend dated after the stop, through the latest data (hindsight)`, s.latched ? s.unspentAfterFire : null, 'inr', 'data');
        k.add(`${p}.spentAfterFireToAsOf`, `${n}: net spend dated after the stop, up to the date viewed`, s.latched ? s.spentAfterFireToAsOf : null, 'inr', 'data');
      }
      for (const x of r.readings) {
        if (!x.isValid || x.reading == null) continue;
        k.add(`stop.${x.campaignId}.reading.${x.sunday}`, `${x.campaignName}: weekly reading on ${longDate(x.sunday)}`, x.reading, 'inr_per_unit', 'target');
      }
      if (!args.campaign) k.add('stop.totalUnspentAfterFire', 'All stopped channels: net spend dated after their stop dates, through the latest data (hindsight)', r.totalUnspentAfterFire, 'inr', 'data');
      return { data: r, facts: k.facts, meta: metaOf('get_stop_rule', args, r.meta) };
    },
  },
  {
    name: 'get_release_test',
    description: 'Release test for the second half of the budget: at the Sunday close of season weeks 4 and 6, pooled relationship-channel cost per registration (this Sunday and the one before) against fixed lines, and cumulative registrations against the pace needed. Status per checkpoint: pending, released, not released.',
    parameters: { type: 'object', properties: {} },
    async run(scope, args) {
      const r = await M.getReleaseTest(scope);
      const k = maker('get_release_test', r.meta);
      for (const c of r.checkpoints) {
        const p = `release.wk${c.checkpointWeek}`;
        const l = `Week-${c.checkpointWeek} checkpoint`;
        k.add(`${p}.week`, `${l}: season week`, c.checkpointWeek, 'count', 'assumption');
        k.add(`${p}.status`, `${l}: status`, c.status, 'text', 'assumption');
        k.add(`${p}.sunday`, `${l}: Sunday`, c.checkpointSunday, 'date', 'data');
        k.add(`${p}.prevSunday`, `${l}: Sunday before`, c.prevSunday, 'date', 'data');
        k.add(`${p}.prevReading`, `${l}: pooled cost per registration on the Sunday before`, c.prevReading, 'inr_per_unit', 'data', { decimals: 1 });
        k.add(`${p}.prevLine`, `${l}: line for the Sunday before`, c.prevLine, 'inr_per_unit', 'assumption');
        k.add(`${p}.reading`, `${l}: pooled cost per registration on the checkpoint Sunday`, c.reading, 'inr_per_unit', 'data', { decimals: 1 });
        k.add(`${p}.line`, `${l}: line for the checkpoint Sunday`, c.line, 'inr_per_unit', 'assumption');
        k.add(`${p}.cumRegs`, `${l}: registrations to that Sunday`, c.cumRegs, 'count', 'data');
        k.add(`${p}.regGoal`, `${l}: registration goal in force that Sunday`, c.regGoal, 'count', 'target');
        k.add(`${p}.paceShare`, `${l}: share of the registration goal reached`, c.paceShare, 'share', 'target');
        k.add(`${p}.paceNeededShare`, `${l}: share of the registration goal needed`, c.paceNeededShare, 'share', 'assumption', { decimals: 0 });
        k.add(`${p}.paceNeededRegs`, `${l}: registrations needed by that Sunday`, c.paceNeededRegs, 'count', 'assumption');
        k.add(`${p}.costOk`, `${l}: cost condition met`, c.costOk == null ? null : c.costOk ? 'yes' : 'no', 'text', 'assumption');
        k.add(`${p}.paceOk`, `${l}: pace condition met`, c.paceOk == null ? null : c.paceOk ? 'yes' : 'no', 'text', 'assumption');
      }
      return { data: r, facts: k.facts, meta: metaOf('get_release_test', args, r.meta) };
    },
  },
  {
    name: 'get_leak_ledger',
    description: 'Where registrants who did not attend were lost, per channel and in total: confirmed no-shows (of which reached the gate and were denied or left pending / unverified), cancelled, waitlisted, still only interested.',
    parameters: { type: 'object', properties: {} },
    async run(scope, args) {
      const r = await M.getLeakLedger(scope);
      const k = maker('get_leak_ledger', r.meta);
      const put = (p: string, n: string, x: M.LeakLedgerRow) => {
        k.add(`${p}.registrations`, `${n}: registrations`, x.registrations, 'count');
        k.add(`${p}.attended`, `${n}: registrants who attended`, x.attended, 'count');
        k.add(`${p}.notAttended`, `${n}: registrants who did not attend`, x.notAttended, 'count');
        k.add(`${p}.confirmedNoShow`, `${n}: confirmed but did not attend`, x.confirmedNoShow, 'count');
        k.add(`${p}.confirmedNeverAtGate`, `${n}: confirmed, never came to the gate`, x.confirmedNeverAtGate, 'count');
        k.add(`${p}.confirmedAtGate`, `${n}: confirmed, reached the gate, not admitted`, x.confirmedAtGate, 'count');
        k.add(`${p}.gateDenied`, `${n}: denied at the gate`, x.gateDenied, 'count');
        k.add(`${p}.gatePendingUnverified`, `${n}: left pending or unverified at the gate`, x.gatePendingUnverified, 'count');
        k.add(`${p}.cancelled`, `${n}: cancelled`, x.cancelled, 'count');
        k.add(`${p}.waitlisted`, `${n}: still waitlisted`, x.waitlisted, 'count');
        k.add(`${p}.interested`, `${n}: still only interested`, x.interested, 'count');
      };
      put('leak.total', 'All channels', r.total);
      for (const x of r.rows) if (x.campaignId) put(`leak.${x.campaignId}`, x.campaignName, x);
      k.add('leak.eventStarted', 'Event has started by the date viewed', r.eventStarted ? 'yes' : 'no', 'text');
      return { data: r, facts: k.facts, meta: metaOf('get_leak_ledger', args, r.meta) };
    },
  },
  {
    name: 'get_exclusions',
    description: 'Data-quality counts: what each cleaning rule removed (repeated import rows, internal / staff / test people, denied and unverified check-ins) and the raw row counts per table. Use to explain the correct count against naive counts.',
    parameters: { type: 'object', properties: {} },
    async run(scope, args) {
      const r = await M.getExclusions(scope);
      const k = maker('get_exclusions', r.meta);
      for (const x of r.rows) k.add(`excl.${x.ruleKey}`, x.rule, x.n, 'count');
      for (const [t, n] of Object.entries(r.rawRows)) k.add(`raw.${t}`, `Raw rows in ${t} (whole table, any date)`, n, 'count');
      return { data: r, facts: k.facts, meta: metaOf('get_exclusions', args, r.meta) };
    },
  },
  {
    name: 'get_assumptions',
    description: 'The editable assumptions table: stop and scale lines, reading window, release lines, pace shares, plan budget and ladder inputs, each labelled data, target, assumption or benchmark.',
    parameters: { type: 'object', properties: {} },
    async run(scope, args) {
      const r = await M.getAssumptions(scope);
      const k = maker('get_assumptions', r.meta);
      for (const a of r.assumptions) {
        const unit: FactUnit = a.valueText != null && a.value == null ? (a.unit === 'date' ? 'date' : 'text') : /INR per/.test(a.unit ?? '') ? 'inr_per_unit' : a.unit === 'INR' ? 'inr' : /share/.test(a.unit ?? '') ? 'share' : 'count';
        k.add(`assumption.${a.key}`, a.label + (a.isEdited ? ' (edited in the Working copy)' : ''), a.value ?? a.valueText, unit, a.kind === 'data' ? 'data' : a.kind === 'target' ? 'target' : 'assumption', unit === 'share' ? { decimals: 0 } : {});
      }
      return { data: r, facts: k.facts, meta: metaOf('get_assumptions', args, r.meta) };
    },
  },
  {
    name: 'query_measure',
    description: 'Generic query: one measure from the catalogue, optionally split by one dimension, filtered, within a date range. Measures: ' + M.MEASURE_KEYS.join(', ') + '. Dimensions: ' + M.DIMENSIONS.join(', ') + '. Each measure accepts only some dimensions and filters; an invalid one returns an error naming the allowed values.',
    parameters: {
      type: 'object',
      properties: {
        measure: { type: 'string', enum: [...M.MEASURE_KEYS], description: 'Measure key.' },
        dimension: { type: 'string', enum: [...M.DIMENSIONS], description: 'Split by this dimension (default none).' },
        campaign: campaignParam,
        status: { type: 'string', enum: [...M.FILTER_VALUES.status], description: 'Registration status filter.' },
        event_type: { type: 'string', enum: [...M.FILTER_VALUES.eventType], description: 'Interaction type filter.' },
        result: { type: 'string', enum: [...M.FILTER_VALUES.result], description: 'Check-in result filter.' },
        platform: { type: 'string', enum: [...M.FILTER_VALUES.platform], description: 'Platform filter.' },
        first_touch_source: { type: 'string', enum: [...M.FILTER_VALUES.firstTouchSource], description: 'First-touch source filter.' },
        from: dateParam('First day (inclusive).'),
        to: dateParam('Last day (inclusive).'),
      },
      required: ['measure'],
    },
    async run(scope, args, ctx) {
      const filters: M.MeasureFilters = {};
      if (args.campaign) filters.campaignId = args.campaign as string;
      if (args.status) filters.status = args.status as string;
      if (args.event_type) filters.eventType = args.event_type as string;
      if (args.result) filters.result = args.result as string;
      if (args.platform) filters.platform = args.platform as string;
      if (args.first_touch_source) filters.firstTouchSource = args.first_touch_source as string;
      const r = await M.queryMeasure(scope, { measure: args.measure as string, dimension: (args.dimension as M.Dimension) ?? null, filters, from: (args.from as string) ?? null, to: (args.to as string) ?? null });
      const k = maker('query_measure', r.meta);
      const p = ctx.next('q');
      const u = UNIT_OF[r.measure.unit];
      const numUnit: FactUnit = u === 'inr_per_unit' ? 'inr' : 'count';
      const scopeWords = [args.campaign ? String(args.campaign) : null, args.status, args.event_type, args.result, args.platform, args.first_touch_source, args.from ? `from ${args.from}` : null, args.to ? `to ${args.to}` : null].filter(Boolean).join(', ');
      const base = r.measure.label + (scopeWords ? ` (${scopeWords})` : '');
      k.add(`${p}.total`, base, r.total.value, u, r.measure.kind);
      if (r.measure.isRatio) {
        k.add(`${p}.total.num`, `${base}: numerator`, r.total.numerator, numUnit, r.measure.kind);
        k.add(`${p}.total.den`, `${base}: denominator`, r.total.denominator, 'count', r.measure.kind);
      }
      if (r.dimension !== 'none') {
        for (const row of r.rows.slice(0, 120)) {
          const key = String(row.key ?? 'none');
          k.add(`${p}.${key}`, `${base}: ${row.label}`, row.value, u, r.measure.kind);
          if (r.measure.isRatio) {
            k.add(`${p}.${key}.num`, `${base}: ${row.label}, numerator`, row.numerator, numUnit, r.measure.kind);
            k.add(`${p}.${key}.den`, `${base}: ${row.label}, denominator`, row.denominator, 'count', r.measure.kind);
          }
        }
      }
      return { data: { ...r, factPrefix: p }, facts: k.facts, meta: metaOf('query_measure', args, r.meta) };
    },
  },
  {
    name: 'calculate',
    description: 'Arithmetic on facts. expression uses + - * / and brackets over variable names; variables maps each name to a fact id from an earlier tool result or to a number the user typed. Returns a calculated fact with the formula spelled out. Never do arithmetic yourself; use this.',
    parameters: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: 'For example "a / b" or "a * b - c".' },
        variables: { type: 'object', description: 'Name -> fact id (string) or user-typed number.' },
        label: { type: 'string', description: 'Plain-words label of the result.' },
        unit: { type: 'string', enum: ['count', 'inr', 'share', 'inr_per_unit', 'ratio'], description: 'Unit of the result. share = a fraction shown as a percentage.' },
        decimals: { type: 'integer', description: 'Decimals to show.' },
      },
      required: ['expression', 'variables', 'label', 'unit'],
    },
    async run(scope, args, ctx) {
      const vars = args.variables as Record<string, unknown>;
      const values: Record<string, number> = {};
      const shownAs: Record<string, string> = {};
      const basis = new Set<FactKind>();
      let dataVersion = 0;
      for (const [name, ref] of Object.entries(vars)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new ValidationError(`"${name}" is not a valid variable name.`, 'variables');
        if (typeof ref === 'string') {
          const f = ctx.facts.get(ref);
          if (!f) throw new ValidationError(`"${ref}" is not a fact from this conversation turn. Call the tool that produces it first.`, 'variables');
          if (typeof f.value !== 'number') throw new ValidationError(`Fact "${ref}" (${f.label}) has no numeric value.`, 'variables');
          values[name] = f.value;
          shownAs[name] = show(f);
          basis.add(f.kind);
          for (const b of f.basis ?? []) basis.add(b);
        } else if (typeof ref === 'number' && Number.isFinite(ref)) {
          if (!ctx.userNumbers.some((n) => Math.abs(n - ref) < 1e-9)) throw new ValidationError(`${ref} is neither a fact nor a number the user typed. Operands must come from tool results or from the question.`, 'variables');
          values[name] = ref;
          shownAs[name] = String(ref);
          basis.add('user');
        } else throw new ValidationError(`Variable "${name}" must be a fact id or a number the user typed.`, 'variables');
      }
      const expr = String(args.expression);
      const value = evaluate(expr, values, (lit) => {
        if (!ctx.userNumbers.some((n) => Math.abs(n - lit) < 1e-9)) throw new ValidationError(`The number ${lit} in the expression is neither a fact nor a number the user typed. Pass it as a variable bound to a fact.`, 'expression');
      });
      for (const c of ctx.calls) dataVersion = Math.max(dataVersion, c.meta.dataVersion);
      const id = ctx.next('calc');
      const unit = args.unit as FactUnit;
      const fact: Fact = { id, label: String(args.label), value, unit, kind: 'derived', source: 'calculate', filters: [], asOf: scope.asOf, workspace: scope.workspace, basis: [...basis] };
      if (typeof args.decimals === 'number') fact.decimals = args.decimals;
      const spelled = expr.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (n) => shownAs[n] ?? n).replace(/\*/g, 'x');
      fact.formula = `${spelled} = ${show(fact)}`;
      return { data: { value, formula: fact.formula, factId: id }, facts: [fact], meta: { tool: 'calculate', args, workspace: scope.workspace, asOf: scope.asOf, dataVersion, rowCounts: {}, filters: ['Arithmetic on the facts above; no new data read'] } };
    },
  },
  {
    name: 'summarise_values',
    description: 'Median, mean, minimum or maximum of a list of facts from this turn (for example the daily rows of a query). Returns a calculated fact.',
    parameters: {
      type: 'object',
      properties: {
        stat: { type: 'string', enum: ['median', 'mean', 'min', 'max'], description: 'Which statistic.' },
        fact_ids: { type: 'array', items: { type: 'string' }, description: 'Fact ids from earlier tool results.' },
        label: { type: 'string', description: 'Plain-words label of the result.' },
        unit: { type: 'string', enum: ['count', 'inr', 'share', 'inr_per_unit', 'ratio'], description: 'Unit of the result.' },
      },
      required: ['stat', 'fact_ids', 'label', 'unit'],
    },
    async run(scope, args, ctx) {
      const ids = (args.fact_ids as unknown[]) ?? [];
      const vals: number[] = [];
      const basis = new Set<FactKind>();
      for (const ref of ids) {
        const f = typeof ref === 'string' ? ctx.facts.get(ref) : undefined;
        if (!f || typeof f.value !== 'number') throw new ValidationError(`"${String(ref)}" is not a numeric fact from this conversation turn.`, 'fact_ids');
        vals.push(f.value);
        basis.add(f.kind);
      }
      if (!vals.length) throw new ValidationError('summarise_values needs at least one fact.', 'fact_ids');
      const stat = String(args.stat);
      const sorted = [...vals].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const value = stat === 'median' ? (sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2) : stat === 'mean' ? vals.reduce((a, b) => a + b, 0) / vals.length : stat === 'min' ? sorted[0] : sorted[sorted.length - 1];
      let dataVersion = 0;
      for (const c of ctx.calls) dataVersion = Math.max(dataVersion, c.meta.dataVersion);
      const id = ctx.next('calc');
      const fact: Fact = { id, label: String(args.label), value, unit: args.unit as FactUnit, kind: 'derived', source: 'calculate', filters: [], asOf: scope.asOf, workspace: scope.workspace, basis: [...basis] };
      fact.formula = `${stat} of ${vals.length} values = ${show(fact)}`;
      return { data: { value, formula: fact.formula, factId: id }, facts: [fact], meta: { tool: 'summarise_values', args, workspace: scope.workspace, asOf: scope.asOf, dataVersion, rowCounts: {}, filters: ['Statistic over the facts above; no new data read'] } };
    },
  },
  {
    name: 'simulate_reallocation',
    description: 'What-if: move an amount of rupees from one campaign to another, or add new money to one (omit from). Values each channel at its own cost per expected attendee to date. The result is an assumption-based estimate, not a forecast. Writes nothing.',
    parameters: { type: 'object', properties: { from: { type: 'string', description: 'Campaign to take money from; omit for new money.' }, to: { type: 'string', description: 'Campaign to give money to.' }, amount_inr: { type: 'number', description: 'Rupees to move.' } }, required: ['to', 'amount_inr'] },
    async run(scope, args, ctx) {
      const r = await M.simulateReallocation(scope, { from: (args.from as string) ?? null, to: args.to as string, amountInr: args.amount_inr as number });
      const k = maker('simulate_reallocation', r.meta);
      const p = ctx.next('sim');
      k.add(`${p}.amount`, 'Amount moved', r.amountInr, 'inr', 'user');
      k.add(`${p}.to.costPerExpected`, `${r.to.campaignName}: cost per expected attendee to date`, r.to.costPerExpectedAttendee, 'inr_per_unit', 'target');
      k.add(`${p}.to.change`, `${r.to.campaignName}: expected attendees gained if its cost holds`, r.to.expectedAttendeesChange, 'count', 'assumption');
      k.add(`${p}.to.status`, `${r.to.campaignName}: stop-rule status`, r.to.stopRuleStatus, 'text', 'data');
      if (r.from) {
        k.add(`${p}.from.costPerExpected`, `${r.from.campaignName}: cost per expected attendee to date`, r.from.costPerExpectedAttendee, 'inr_per_unit', 'target');
        k.add(`${p}.from.change`, `${r.from.campaignName}: expected attendees lost if its cost holds`, r.from.expectedAttendeesChange, 'count', 'assumption');
      }
      k.add(`${p}.net`, 'Net change in expected attendees', r.netExpectedAttendees, 'count', 'assumption');
      return { data: { ...r, factPrefix: p }, facts: k.facts, meta: metaOf('simulate_reallocation', args, r.meta) };
    },
  },
  {
    name: 'plan_targets',
    description: 'The target ladder for a plan budget (default: the plan budget in the assumptions table): base committed, stretch on the same money, and the second-tranche line with its range, each labelled target or assumption.',
    parameters: { type: 'object', properties: { budget_inr: { type: 'number', description: 'Plan budget in rupees.' } } },
    async run(scope, args) {
      const r = await M.planTargets(scope, { budgetInr: (args.budget_inr as number) ?? null });
      const k = maker('plan_targets', r.meta);
      k.add('plan.budget', 'Plan budget used for the ladder', r.budgetInr, 'inr', args.budget_inr != null ? 'user' : 'target');
      k.add('plan.baseBudget', 'Base plan budget', r.baseBudgetInr, 'inr', 'target');
      k.add('plan.extra', 'Budget above the base', r.extraInr, 'inr', 'derived');
      for (const g of r.rungs) {
        k.add(`plan.${g.key}.attendees`, `${g.label}: verified attendees`, g.attendees, 'count', g.kind);
        k.add(`plan.${g.key}.budget`, `${g.label}: budget`, g.budgetInr, 'inr', g.kind);
        k.add(`plan.${g.key}.costPerAttendee`, `${g.label}: cost per attendee`, g.costPerAttendee, 'inr_per_unit', g.kind);
      }
      for (const x of r.secondTrancheRange) {
        k.add(`plan.range.${x.key}.cost`, `Second tranche, ${x.key} case: cost per added attendee`, x.costPerAddedAttendee, 'inr_per_unit', 'assumption');
        k.add(`plan.range.${x.key}.attendees`, `Second tranche, ${x.key} case: verified attendees`, x.attendees, 'count', 'assumption');
      }
      for (const x of r.release) k.add(`plan.release.wk${x.checkpointWeek}`, `Released at the week-${x.checkpointWeek} checkpoint if the release test passes`, x.amountInr, 'inr', 'assumption');
      k.add('plan.planShowRate', 'Base plan show-up rate (base attendees / base registrations)', r.planShowRate, 'share', 'target');
      k.add('plan.baseRegistrations', 'Base plan registrations', r.baseRegistrations, 'count', 'target');
      k.add('plan.walkins', 'Walk-ins assumed in the plan', r.walkinsAssumed, 'count', 'assumption');
      return { data: r, facts: k.facts, meta: metaOf('plan_targets', args, r.meta) };
    },
  },
  {
    name: 'list_tasks',
    description: 'Tasks in the execution list, optionally filtered by status (todo, doing, done, dropped), campaign, owner, or due on or before a date.',
    parameters: { type: 'object', properties: { status: { type: 'string', enum: [...M.TASK_STATUSES] }, campaign: campaignParam, owner: { type: 'string' }, due_by: dateParam('Due on or before this day.') } },
    async run(scope, args) {
      const r = await M.listTasks(scope, { status: (args.status as M.TaskStatus) ?? null, campaignId: (args.campaign as string) ?? null, owner: (args.owner as string) ?? null, dueBy: (args.due_by as string) ?? null });
      const k = maker('list_tasks', r.meta);
      k.add('tasks.count', 'Tasks matching', r.tasks.length, 'count');
      for (const s of M.TASK_STATUSES) k.add(`tasks.byStatus.${s}`, `Tasks with status ${s}`, r.byStatus[s], 'count');
      for (const t of r.tasks.slice(0, 20)) {
        k.add(`tasks.${t.id}.id`, `Task number`, t.id, 'count');
        k.add(`tasks.${t.id}.title`, `Task ${t.id}: title`, t.title, 'text');
        k.add(`tasks.${t.id}.owner`, `Task ${t.id}: owner`, t.owner, 'text');
        k.add(`tasks.${t.id}.dueDate`, `Task ${t.id}: due`, t.dueDate, 'date');
        k.add(`tasks.${t.id}.status`, `Task ${t.id}: status`, t.status, 'text');
      }
      return { data: r, facts: k.facts, meta: metaOf('list_tasks', args, r.meta) };
    },
  },
  {
    name: 'describe_data',
    description: 'What the data holds (tables and fields), the measure catalogue with formulas, and the known gaps: things the data does not hold and why a question about them cannot be answered. Pass topic to check one thing (for example "college" or "show_rate").',
    parameters: { type: 'object', properties: { topic: { type: 'string', description: 'A word or phrase to look up.' } } },
    async run(scope, args) {
      const topic = typeof args.topic === 'string' ? args.topic : '';
      const gap = topic ? findGap(topic) : null;
      const key = topic.toLowerCase().replace(/[^a-z]+/g, '_');
      const measure = M.METRIC_CATALOG[key] ?? Object.values(M.METRIC_CATALOG).find((m) => m.label.toLowerCase() === topic.toLowerCase()) ?? null;
      const v = await M.getDataVersion(scope);
      const data = {
        topic: topic || null,
        inData: gap ? false : measure ? true : null,
        gap: gap ? { missing: gap.missing, why: gap.why, instead: gap.instead, closestQuestion: gap.closest, collectNextTime: gap.collect } : null,
        measure: measure ? { key: measure.key, label: measure.label, formula: measure.formula, kind: measure.kind, dimensions: measure.dimensions, filters: measure.filters } : null,
        tables: DATA_DICTIONARY,
        measures: topic ? undefined : Object.values(M.METRIC_CATALOG).map((m) => ({ key: m.key, label: m.label, formula: m.formula, kind: m.kind })),
        knownGaps: KNOWN_GAPS.map((g) => ({ missing: g.missing, why: g.why })),
        dataRange: { from: M.DATA_START, to: M.DATA_END },
      };
      const k = maker('describe_data', v.meta);
      k.add('data.start', 'First day of data', M.DATA_START, 'date');
      k.add('data.end', 'Last day of data', M.DATA_END, 'date');
      if (measure) k.add(`measure.${measure.key}.formula`, `${measure.label}: how it is calculated`, measure.formula, 'text', measure.kind);
      return { data, facts: k.facts, meta: { ...metaOf('describe_data', args, v.meta), rowCounts: { tables: DATA_DICTIONARY.length, measures: M.MEASURE_KEYS.length, knownGaps: KNOWN_GAPS.length }, filters: ['Field list, measure catalogue and known gaps; no rows read'] } };
    },
  },
  {
    name: 'propose_task',
    description: 'Proposes a task for the execution list. Returns a proposal for the user to confirm; writes nothing. Attach evidence by fact id.',
    parameters: { type: 'object', properties: { title: { type: 'string' }, owner: { type: 'string' }, due_date: dateParam('Due date.'), campaign: campaignParam, evidence_fact_ids: { type: 'array', items: { type: 'string' }, description: 'Fact ids from this turn that support the task.' } }, required: ['title'] },
    async run(scope, args, ctx) {
      const v = await M.getDataVersion(scope);
      let campaignId: string | null = null;
      let campaignName: string | null = null;
      if (args.campaign) {
        const list = (await M.listCampaigns(scope)).campaigns;
        const want = String(args.campaign).trim().toLowerCase();
        const hit = list.find((c) => c.campaignId.toLowerCase() === want || c.campaignName.toLowerCase() === want);
        if (!hit) throw new ValidationError(`Unknown campaign "${String(args.campaign)}". Known campaigns: ${list.map((c) => `${c.campaignId} ${c.campaignName}`).join(', ')}.`, 'campaign');
        campaignId = hit.campaignId;
        campaignName = hit.campaignName;
      }
      const payload = validateTaskPayload({ title: args.title, owner: args.owner ?? null, dueDate: args.due_date ?? null, campaignId, campaignName });
      const facts = evidenceFromIds(ctx, args.evidence_fact_ids);
      const proposal: Proposal = { type: 'task', summary: `Task: ${payload.title}`, payload, evidenceSnapshot: makeSnapshot(scope, v.dataVersion, ctx.question, facts) };
      return { data: { proposal, written: false }, facts: [], meta: { ...metaOf('propose_task', args, v.meta), rowCounts: { evidenceFacts: facts.length }, filters: ['A proposal only: nothing is saved until the user confirms'] } };
    },
  },
  {
    name: 'propose_change',
    description: 'Proposes a change to the Working copy: set_assumption {key, value}, campaign_meta {campaignId, changes: {status, decisionTag, owner, plannedBudgetInr, notes}}, reopen_channel {campaignId, asOf, reason}, or update_task {id, changes}. Returns a proposal for the user to confirm; writes nothing. Data changes are only allowed while viewing the Working copy.',
    parameters: { type: 'object', properties: { change: { type: 'object', description: 'The change payload with its kind.' }, evidence_fact_ids: { type: 'array', items: { type: 'string' } } }, required: ['change'] },
    async run(scope, args, ctx) {
      const payload = validateChangePayload(args.change);
      if (payload.kind !== 'update_task' && scope.workspace !== 'live') throw new ValidationError('The Original data is locked. Switch to the Working copy to change data; tasks can be created from either view.', 'workspace');
      const v = await M.getDataVersion(scope);
      const facts = evidenceFromIds(ctx, args.evidence_fact_ids);
      const summary = payload.kind === 'set_assumption' ? `Set ${payload.label ?? payload.key} to ${payload.value}` : payload.kind === 'campaign_meta' ? `Update ${payload.campaignName ?? payload.campaignId}: ${Object.entries(payload.changes).map(([a, b]) => `${a} = ${b}`).join(', ')}` : payload.kind === 'reopen_channel' ? `Reopen ${payload.campaignName ?? payload.campaignId}` : `Update task ${payload.id}`;
      const proposal: Proposal = { type: 'change', summary, payload, evidenceSnapshot: makeSnapshot(scope, v.dataVersion, ctx.question, facts) };
      return { data: { proposal, written: false }, facts: [], meta: { ...metaOf('propose_change', args, v.meta), rowCounts: { evidenceFacts: facts.length }, filters: ['A proposal only: nothing is saved until the user confirms'] } };
    },
  },
];

export const TOOL_NAMES = TOOLS.map((t) => t.name);
const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** Validates the arguments, runs the tool, records its facts in the turn context. */
export async function runTool(name: string, scope: Scope, args: unknown, ctx: ToolContext): Promise<ToolResult> {
  const def = BY_NAME.get(name);
  if (!def) throw new ValidationError(`Unknown tool "${name}". Tools: ${TOOL_NAMES.join(', ')}.`, 'tool');
  const clean = validate(def, args);
  const r = await def.run(scope, clean, ctx);
  ctx.add(r);
  return r;
}

/** Function declarations in the shape Gemini's generateContent expects. */
export function toolDeclarations(): { name: string; description: string; parameters: Schema }[] {
  return TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: {
      type: 'object',
      properties: Object.fromEntries(Object.entries(t.parameters.properties).map(([k, v]) => { const { format: _f, ...rest } = v; return [k, rest]; })),
      ...(t.parameters.required ? { required: t.parameters.required } : {}),
    },
  }));
}
