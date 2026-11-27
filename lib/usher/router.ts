// Instant answers: a deterministic reader that maps a question to tool calls and fills sentence templates from the
// facts those tools return. No model is involved. Every number in an answer is written through Out.v(), which only
// accepts a fact produced by a tool in this turn.
import * as M from '../metrics.ts';
import { ValidationError } from '../db.ts';
import type { Scope } from '../db.ts';
import type { ChangePayload, Fact, Outcome, PlannedIntent, Proposal, ToolResult, UsherContext } from './types.ts';
import { addDays, longDate, show } from './format.ts';
import { KNOWN_GAPS, findGap } from './gaps.ts';
import { ToolContext, makeSnapshot, runTool } from './tools.ts';
import { ELLIPTICAL, OVERALL_WORDS, POOL_WORDS, PRONOUN, REST_WORDS, findAmount, findDimension, findMeasures, idsIn, parseDates, splitClauses, stripCampaignTokens, tagCampaigns, userNumbers, wordOrNumber } from './parse.ts';
import type { CampaignLite, DateParse, Dim } from './parse.ts';

export class Out {
  lines: string[] = [];
  used: Fact[] = [];
  assumptions: string[] = [];
  caveats: string[] = [];
  suggestions: string[] = [];
  focus: string[] = [];
  measures: string[] = [];
  taskHint: string | null = null;
  outcome: Outcome = 'answered';
  missingField: string | undefined;
  proposal: Proposal | undefined;
  private ctx: ToolContext;
  constructor(ctx: ToolContext) { this.ctx = ctx; }
  f(id: string): Fact | undefined { return this.ctx.facts.get(id); }
  has(id: string): boolean { const f = this.f(id); return !!f && f.value !== null; }
  num(id: string): number | null { const f = this.f(id); return f && typeof f.value === 'number' ? f.value : null; }
  str(id: string): string | null { const f = this.f(id); return f && typeof f.value === 'string' ? f.value : null; }
  /** The only way a value enters an answer. */
  v(id: string): string {
    const f = this.f(id);
    if (!f) return 'no value';
    if (!this.used.includes(f)) this.used.push(f);
    return show(f);
  }
  use(id: string): void { const f = this.f(id); if (f && !this.used.includes(f)) this.used.push(f); }
  say(line: string): void { if (line) this.lines.push(line); }
  assume(s: string): void { if (!this.assumptions.includes(s)) this.assumptions.push(s); }
  caveat(s: string): void { if (!this.caveats.includes(s)) this.caveats.push(s); }
  suggest(...s: string[]): void { for (const x of s) if (!this.suggestions.includes(x)) this.suggestions.push(x); }
}

export interface Env {
  scope: Scope;
  viewScope: Scope;
  ctx: ToolContext;
  out: Out;
  campaigns: CampaignLite[];
  question: string;
  context: UsherContext;
  from: string | null;
  to: string | null;
  call: (tool: string, args?: Record<string, unknown>) => Promise<ToolResult>;
  name: (id: string) => string;
}

export interface Draft {
  recognised: boolean;
  answer: string;
  out: Out;
  plans: PlannedIntent[];
  scope: Scope;
  from: string | null;
  to: string | null;
  campaignIds: string[];
  /** Set when a pending proposal was answered with yes or no. */
  decision?: 'confirm' | 'decline';
}

type Handler = (args: Record<string, any>, env: Env) => Promise<void>;

const list = (items: string[]): string => (items.length <= 1 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1]);
const cap = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);
const eventStarted = (env: Env): boolean => env.out.str('leak.eventStarted') === 'yes';

// measure key -> field in the funnel facts and in the per-campaign facts
const FUNNEL_MAP: Record<string, string> = {
  spend: 'spend', impressions: 'impressions', clicks: 'clicks', reported_reach: 'reportedReach', sessions: 'sessions', registration_starts: 'regStarts',
  identified_people: 'identifiedPeople', registrations: 'registrations', confirmed: 'confirmed', cancelled: 'cancelled', waitlisted: 'waitlisted', interested: 'interested',
  attended_registrations: 'attendeesRegistered', verified_attendees: 'verifiedAttendees', walk_in_attendees: 'attendeesWalkin', attendee_days: 'personDays',
  ctr: 'ctr', session_to_start: 'sessionToStart', start_to_registration: 'startToRegistration', confirm_rate: 'confirmRate', show_rate: 'showRate',
  show_rate_confirmed: 'showRateConfirmed', cost_per_registration: 'costPerRegistration', cost_per_verified_attendee: 'costPerVerifiedAttendee', expected_attendees: 'projectedAttendees',
};
const CAMPAIGN_MAP: Record<string, string> = {
  spend: 'spend', impressions: 'impressions', clicks: 'clicks', reported_reach: 'reportedReach', sessions: 'sessions', registration_starts: 'regStarts',
  identified_people: 'people', registrations: 'regs', confirmed: 'confirmed', cancelled: 'cancelled', waitlisted: 'waitlisted', interested: 'interested',
  attended_registrations: 'attended', verified_attendees: 'attended', ctr: 'ctr', session_to_start: 'sessionToStart', start_to_registration: 'startToRegistration',
  confirm_rate: 'confirmRate', cancel_rate: 'cancelRate', show_rate: 'showRate', show_rate_confirmed: 'showRateConfirmed', cost_per_registration: 'costPerRegistration',
  cost_per_attendee: 'costPerAttendee', cost_per_verified_attendee: 'costPerAttendee', expected_attendees: 'expectedAttendees', cost_per_expected_attendee: 'costPerExpectedAttendee',
};
const PLAIN: Record<string, string> = {
  spend: 'net spend', registrations: 'registrations', confirmed: 'confirmed registrations', cancelled: 'cancelled registrations', waitlisted: 'waitlisted registrations',
  interested: 'registrations still only interested', attended_registrations: 'registrants who attended', verified_attendees: 'verified attendees', identified_people: 'identified people',
  show_rate: 'show-up rate', cost_per_attendee: 'cost per attendee', cost_per_verified_attendee: 'cost per verified attendee', cost_per_registration: 'cost per registration',
  cost_per_expected_attendee: 'cost per expected attendee',
};
const plain = (measure: string): string => PLAIN[measure] ?? (M.METRIC_CATALOG[measure]?.label.toLowerCase() ?? measure);

function resolveMeasure(key: string, scoped: boolean): { measure: string; eventType?: string } {
  if (key === 'attended') return { measure: scoped ? 'attended_registrations' : 'verified_attendees' };
  if (key === 'both_days') return { measure: 'attendee_days' };
  if (key.startsWith('interactions:')) return { measure: 'interactions', eventType: key.split(':')[1] };
  return { measure: key };
}

const SHARE_ASK = /\b(?:what|which) (?:share|percent(?:age)?|proportion|fraction)\b|\bshare of\b|\bpercent(?:age)? of\b|\bproportion of\b/i;
const OVERALL_ASK = /\baverage\b|\boverall\b|\bacross all\b|\ball channels\b|\bblended\b|\bin total\b/i;
const GAP_ASK = /\bby how (?:much|many)\b|\bhow far (?:short|off|behind|below|above)\b|\bshort(?:fall)? (?:of|by)\b|\bshortfall\b|\bhow many short\b|\bthe gap\b/i;
const BEFORE_RAISE_ASK = /\bbefore (?:it was |the )?(?:rais|increas|top|chang|revis)\w*|\b(?:original|initial|first|starting|old|earlier) budget\b|\blaunch plan\b/i;

const rangeWords = (env: Env): string => (env.from && env.to ? ` from ${longDate(env.from)} to ${longDate(env.to)}` : env.from ? ` from ${longDate(env.from)} onwards` : env.to ? ` up to ${longDate(env.to)}` : '');

// ============================== handlers ==============================

const kpi: Handler = async (args, env) => {
  const { out } = env;
  const items = args.items as { measure: string; campaignIds: string[] | null; dimension: Dim | null }[];
  const pooled = (args.pooled as string[] | null) ?? null;
  const ranged = !!(env.from || env.to);
  const rw = rangeWords(env);
  for (const item of items) {
    const scoped = !!item.campaignIds?.length;
    const { measure, eventType } = resolveMeasure(item.measure, scoped);
    const info = M.METRIC_CATALOG[measure];
    if (!info && measure !== 'cost_per_attendee') continue;
    if (!out.measures.includes(measure)) out.measures.push(measure);
    const label = measure === 'spend' ? 'Net marketing spend' : info.label + (eventType ? ` (${eventType.replace(/_/g, ' ')})` : '');
    const simple = !ranged && !eventType && (!item.dimension || item.dimension === 'campaign');

    // ---- pooled group (two or more channels taken together) ----
    if (pooled && pooled.length >= 2 && scoped) {
      const q = ranged || !info.isRatio ? await env.call('query_measure', { measure, dimension: 'campaign', ...(eventType ? { event_type: eventType } : {}), ...(env.from ? { from: env.from } : {}), ...(env.to ? { to: env.to } : {}) }) : null;
      const names = list(pooled.map(env.name));
      if (q && !info.isRatio) {
        const p = (q.data as { factPrefix: string }).factPrefix;
        const vars: Record<string, string> = {};
        pooled.forEach((id, i) => { vars[`c${i}`] = `${p}.${id}`; });
        const sum = await env.call('calculate', { expression: Object.keys(vars).join(' + '), variables: vars, label: `${names} together: ${plain(measure)}${rw}`, unit: info.unit === 'inr' ? 'inr' : 'count' });
        const sumId = (sum.data as { factId: string }).factId;
        out.say(`${label}${rw}: ${out.v(`${p}.total`)} in all. ${names} together: ${out.v(sumId)} (${pooled.map((id) => `${env.name(id)} ${out.v(`${p}.${id}`)}`).join(', ')}).`);
        const share = await env.call('calculate', { expression: 'g / t', variables: { g: sumId, t: `${p}.total` }, label: `${names}: share of ${plain(measure)}${rw}`, unit: 'share' });
        out.say(`That is ${out.v((share.data as { factId: string }).factId)} of the total.`);
        continue;
      }
      const src = q ? { p: (q.data as { factPrefix: string }).factPrefix, num: (id: string) => `${(q.data as { factPrefix: string }).factPrefix}.${id}.num`, den: (id: string) => `${(q.data as { factPrefix: string }).factPrefix}.${id}.den` } : null;
      if (!src) await env.call('compare_campaigns', { measure });
      const num = (id: string) => (src ? src.num(id) : `compare.${measure}.${id}.num`);
      const den = (id: string) => (src ? src.den(id) : `compare.${measure}.${id}.den`);
      const vars: Record<string, string> = {};
      pooled.forEach((id, i) => { vars[`n${i}`] = num(id); vars[`d${i}`] = den(id); });
      const expr = `(${pooled.map((_, i) => `n${i}`).join(' + ')}) / (${pooled.map((_, i) => `d${i}`).join(' + ')})`;
      const r = await env.call('calculate', { expression: expr, variables: vars, label: `${names} together: ${plain(measure)}${rw}`, unit: info.unit === 'share' ? 'share' : 'inr_per_unit' });
      out.say(`${names} together, ${plain(measure)}${rw}: ${out.v((r.data as { factId: string }).factId)}.`);
      continue;
    }

    // ---- by channel ----
    if (item.dimension === 'campaign' && simple && CAMPAIGN_MAP[measure]) {
      await env.call('get_campaign_metrics');
      const field = CAMPAIGN_MAP[measure];
      const ids = env.campaigns.map((c) => c.campaignId).filter((id) => out.f(`campaign.${id}.${field}`));
      const dir = info?.better === 'lower' ? 1 : -1;
      ids.sort((a, b) => dir * ((out.num(`campaign.${a}.${field}`) ?? Infinity * dir) - (out.num(`campaign.${b}.${field}`) ?? Infinity * dir)));
      out.say(`${cap(plain(measure))} by channel: ${ids.map((id) => `${env.name(id)} ${out.v(`campaign.${id}.${field}`)}`).join('; ')}.`);
      if (['show_rate', 'show_rate_confirmed', 'cost_per_attendee'].includes(measure)) { await env.call('get_leak_ledger'); if (!eventStarted(env)) out.say('Nobody can have attended yet on this date, so these are not real show-up figures.'); }
      if (measure === 'show_rate') { await env.call('get_funnel'); out.say(`Across all channels: ${out.v('funnel.showRate')} (${out.v('funnel.attendeesRegistered')} of ${out.v('funnel.registrations')} registrations attended).`); }
      // "average cost per registration across all channels": give the overall figure, not only the list (fresh-question miss, 27 Nov)
      if (measure === 'cost_per_registration' && OVERALL_ASK.test(env.question)) { await env.call('get_funnel'); if (out.has('funnel.costPerRegistration')) out.say(`Across all channels: ${out.v('funnel.costPerRegistration')} per registration (${out.v('funnel.spend')} / ${out.v('funnel.registrations')}).`); }
      if ((measure === 'cost_per_attendee' || measure === 'cost_per_verified_attendee') && OVERALL_ASK.test(env.question)) { await env.call('get_funnel'); if (out.num('funnel.verifiedAttendees')) out.say(`Across all channels: ${out.v('funnel.costPerVerifiedAttendee')} per verified attendee (${out.v('funnel.spend')} / ${out.v('funnel.verifiedAttendees')}).`); }
      continue;
    }

    // ---- simple lookups from the funnel or the campaign table ----
    if (simple && !item.dimension) {
      if (!scoped) {
        await env.call('get_funnel');
        if (measure === 'cost_per_attendee' || measure === 'cost_per_verified_attendee') {
          if (out.num('funnel.verifiedAttendees')) {
            out.say(`Cost per attendee has two valid definitions. Per verified attendee: ${out.v('funnel.costPerVerifiedAttendee')} (${out.v('funnel.spend')} / ${out.v('funnel.verifiedAttendees')} verified attendees, walk-ins included). Per campaign-attributed attendee: ${out.v('funnel.costPerAttributedAttendee')} (${out.v('funnel.spend')} / ${out.v('funnel.attendeesRegistered')} attendees who had registered; the ${out.v('funnel.attendeesWalkin')} walk-ins are left out because no campaign brought them).`);
          } else {
            out.say(`Nobody has attended yet on this date, so there is no cost per attendee. Net spend so far: ${out.v('funnel.spend')}; cost per registration: ${out.v('funnel.costPerRegistration')}.`);
          }
          continue;
        }
        if (measure === 'verified_attendees') {
          if (out.num('funnel.verifiedAttendees')) out.say(`${out.v('funnel.verifiedAttendees')} people attended: distinct external people who were admitted and verified at the gate (${out.v('funnel.attendeesRegistered')} had registered, ${out.v('funnel.attendeesWalkin')} walked in). Staff, internal and test accounts, repeated scan rows, and denied or unverified check-ins are not counted.`);
          else { await env.call('get_targets_and_pace'); out.say(`Attended: ${out.v('funnel.verifiedAttendees')}. ${out.has('targets.event.startDay') ? `The event starts on ${out.v('targets.event.startDay')}, so nobody has attended yet on this date.` : ''}`); }
          continue;
        }
        if (measure === 'show_rate') { out.say(out.has('funnel.showRate') && out.num('funnel.attendeesRegistered') ? `Show-up rate: ${out.v('funnel.showRate')} (${out.v('funnel.attendeesRegistered')} of ${out.v('funnel.registrations')} registrations attended).` : `Show-up rate: ${out.v('funnel.showRate')} (${out.v('funnel.attendeesRegistered')} of ${out.v('funnel.registrations')} registrations attended; nobody can have attended before the event).`); continue; }
        if (item.measure === 'both_days') {
          if (!out.num('funnel.verifiedAttendees')) { out.say('Nobody has attended yet on this date.'); continue; }
          const b = await env.call('calculate', { expression: 'd - a', variables: { d: 'funnel.personDays', a: 'funnel.verifiedAttendees' }, label: 'Attended on both event days (attendee days less attendees; the event has two days)', unit: 'count' });
          out.say(`${out.v((b.data as { factId: string }).factId)} people attended on both days: ${out.v('funnel.personDays')} attendee days less ${out.v('funnel.verifiedAttendees')} distinct attendees (the event ran for two days, so each extra attendee day is one person who came twice).`);
          continue;
        }
        if (measure === 'spend') { out.say(`Net marketing spend: ${out.v('funnel.spend')} (debits less vendor credits).`); continue; }
        if (measure === 'registrations') { out.say(`Registrations: ${out.v('funnel.registrations')} (external people, repeated rows counted once, any status).`); continue; }
        if (measure === 'identified_people') { out.say(`Identified people: ${out.v('funnel.identifiedPeople')} (external only; internal, staff and test accounts are left out).`); continue; }
        if (measure === 'confirmed') { out.say(`Confirmed: ${out.v('funnel.confirmed')} (latest status of each registration).`); continue; }
        if (measure === 'reported_reach') { out.say(`Reported reach: ${out.v('funnel.reportedReach')}. This is summed over days, so it is not a count of unique people.`); continue; }
        if (FUNNEL_MAP[measure]) { out.say(`${label}: ${out.v(`funnel.${FUNNEL_MAP[measure]}`)}.`); continue; }
      } else if (CAMPAIGN_MAP[measure]) {
        await env.call('get_campaign_metrics');
        const field = CAMPAIGN_MAP[measure];
        for (const id of item.campaignIds!) {
          const extra = measure === 'show_rate' ? ` (${out.v(`campaign.${id}.attended`)} of ${out.v(`campaign.${id}.regs`)} registrations attended)` : measure === 'cost_per_attendee' || measure === 'cost_per_verified_attendee' ? ` (${out.v(`campaign.${id}.spend`)} / ${out.v(`campaign.${id}.attended`)} registrants who attended)` : '';
          out.say(`${env.name(id)}, ${plain(measure)}: ${out.v(`campaign.${id}.${field}`)}${extra}.`);
          // "what share of registrations came from X": the channel's count as a share of the total (fresh-question miss, 27 Nov)
          if (SHARE_ASK.test(env.question) && FUNNEL_MAP[measure] && !info?.isRatio) {
            await env.call('get_funnel');
            const sh = await env.call('calculate', { expression: 'c / t', variables: { c: `campaign.${id}.${field}`, t: `funnel.${FUNNEL_MAP[measure]}` }, label: `${env.name(id)}: share of all ${plain(measure)}${rw}`, unit: 'share' });
            out.say(`That is ${out.v((sh.data as { factId: string }).factId)} of all ${plain(measure)} (${out.v(`funnel.${FUNNEL_MAP[measure]}`)}).`);
          }
          // "how many confirmed but never came": the count, not only the rate
          if (measure === 'show_rate_confirmed' && /\bhow many\b|\bnumber of\b|\bcount\b/i.test(env.question)) {
            await env.call('get_leak_ledger');
            if (out.has(`leak.${id}.confirmedNoShow`)) out.say(`${env.name(id)}: ${out.v(`leak.${id}.confirmedNoShow`)} confirmed but did not attend.`);
          }
        }
        continue;
      }
    }

    // ---- everything else goes through the generic query ----
    const dims = info.dimensions as string[];
    let dimension: string | null = item.dimension;
    const many = scoped && item.campaignIds!.length > 1;
    if (many && !dimension) dimension = 'campaign';
    if (dimension && !dims.includes(dimension)) { out.say(`${label} cannot be split by ${dimension.replace(/_/g, ' ')}; it can be split by ${list(dims.filter((d) => d !== 'none').map((d) => d.replace(/_/g, ' ')))}.`); dimension = null; }
    const base = { measure, ...(eventType ? { event_type: eventType } : {}), ...(env.from ? { from: env.from } : {}), ...(env.to ? { to: env.to } : {}) };
    const targets: (string | null)[] = scoped && dimension !== 'campaign' ? item.campaignIds! : [null];
    for (const cid of targets) {
      let r: ToolResult;
      try {
        r = await env.call('query_measure', { ...base, ...(dimension ? { dimension } : {}), ...(cid ? { campaign: cid } : {}) });
      } catch (e) {
        if (e instanceof ValidationError) { out.say(`${label}: ${e.message}`); continue; }
        throw e;
      }
      const d = r.data as M.QueryMeasureResult & { factPrefix: string };
      const p = d.factPrefix;
      const who = cid ? `${env.name(cid)}, ` : '';
      if (!dimension) { out.say(`${who}${cid ? plain(measure) : label}${rw}: ${out.v(`${p}.total`)}${info.isRatio && out.has(`${p}.total.den`) ? ` (${out.v(`${p}.total.num`)} / ${out.v(`${p}.total.den`)})` : ''}.`); continue; }
      let rows = d.rows.filter((x) => x.value !== null);
      if (dimension === 'campaign' && scoped) rows = rows.filter((x) => item.campaignIds!.includes(String(x.key)));
      const shown = rows.slice(0, 16);
      const dimWord = dimension === 'campaign' ? 'channel' : dimension.replace(/_/g, ' ');
      const rowLabel = (x: M.MeasureRow) => (dimension === 'day' || dimension === 'week' ? (dimension === 'week' ? 'week of ' : '') + longDate(String(x.key)) : dimension === 'month' && /^\d{4}-\d{2}/.test(String(x.key)) ? longDate(String(x.key).slice(0, 7) + '-01').replace(/^1 /, '') : String(x.label).replace(/_/g, ' '));
      out.say(`${who}${cid ? plain(measure) : label} by ${dimWord}${rw}: ${shown.map((x) => `${rowLabel(x)} ${out.v(`${p}.${String(x.key ?? 'none')}`)}`).join('; ')}${rows.length > shown.length ? '; (more rows in the evidence card)' : ''}.`);
      if (!(dimension === 'campaign' && scoped)) out.say(`Total: ${out.v(`${p}.total`)}.`);
      if (['day', 'week', 'month'].includes(dimension) && rows.length > 1) {
        const sorted = [...rows].sort((a, b) => (b.value as number) - (a.value as number));
        out.say(`Highest: ${rowLabel(sorted[0])} (${out.v(`${p}.${String(sorted[0].key ?? 'none')}`)}); lowest: ${rowLabel(sorted[sorted.length - 1])} (${out.v(`${p}.${String(sorted[sorted.length - 1].key ?? 'none')}`)}).`);
      }
      // "median daily spend": the statistic itself, not only the list (blind review, 27 Nov)
      const statM = /\bmedian\b|\b(?:average|mean|typical)\b/i.exec(env.question);
      if (statM && ['day', 'week', 'month'].includes(dimension) && rows.length > 1 && !info.isRatio) {
        const stat = /median/i.test(statM[0]) ? 'median' : 'mean';
        const sr = await env.call('summarise_values', { stat, fact_ids: rows.slice(0, 120).map((x) => `${p}.${String(x.key ?? 'none')}`), label: `${stat === 'median' ? 'Median' : 'Average'} ${dimWord === 'day' ? 'daily' : dimWord === 'week' ? 'weekly' : 'monthly'} ${plain(measure)}${cid ? ` (${env.name(cid)})` : ''}${rw}`, unit: info.unit === 'inr' ? 'inr' : 'count' });
        out.say(`${stat === 'median' ? 'Median' : 'Average'} per ${dimWord}: ${out.v((sr.data as { factId: string }).factId)} (over every ${dimWord} in the period${stat === 'median' ? ', the middle value when sorted' : ''}${rows.some((x) => x.value === 0) ? ', zero days included' : ''}).`);
      }
      if (['verified_attendees', 'walk_in_attendees'].includes(measure) && ['day', 'week', 'month'].includes(dimension)) out.say('Each person is counted once, on the first day they were admitted; someone who came on both days appears only under the first.');
    }
  }
  if (args.ratio && items.length === 2) {
    const ids2 = items.map((i) => {
      const scoped = !!i.campaignIds?.length;
      const m = resolveMeasure(i.measure, scoped).measure;
      if (M.METRIC_CATALOG[m]?.isRatio || (i.campaignIds?.length ?? 0) > 1) return null;
      return scoped ? (CAMPAIGN_MAP[m] ? `campaign.${i.campaignIds![0]}.${CAMPAIGN_MAP[m]}` : null) : FUNNEL_MAP[m] ? `funnel.${FUNNEL_MAP[m]}` : null;
    });
    if (ids2[0] && ids2[1] && out.num(ids2[0]) && out.num(ids2[1]) != null && !ranged) {
      const [a, b] = ids2 as string[];
      const money = out.f(a)?.unit === 'inr' || out.f(b)?.unit === 'inr';
      const [top, bottom] = money ? (out.f(a)?.unit === 'inr' ? [a, b] : [b, a]) : [b, a];
      if (out.num(bottom)) {
        const r = await env.call('calculate', { expression: 'x / y', variables: { x: top, y: bottom }, label: `${out.f(top)?.label} / ${out.f(bottom)?.label}`, unit: money ? 'inr_per_unit' : 'share' });
        out.say(`One divided by the other: ${out.v((r.data as { factId: string }).factId)} (${out.v(top)} / ${out.v(bottom)}).`);
        if (!money) out.caveat('These two counts come from different grains (platform events against people), so the ratio is indicative.');
      }
    }
  }
  if (items.some((i) => ['session_to_start', 'start_to_registration', 'ctr', 'sessions', 'registration_starts', 'clicks', 'impressions'].includes(i.measure))) out.caveat('Sessions, starts, clicks and impressions are anonymous platform counts, not people; rates built on them are indicative.');
  out.suggest('Show me the show-up rate for every channel.', 'What did each attendee cost us?', 'Where did we lose the registrants who never attended?');
};

const rank: Handler = async (args, env) => {
  const { out } = env;
  const ids = (args.campaignIds as string[]) ?? [];
  const pooled = args.pooled as { group: string[]; rest: boolean } | null;
  let key = args.measure as string | null;
  if (args.change) { await rankChange({ ...args, measure: key }, env); return; }
  if (!key) {
    await env.call('get_leak_ledger');
    key = eventStarted(env) ? 'cost_per_attendee' : 'cost_per_expected_attendee';
    out.say(`You did not name a measure, so I used ${plain(key)}${eventStarted(env) ? '' : ' (attendance does not exist yet on this date)'}.`);
  }
  const { measure } = resolveMeasure(key, true);
  const info = M.METRIC_CATALOG[measure];
  if (!info || !info.dimensions.includes('campaign')) { out.say(`${info?.label ?? key} cannot be compared across channels.`); return; }
  if (!out.measures.includes(measure)) out.measures.push(measure);
  if (['show_rate', 'show_rate_confirmed', 'cost_per_attendee', 'attended_registrations', 'verified_attendees'].includes(measure)) {
    await env.call('get_leak_ledger');
    if (!eventStarted(env)) {
      out.say(`Nobody can have attended yet on this date, so channels cannot be ranked on ${plain(measure)}. The measure that exists before the event is cost per expected attendee, which uses the planned show-up rate.`);
      await rank({ ...args, measure: 'cost_per_expected_attendee', direction: null }, env);
      return;
    }
  }
  const ranged = !!(env.from || env.to);
  let fid: (id: string, part?: 'num' | 'den') => string;
  if (ranged) {
    const q = await env.call('query_measure', { measure, dimension: 'campaign', ...(env.from ? { from: env.from } : {}), ...(env.to ? { to: env.to } : {}) });
    const p = (q.data as { factPrefix: string }).factPrefix;
    fid = (id, part) => `${p}.${id}${part ? '.' + part : ''}`;
  } else {
    await env.call('compare_campaigns', { measure });
    fid = (id, part) => `compare.${measure}.${id}${part ? '.' + part : ''}`;
  }
  const rw = rangeWords(env);
  const all = env.campaigns.map((c) => c.campaignId);
  const unit = info.unit === 'share' ? 'share' : info.unit === 'inr_per_unit' ? 'inr_per_unit' : info.unit === 'inr' ? 'inr' : 'count';
  const pool = async (group: string[], label: string): Promise<string> => {
    const vars: Record<string, string> = {};
    let expr: string;
    if (info.isRatio) {
      group.forEach((id, i) => { vars[`n${i}`] = fid(id, 'num'); vars[`d${i}`] = fid(id, 'den'); });
      expr = `(${group.map((_, i) => `n${i}`).join(' + ')}) / (${group.map((_, i) => `d${i}`).join(' + ')})`;
    } else {
      group.forEach((id, i) => { vars[`v${i}`] = fid(id); });
      expr = group.map((_, i) => `v${i}`).join(' + ');
    }
    const r = await env.call('calculate', { expression: expr, variables: vars, label, unit });
    return (r.data as { factId: string }).factId;
  };

  if (pooled && pooled.group.length >= 1) {
    const rest = all.filter((id) => !pooled.group.includes(id));
    const gName = list(pooled.group.map(env.name));
    const a = pooled.group.length > 1 ? await pool(pooled.group, `${gName} together: ${plain(measure)}${rw}`) : fid(pooled.group[0]);
    const b = await pool(rest, `The other channels together: ${plain(measure)}${rw}`);
    out.say(`${cap(plain(measure))}${rw}: ${gName}${pooled.group.length > 1 ? ' together' : ''} ${out.v(a)}; the other channels together (${list(rest.map(env.name))}) ${out.v(b)}.`);
    if ((out.num(a) ?? 0) > 0 && (out.num(b) ?? 0) > 0 && unit !== 'share') {
      const hi = (out.num(a) as number) >= (out.num(b) as number) ? [a, b] : [b, a];
      const r = await env.call('calculate', { expression: 'x / y', variables: { x: hi[0], y: hi[1] }, label: `Ratio of the two (${plain(measure)})`, unit: 'ratio' });
      out.say(`The ${hi[0] === a ? 'first group' : 'second group'} is ${out.v((r.data as { factId: string }).factId)} the other.`);
    }
    if (info.isRatio) out.caveat('Pooled figures are the ratio of the sums (total spend / total attendees), not an average of the channel figures.');
    out.focus.push(...pooled.group);
    out.suggest(`Why is ${env.name(pooled.group[0])} underperforming?`, 'What should we scale, change or stop?', 'Show me the show-up rate for every channel.');
    return;
  }

  if (ids.length >= 2) {
    out.say(`${cap(plain(measure))}${rw}: ${ids.map((id) => `${env.name(id)} ${out.v(fid(id))}${info.isRatio && out.has(fid(id, 'den')) ? ` (${out.v(fid(id, 'num'))} / ${out.v(fid(id, 'den'))})` : ''}`).join('; ')}.`);
    const [a, b] = [fid(ids[0]), fid(ids[1])];
    const [x, y] = [out.num(a), out.num(b)];
    if (ids.length === 2 && x != null && y != null && x > 0 && y > 0) {
      if (unit === 'share') {
        const r = await env.call('calculate', { expression: 'x - y', variables: x >= y ? { x: a, y: b } : { x: b, y: a }, label: `Gap in ${plain(measure)} (percentage points)`, unit: 'share' });
        out.say(`${env.name(x >= y ? ids[0] : ids[1])} is higher by ${out.v((r.data as { factId: string }).factId).replace('%', ' percentage points')}.`);
      } else {
        const r = await env.call('calculate', { expression: 'x / y', variables: x >= y ? { x: a, y: b } : { x: b, y: a }, label: `${env.name(x >= y ? ids[0] : ids[1])} / ${env.name(x >= y ? ids[1] : ids[0])} (${plain(measure)})`, unit: 'ratio' });
        out.say(`${env.name(x >= y ? ids[0] : ids[1])} is ${out.v((r.data as { factId: string }).factId)} ${env.name(x >= y ? ids[1] : ids[0])}.`);
      }
    }
    out.focus.push(...ids);
    out.suggest(`Why is ${env.name(ids[0])} where it is?`, 'What should we scale, change or stop?', `Where did ${env.name(ids[0])} lose its registrants?`);
    return;
  }

  const have = all.filter((id) => out.num(fid(id)) != null);
  if (!have.length) { out.say(`No channel has a value for ${plain(measure)}${rw} on this date.`); return; }
  const lowerBetter = info.better === 'lower';
  have.sort((p, q) => (out.num(fid(p)) as number) - (out.num(fid(q)) as number));
  const lowVal = out.num(fid(have[0])) as number;
  const highVal = out.num(fid(have[have.length - 1])) as number;
  const lows = have.filter((id) => Math.abs((out.num(fid(id)) as number) - lowVal) < 1e-9);
  const highs = have.filter((id) => Math.abs((out.num(fid(id)) as number) - highVal) < 1e-9);
  const wantWorst = args.direction === 'worst';
  const wantHigh = args.direction === 'high' ? true : args.direction === 'low' ? false : wantWorst ? lowerBetter : !lowerBetter;
  const pick = wantHigh ? highs : lows;
  const other = wantHigh ? lows : highs;
  const word = (hi: boolean) => (info.better ? (hi === !lowerBetter ? 'best' : 'worst') : hi ? 'highest' : 'lowest');
  const withDen = (id: string) => `${out.v(fid(id))}${info.isRatio && out.has(fid(id, 'den')) ? ` (${out.v(fid(id, 'num'))} / ${out.v(fid(id, 'den'))})` : ''}`;
  if (args.yesNo && ids.length === 1) {
    const target = ids[0];
    const pos = (wantHigh ? [...have].reverse() : have).indexOf(target) + 1;
    if (pick.includes(target)) out.say(`Yes: ${env.name(target)} is ${pick.length > 1 ? 'tied for ' : ''}the ${word(wantHigh) === 'best' || word(wantHigh) === 'worst' ? word(wantHigh) : wantHigh ? 'highest' : 'lowest'} on ${plain(measure)}${rw}, at ${out.v(fid(target))}.`);
    else if (pos > 0) out.say(`No: ${env.name(target)} is at ${out.v(fid(target))} on ${plain(measure)}${rw}; ${env.name(pick[0])} is ${wantHigh ? 'higher' : 'lower'} at ${out.v(fid(pick[0]))}.`);
  }
  out.say(`${cap(word(wantHigh))} on ${plain(measure)}${rw}: ${pick.length > 1 ? `${list(pick.map(env.name))}, tied at ${out.v(fid(pick[0]))} (${pick.map((id) => `${env.name(id)} ${withDen(id).replace(/^[^(]*\(|\)$/g, '')}`).join('; ')})` : `${env.name(pick[0])} at ${withDen(pick[0])}`}.`);
  out.say(`${cap(word(!wantHigh))}: ${list(other.map(env.name))} at ${out.v(fid(other[0]))}.`);
  const order = wantHigh ? [...have].reverse() : have;
  out.say(`Full order: ${order.map((id) => `${env.name(id)} ${out.v(fid(id))}`).join('; ')}.`);
  if (['show_rate', 'show_rate_confirmed', 'cost_per_attendee'].includes(measure)) out.caveat('Show-up is known only after the event; this ranking could not have been seen during the campaign.');
  out.focus.push(...pick);
  out.suggest(`Why is ${env.name(pick[0])} ${word(wantHigh) === 'worst' ? 'underperforming' : 'doing well'}?`, 'What should we scale, change or stop?', 'In total, how much money would the stop rule have held back?');
};

/** "Which channel improved most": ranks the change between two equal windows, not the level (blind review, 27 Nov). */
async function rankChange(args: Record<string, any>, env: Env): Promise<void> {
  const { out } = env;
  let key = args.measure as string | null;
  if (!key) { key = 'registrations'; out.say('You did not name a measure, so I used registrations (the measure every channel has every week).'); }
  const { measure } = resolveMeasure(key, true);
  const info = M.METRIC_CATALOG[measure];
  if (!info || !info.dimensions.includes('campaign')) { out.say(`${info?.label ?? key} cannot be compared across channels.`); return; }
  if (!out.measures.includes(measure)) out.measures.push(measure);
  const to = env.to ?? env.scope.asOf;
  const from = env.from ?? addDays(to, -13);
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  const pTo = addDays(from, -1);
  const pFrom = addDays(pTo, -(days - 1));
  const cur = await env.call('query_measure', { measure, dimension: 'campaign', from, to });
  const prev = await env.call('query_measure', { measure, dimension: 'campaign', from: pFrom, to: pTo });
  const cp = (cur.data as { factPrefix: string }).factPrefix;
  const pp = (prev.data as { factPrefix: string }).factPrefix;
  const unit = info.unit === 'share' ? 'share' : info.unit === 'inr_per_unit' ? 'inr_per_unit' : info.unit === 'inr' ? 'inr' : 'count';
  const rows: { id: string; d: string; diff: number }[] = [];
  for (const c of env.campaigns) {
    const a = `${cp}.${c.campaignId}`; const b = `${pp}.${c.campaignId}`;
    if (out.num(a) == null || out.num(b) == null) continue;
    const r = await env.call('calculate', { expression: 'a - b', variables: { a, b }, label: `${c.campaignName}: change in ${plain(measure)} (${longDate(from)} to ${longDate(to)} against the same number of days before)`, unit });
    rows.push({ id: c.campaignId, d: (r.data as { factId: string }).factId, diff: (r.data as { value: number }).value });
  }
  if (!rows.length) { out.say(`No channel has ${plain(measure)} in both periods, so there is no change to rank.`); return; }
  const lowerBetter = info.better === 'lower';
  const worse = /\bworsen\w*|\bdeteriorat\w*|\bdeclin\w*|\bfell\b|\bfallen\b|\bslipped\b|\bgot worse\b|\b(?:biggest|largest|most) (?:fall|decline)\b/i.test(env.question);
  rows.sort((x, y) => (lowerBetter ? x.diff - y.diff : y.diff - x.diff));
  if (worse) rows.reverse();
  const fmtRow = (r: { id: string; d: string }) => `${env.name(r.id)} ${out.v(`${pp}.${r.id}`)} to ${out.v(`${cp}.${r.id}`)} (change ${out.v(r.d)})`;
  const noneBetter = !worse && (lowerBetter ? rows[0].diff >= 0 : rows[0].diff <= 0);
  out.say(`${worse ? 'Worst change' : noneBetter ? 'No channel improved; the smallest fall' : 'Most improved'} on ${plain(measure)}, ${longDate(from)} to ${longDate(to)} against the same number of days before (${longDate(pFrom)} to ${longDate(pTo)}): ${fmtRow(rows[0])}.`);
  out.say(`All channels, ${worse ? 'worst' : 'best'} change first: ${rows.map(fmtRow).join('; ')}.`);
  if (lowerBetter) out.say(`For ${plain(measure)} a fall is an improvement.`);
  if (days < 21) out.caveat('Two short windows: small counts move a lot from week to week, so read this as a signal, not a trend.');
  out.focus.push(rows[0].id);
  out.suggest(`Why did ${env.name(rows[0].id)} change?`, 'Show weekly registrations by channel.', 'What should we scale, change or stop?');
}

/** "How many registrations do we need for 3,000 attendees?" Back-solves from a show-up rate, with the working shown. */
const need: Handler = async (args, env) => {
  const { out } = env;
  const target = args.target as number;
  const cid = (args.campaignId as string | null) ?? null;
  await env.call('get_funnel');
  if (cid) await env.call('get_campaign_metrics');
  const rateRef: string | number = args.rate != null ? (args.rate as number) : cid ? `campaign.${cid}.showRate` : 'funnel.showRate';
  if (typeof rateRef === 'string' && !out.num(rateRef)) { out.say('There is no observed show-up rate on this date (the event has not happened yet), so I cannot work back from attendees to registrations. Name a show-up rate, for example "at 70% show-up".'); return; }
  const rateWords = typeof rateRef === 'number' ? `the ${Math.round(rateRef * 1000) / 10}% show-up rate you gave` : cid ? `${env.name(cid)}'s show-up rate of ${out.v(rateRef)}` : `this season's show-up rate of ${out.v(rateRef)} (${out.v('funnel.attendeesRegistered')} of ${out.v('funnel.registrations')} registrations attended)`;
  const plain1 = await env.call('calculate', { expression: 't / s', variables: { t: target, s: rateRef }, label: `Registrations needed for ${target} attendees, all from registrations`, unit: 'count', decimals: 0 });
  const n1 = (plain1.data as { factId: string }).factId;
  out.say(`About ${out.v(n1)} registrations: ${target.toLocaleString('en-IN')} attendees / ${rateWords} = ${out.v(n1)}.`);
  let used = n1;
  if (!cid && out.num('funnel.attendeesWalkin')) {
    const w = await env.call('calculate', { expression: '(t - w) / s', variables: { t: target, w: 'funnel.attendeesWalkin', s: rateRef }, label: `Registrations needed for ${target} attendees if walk-ins repeat`, unit: 'count', decimals: 0 });
    used = (w.data as { factId: string }).factId;
    out.say(`If walk-ins repeat this season's ${out.v('funnel.attendeesWalkin')}, about ${out.v(used)}: (${target.toLocaleString('en-IN')} − ${out.v('funnel.attendeesWalkin')}) / ${typeof rateRef === 'number' ? `${Math.round(rateRef * 1000) / 10}%` : out.v(rateRef)}.`);
  }
  const have = cid ? `campaign.${cid}.regs` : 'funnel.registrations';
  const gap = await env.call('calculate', { expression: 'n - h', variables: { n: used, h: have }, label: 'Registrations needed beyond this season', unit: 'count', decimals: 0 });
  out.say(`That is ${out.v((gap.data as { factId: string }).factId)} more than the ${out.v(have)} registrations ${cid ? env.name(cid) + ' brought' : 'this season brought'}.`);
  const cpr = cid ? `campaign.${cid}.costPerRegistration` : 'funnel.costPerRegistration';
  if (out.num(cpr)) {
    const money = await env.call('calculate', { expression: 'n * c', variables: { n: used, c: cpr }, label: 'Marketing spend at this season\'s cost per registration', unit: 'inr' });
    out.say(`At this season's ${out.v(cpr)} per registration that is about ${out.v((money.data as { factId: string }).factId)} of marketing spend (straight-line; cost per registration usually rises as a channel is pushed harder).`);
  }
  out.assume('Back-solved at a fixed show-up rate and a fixed cost per registration; both are this season\'s figures, not forecasts.');
  out.suggest('What if show-up were 75%?', 'What does the target ladder look like?', 'Show me the show-up rate for every channel.');
};

/** "What if show-up were 75%?" Attendees and cost per attendee at a different show-up rate. */
const showup: Handler = async (args, env) => {
  const { out } = env;
  const rate = args.rate as number;
  const cid = (args.campaignId as string | null) ?? null;
  await env.call('get_funnel');
  await env.call('get_leak_ledger');
  if (cid) await env.call('get_campaign_metrics');
  const pct = `${Math.round(rate * 1000) / 10}%`;
  if (cid) {
    const a = await env.call('calculate', { expression: 'r * s', variables: { r: `campaign.${cid}.regs`, s: rate }, label: `${env.name(cid)} attendees at ${pct} show-up`, unit: 'count', decimals: 0 });
    const aId = (a.data as { factId: string }).factId;
    out.say(`Hypothetical: at ${pct} show-up, ${env.name(cid)}'s ${out.v(`campaign.${cid}.regs`)} registrations give about ${out.v(aId)} attendees, against ${out.v(`campaign.${cid}.attended`)} actual (${out.v(`campaign.${cid}.showRate`)}).`);
    const c = await env.call('calculate', { expression: 'm / a', variables: { m: `campaign.${cid}.spend`, a: aId }, label: `${env.name(cid)} cost per attendee at ${pct} show-up`, unit: 'inr_per_unit' });
    out.say(`Cost per attendee would be ${out.v((c.data as { factId: string }).factId)} (${out.v(`campaign.${cid}.spend`)} / ${out.v(aId)}), against ${out.v(`campaign.${cid}.costPerAttendee`)} actual.`);
    out.focus.push(cid);
  } else {
    const a = await env.call('calculate', { expression: 'r * s + w', variables: { r: 'funnel.registrations', s: rate, w: 'funnel.attendeesWalkin' }, label: `Verified attendees at ${pct} show-up, walk-ins unchanged`, unit: 'count', decimals: 0 });
    const aId = (a.data as { factId: string }).factId;
    out.say(`Hypothetical: at ${pct} show-up, ${out.v('funnel.registrations')} registrations x ${pct} + ${out.v('funnel.attendeesWalkin')} walk-ins = about ${out.v(aId)} verified attendees, against ${out.v('funnel.verifiedAttendees')} actual (show-up was ${out.v('funnel.showRate')}).`);
    const d = await env.call('calculate', { expression: 'a - v', variables: { a: aId, v: 'funnel.verifiedAttendees' }, label: 'Change in verified attendees', unit: 'count', decimals: 0 });
    const dv = (d.data as { value: number }).value;
    if (dv < 0) { const f = await env.call('calculate', { expression: 'v - a', variables: { a: aId, v: 'funnel.verifiedAttendees' }, label: 'Fewer verified attendees', unit: 'count', decimals: 0 }); out.say(`That is ${out.v((f.data as { factId: string }).factId)} fewer.`); }
    else out.say(`That is ${out.v((d.data as { factId: string }).factId)} more.`);
    const c = await env.call('calculate', { expression: 'm / a', variables: { m: 'funnel.spend', a: aId }, label: `Cost per verified attendee at ${pct} show-up`, unit: 'inr_per_unit' });
    out.say(`Cost per verified attendee would be ${out.v((c.data as { factId: string }).factId)} (${out.v('funnel.spend')} / ${out.v(aId)}), against ${out.v('funnel.costPerVerifiedAttendee')} actual.`);
  }
  out.say('This is a what-if on the same registrations and spend, not a forecast.');
  out.assume(`Hypothetical show-up rate of ${pct}, typed in the question.`);
  out.suggest('How many registrations do we need for 3,000 attendees?', 'Show me the show-up rate for every channel.', 'Where did we lose the registrants who never attended?');
};

function validReadings(env: Env, id: string): string[] {
  const ids: string[] = [];
  for (const k of env.ctx.facts.keys()) if (k.startsWith(`stop.${id}.reading.`)) ids.push(k);
  return ids.sort();
}

/** One channel's stop-rule standing, in two or three sentences. */
function stopLines(env: Env, id: string, opts: { why?: boolean; nReadings?: number | null; savings?: boolean }): void {
  const { out } = env;
  const n = env.name(id);
  const p = `stop.${id}`;
  const readings = validReadings(env, id);
  const stopLine = out.num('stop.line.stop') ?? Infinity;
  const stopped = out.has(`${p}.firedOn`);
  if (stopped) {
    const fired = out.str(`${p}.firedOn`) as string;
    const at = `${p}.reading.${fired}`;
    const prev = `${p}.reading.${addDays(fired, -7)}`;
    const pair = out.f(at) && out.f(prev) ? ` (${out.v(prev)}, then ${out.v(at)})` : '';
    out.say(`${n} is stopped. It was stopped on ${out.v(`${p}.firedOn`)}, the second Sunday in a row with a weekly reading over the ${out.v('stop.line.stop')} stop line${pair}. It stays stopped until someone reopens it.`);
    if (opts.why) {
      const over = readings.filter((r) => (out.num(r) as number) > stopLine);
      out.say(`Weekly readings over the line so far: ${over.map((r) => out.v(r)).join(', ')}${out.has(`${p}.lastReadingDate`) ? ` (latest reading on ${out.v(`${p}.lastReadingDate`)})` : ''}.`);
      out.say('A reading is cost per expected attendee over the last four weeks = net spend / (registrations x planned show-up rate). No gate data is used, so this was visible at the time.');
    } else if (out.has(`${p}.lastReadingDate`) && out.str(`${p}.lastReadingDate`) !== fired) {
      out.say(`Latest weekly reading: ${out.v(`${p}.lastReading`)} on ${out.v(`${p}.lastReadingDate`)}.`);
    }
    {
      if (env.scope.asOf >= M.DATA_END || out.num(`${p}.unspentAfterFire`) === out.num(`${p}.spentAfterFireToAsOf`)) out.say(`Net spend dated after the stop: ${out.v(`${p}.unspentAfterFire`)} (through the latest data; this is what the rule would have held back).`);
      else out.say(`Net spend dated after the stop, up to the date viewed: ${out.v(`${p}.spentAfterFireToAsOf`)}.`);
    }
  } else if (out.str(`${p}.status`) === 'no reading yet' || !out.has(`${p}.lastReading`)) {
    out.say(`${n} is not stopped. It has no weekly reading that counts yet (a reading needs at least ${out.v('stop.minWindowRegs')} registrations in the last four weeks).`);
  } else {
    const last = out.num(`${p}.lastReading`) as number;
    const scale = out.num('stop.line.scale') ?? 0;
    const where = last > stopLine ? `over the ${out.v('stop.line.stop')} stop line` : last <= scale ? `at or under the ${out.v('stop.line.scale')} scale line` : `between the ${out.v('stop.line.scale')} scale line and the ${out.v('stop.line.stop')} stop line (change band)`;
    const lastId = `${p}.reading.${out.str(`${p}.lastReadingDate`)}`;
    const idx = readings.indexOf(lastId);
    const before = idx > 0 ? readings[idx - 1] : null;
    const reopened = out.has(`${p}.reopenedOn`) ? ` It was reopened on ${out.v(`${p}.reopenedOn`)}.` : '';
    const beforeOver = before ? (out.num(before) as number) > stopLine : false;
    out.say(`${n} is not stopped.${reopened} Latest weekly reading: ${out.v(`${p}.lastReading`)} on ${out.v(`${p}.lastReadingDate`)}, ${where}${before ? `; the reading before it was ${out.v(before)}${beforeOver ? ' (over the stop line)' : last > stopLine ? ' (not over the stop line)' : ''}` : ''}.`);
    const everOver = readings.some((r) => (out.num(r) as number) > stopLine);
    if (everOver && !opts.nReadings) out.say(`All its weekly readings so far, oldest first: ${readings.map((r) => out.v(r)).join(', ')}. It has been over the stop line, but never on two Sundays in a row with a reading that counts, which is what a stop needs.`);
    else if (last > stopLine) out.say('One reading over the line is not a stop: the rule needs two Sundays in a row over it.');
    if (out.has(`${p}.todayValue`) && env.scope.asOf !== out.str(`${p}.lastReadingDate`)) out.say(`Over the last four weeks to ${longDate(env.scope.asOf)} it stands at ${out.v(`${p}.todayValue`)} per expected attendee.`);
  }
  if (opts.nReadings && !(stopped && opts.why)) {
    const lastN = readings.slice(-opts.nReadings);
    if (lastN.length) out.say(`Its last ${lastN.length === 1 ? 'weekly reading' : `${lastN.length === opts.nReadings ? '' : ''}weekly readings, oldest first,`} ${lastN.length === 1 ? 'was' : 'were'} ${list(lastN.map((r) => out.v(r)))}${out.has(`${p}.lastReadingDate`) ? `; the latest was on ${out.v(`${p}.lastReadingDate`)}` : ''}.`);
  }
}

const stop: Handler = async (args, env) => {
  const { out } = env;
  await env.call('get_stop_rule');
  const ids = (args.campaignIds as string[]) ?? [];
  const all = env.campaigns.map((c) => c.campaignId);
  const stoppedIds = all.filter((id) => out.has(`stop.${id}.firedOn`));
  if (args.explain && !ids.length) {
    out.say(`The stop rule reads each channel every Sunday: cost per expected attendee over the last four weeks = net spend / (registrations x planned show-up rate). At or under ${out.v('stop.line.scale')}: scale. Up to ${out.v('stop.line.stop')}: change one thing and read again. Over ${out.v('stop.line.stop')} on two Sundays in a row: stop, and it stays stopped until someone reopens it. A reading counts only with at least ${out.v('stop.minWindowRegs')} registrations in the window.`);
    out.caveat('The lines were calibrated on the 2025 season; they are not validated on a second season.');
  }
  if (args.savings && !ids.length) {
    if (!stoppedIds.length) out.say('No channel is stopped on this date, so the stop rule holds nothing back.');
    else {
      out.say(`The stop rule would have held back ${out.v('stop.totalUnspentAfterFire')} in total: ${stoppedIds.map((id) => `${env.name(id)} ${out.v(`stop.${id}.unspentAfterFire`)} (stopped on ${out.v(`stop.${id}.firedOn`)})`).join('; ')}.`);
      out.say('That is net spend dated after each stop, through the latest data, so it is a hindsight figure; the stops themselves used only spend and registrations known at the time.');
    }
    out.focus.push(...stoppedIds);
  } else if (args.list || (!ids.length && !args.explain)) {
    if (!stoppedIds.length) out.say('No channel is stopped on this date.');
    for (const id of stoppedIds) if (!ids.includes(id)) stopLines(env, id, { why: !!args.why, savings: !!args.savings });
    if (!ids.length && !args.list) {
      const others = all.filter((id) => !stoppedIds.includes(id) && out.has(`stop.${id}.lastReading`));
      if (others.length) out.say(`Not stopped, latest weekly reading: ${others.map((id) => `${env.name(id)} ${out.v(`stop.${id}.lastReading`)}`).join('; ')}.`);
    }
    out.focus.push(...stoppedIds);
  }
  for (const id of ids) { stopLines(env, id, { why: !!args.why, nReadings: (args.nReadings as number) ?? null, savings: !!args.savings }); if (!out.focus.includes(id)) out.focus.push(id); }
  if (out.focus.length) out.taskHint = `Review ${env.name(out.focus[0])} spend against the stop rule`;
  out.assume('The scale and stop lines are assumptions calibrated on the 2025 season, not validated.');
  const who = ids[0] ?? stoppedIds[0];
  out.suggest(who ? `Why is ${env.name(who)} ${out.has(`stop.${who}.firedOn`) ? 'stopped' : 'not stopped'}?` : 'How does the stop rule work?', 'In total, how much money would the stop rule have held back?', who ? `Create a task to review ${env.name(who)} spend.` : 'What should we scale, change or stop?');
};

const release: Handler = async (args, env) => {
  const { out } = env;
  await env.call('get_release_test');
  let weeks = ((args.weeks as number[]) ?? []).filter((w) => out.f(`release.wk${w}.status`));
  if (!weeks.length) weeks = [4, 6].filter((w) => out.f(`release.wk${w}.status`));
  for (const w of weeks) {
    const p = `release.wk${w}`;
    const status = out.str(`${p}.status`);
    const yn = args.yesNo ? (status === 'released' ? 'Yes. ' : status === 'not released' ? 'No. ' : '') : '';
    if (status === 'pending') { out.say(`Week-${out.v(`${p}.week`)} checkpoint (Sunday ${out.v(`${p}.sunday`)}): pending. That Sunday is after the date being viewed, so the test has not been read yet.`); continue; }
    out.say(`${yn}Week-${out.v(`${p}.week`)} checkpoint (Sunday ${out.v(`${p}.sunday`)}): ${status === 'released' ? 'released (passed)' : 'not released (the test fails)'}.`);
    const c = out.str(`${p}.costOk`) === 'yes';
    out.say(`Cost: pooled cost per registration over the last four weeks was ${out.v(`${p}.prevReading`)} the Sunday before (line ${out.v(`${p}.prevLine`)}) and ${out.v(`${p}.reading`)} on the checkpoint Sunday (line ${out.v(`${p}.line`)}): ${c ? 'both at or under their lines' : 'over the line on at least one of the two Sundays'}.`);
    const pc = out.str(`${p}.paceOk`) === 'yes';
    out.say(`Pace: ${out.v(`${p}.cumRegs`)} registrations by that Sunday against a goal of ${out.v(`${p}.regGoal`)} is ${out.v(`${p}.paceShare`)}; ${out.v(`${p}.paceNeededShare`)} was needed: ${pc ? 'met' : 'missed'}.`);
  }
  out.assume('The release lines are the 2025 pooled cost per registration for the same season week with a fixed margin, so the 2025 Original passes the cost condition by construction. Calibrated on 2025, not validated.');
  out.caveat('Pooled over the relationship channels only (Paid Social and Creator Partners are left out).');
  out.suggest('What does the target ladder look like for a budget of Rs 6,00,000?', 'Which channels are stopped today?', 'How far did we get against the visitor goal?');
};

const targets: Handler = async (args, env) => {
  const { out } = env;
  await env.call('get_targets_and_pace');
  const t = new Set((args.topics as string[]) ?? []);
  if (!t.size) ['goal', 'attain', 'budget', 'used', 'projection'].forEach((x) => t.add(x));
  if (!out.has('targets.version')) { out.say('No targets version is in force yet on this date.'); return; }
  const since = `targets version "${out.v('targets.version')}", in force since ${out.v('targets.effectiveDay')}`;
  let cited = false;
  const cite = () => { if (cited) return ''; cited = true; return ` (${since})`; };
  const started = (out.num('targets.daysToEvent') ?? 1) <= 0;
  if (t.has('goal')) out.say(`Visitor goal: ${out.v('targets.goalVisitors')}${cite()}.`);
  if (t.has('regGoal')) {
    out.say(`Registration goal: ${out.v('targets.goalRegs')}${cite()}; registrations to date: ${out.v('targets.registrations')} (${out.v('targets.attainment.registrations')} of the goal).`);
    if (started && GAP_ASK.test(env.question) && (out.num('targets.goalRegs') ?? 0) > (out.num('targets.registrations') ?? 0)) {
      const gr = await env.call('calculate', { expression: 'g - r', variables: { g: 'targets.goalRegs', r: 'targets.registrations' }, label: 'Registrations short of the registration goal', unit: 'count' });
      out.say(`The registration goal was missed by ${out.v((gr.data as { factId: string }).factId)}.`);
    }
    if (!started && (out.num('targets.goalRegs') ?? 0) > (out.num('targets.registrations') ?? 0)) {
      const gapCalc = await env.call('calculate', { expression: 'g - r', variables: { g: 'targets.goalRegs', r: 'targets.registrations' }, label: 'Registrations still needed to reach the goal', unit: 'count' });
      out.say(`Still needed: ${out.v((gapCalc.data as { factId: string }).factId)} registrations, with ${out.v('targets.daysToEvent')} days to the event.`);
    }
  }
  if (t.has('attain')) {
    if (started) {
      out.say(`Verified attendees: ${out.v('targets.verifiedAttendees')}, which is ${out.v('targets.attainment.visitors')} of the visitor goal of ${out.v('targets.goalVisitors')}${cite()}.`);
      // "by how much did we miss the goal": state the gap (fresh-question miss, 27 Nov)
      if (GAP_ASK.test(env.question)) {
        const goal = out.num('targets.goalVisitors') ?? 0; const got = out.num('targets.verifiedAttendees') ?? 0;
        const g = await env.call('calculate', { expression: goal >= got ? 'g - a' : 'a - g', variables: { g: 'targets.goalVisitors', a: 'targets.verifiedAttendees' }, label: goal >= got ? 'Verified attendees short of the visitor goal' : 'Verified attendees above the visitor goal', unit: 'count' });
        out.say(goal >= got ? `The goal was missed by ${out.v((g.data as { factId: string }).factId)} verified attendees.` : `The goal was beaten by ${out.v((g.data as { factId: string }).factId)} verified attendees.`);
      }
    }
    else out.say(`Nobody has attended yet (the event starts on ${out.v('targets.event.startDay')}), so attainment against the visitor goal of ${out.v('targets.goalVisitors')}${cite()} cannot be measured on this date. Registrations to date: ${out.v('targets.registrations')}, which is ${out.v('targets.attainment.registrations')} of the registration goal.`);
  }
  if (t.has('budget') || t.has('used') || t.has('remaining')) {
    const parts = [`Approved budget: ${out.v('targets.budget')}${cite()}.`];
    // "what was the budget before it was raised": lead with the earlier version (fresh-question miss, 27 Nov)
    if (BEFORE_RAISE_ASK.test(env.question) && out.has('targets.v1.budget') && out.has('targets.v2.budget')) {
      parts.unshift(`Before it was raised, the budget was ${out.v('targets.v1.budget')} under "${out.v('targets.v1.name')}" (from ${out.v('targets.v1.effectiveDay')}); it went to ${out.v('targets.v2.budget')} under "${out.v('targets.v2.name')}" from ${out.v('targets.v2.effectiveDay')}.`);
    }
    if (t.has('used') || t.has('remaining')) parts.push(`Net spend to date: ${out.v('targets.spend')}, which is ${out.v('targets.usedShare')} of the budget; ${out.v('targets.remaining')} is left.`);
    out.say(parts.join(' '));
  }
  if (t.has('projection')) {
    out.say(`Projected attendees: ${out.v('targets.projectedAttendees')} = ${out.v('targets.registrations')} registrations to date x ${out.v('targets.planShowRate')} planned show-up rate; that is ${out.v('targets.projectedAttainment')} of the visitor goal${t.has('goal') || t.has('attain') ? '' : ` of ${out.v('targets.goalVisitors')}`}.`);
    out.assume('The projection uses the planned show-up rate (visitor goal / registration goal). It is a target-based projection, not a forecast of behaviour.');
  }
  if (t.has('planRate')) out.say(`Planned show-up rate: ${out.v('targets.planShowRate')} = visitor goal ${out.v('targets.goalVisitors')} / registration goal ${out.v('targets.goalRegs')}${cite()}. It is a target, not observed behaviour.`);
  if (t.has('event')) out.say(`The event runs from ${out.v('targets.event.startDay')} to ${out.v('targets.event.endDay')}. ${started ? 'On the date being viewed it has already started or finished.' : `That is ${out.v('targets.daysToEvent')} days after the date being viewed.`}`);
  if (t.has('versions')) {
    const n = [1, 2, 3].filter((i) => out.f(`targets.v${i}.name`));
    out.say(`Targets versions in force so far: ${n.map((i) => `"${out.v(`targets.v${i}.name`)}" from ${out.v(`targets.v${i}.effectiveDay`)} (visitor goal ${out.v(`targets.v${i}.goalVisitors`)}, registration goal ${out.v(`targets.v${i}.goalRegs`)}, budget ${out.v(`targets.v${i}.budget`)})`).join('; ')}.`);
  }
  out.suggest('How many attendees are we projecting?', 'Which channels are stopped today?', 'What should we scale, change or stop?');
};

const funnel: Handler = async (args, env) => {
  const { out } = env;
  await env.call('get_funnel');
  const att = out.num('funnel.verifiedAttendees') ?? 0;
  out.say(`Landing-page sessions to registration starts: ${out.v('funnel.sessionToStart')} (${out.v('funnel.regStarts')} of ${out.v('funnel.sessions')}).`);
  out.say(`Registration starts to registrations: ${out.v('funnel.startToRegistration')} (${out.v('funnel.registrations')} of ${out.v('funnel.regStarts')}).`);
  out.say(`Registrations to confirmed: ${out.v('funnel.confirmRate')} (${out.v('funnel.confirmed')}).`);
  if (att > 0) out.say(`Registrations to attended: ${out.v('funnel.showRate')} (${out.v('funnel.attendeesRegistered')} of ${out.v('funnel.registrations')}); with ${out.v('funnel.attendeesWalkin')} walk-ins, ${out.v('funnel.verifiedAttendees')} verified attendees in all.`);
  else out.say('Registrations to attended: not measurable yet; nobody can attend before the event.');
  if (args.bottleneck) {
    const steps: [string, string][] = [['sessions to registration starts', 'funnel.sessionToStart'], ['registration starts to registrations', 'funnel.startToRegistration']];
    if (att > 0) steps.push(['registrations to attended', 'funnel.showRate']);
    steps.sort((a, b) => (out.num(a[1]) ?? 1) - (out.num(b[1]) ?? 1));
    out.say(`The step that keeps the smallest share is ${steps[0][0]} (${out.v(steps[0][1])}).`);
    out.caveat('The smallest-share step is not automatically the best place to act: early steps count anonymous sessions, most of which never intended to register.');
  }
  out.caveat('The first two rates are built on anonymous event counts (sessions and starts), not on people, so they are indicative, not person-level conversion.');
  out.suggest('Where did we lose the registrants who never attended?', 'Show me the show-up rate for every channel.', 'Which channel is worst at turning registrations into attendees?');
};

const leak: Handler = async (args, env) => {
  const { out } = env;
  await env.call('get_leak_ledger');
  const ids = (args.campaignIds as string[]) ?? [];
  const all = env.campaigns.map((c) => c.campaignId);
  if (!eventStarted(env)) {
    out.say(`The event has not started on this date, so nobody has attended yet and no-shows cannot be counted. Registration statuses so far: ${out.v('leak.total.registrations')} registrations, of which ${out.v('leak.total.cancelled')} cancelled, ${out.v('leak.total.waitlisted')} waitlisted and ${out.v('leak.total.interested')} still only interested.`);
    return;
  }
  const row = (p: string, who: string) => `${who}${out.v(`${p}.notAttended`)} registrants did not attend: ${out.v(`${p}.confirmedNoShow`)} were confirmed and did not attend (${out.v(`${p}.confirmedNeverAtGate`)} never came to the gate; ${out.v(`${p}.confirmedAtGate`)} reached the gate but were denied or left unverified), ${out.v(`${p}.cancelled`)} cancelled, ${out.v(`${p}.waitlisted`)} were still waitlisted and ${out.v(`${p}.interested`)} still only interested.`;
  if (args.gate) {
    const scope = ids.length ? ids : ['total'];
    for (const s of scope) {
      const p = `leak.${s}`;
      out.say(`${s === 'total' ? '' : env.name(s) + ': '}${out.v(`${p}.confirmedAtGate`)} confirmed registrants reached the gate and were not admitted: ${out.v(`${p}.gateDenied`)} denied and ${out.v(`${p}.gatePendingUnverified`)} left pending or unverified.`);
    }
    if (!ids.length) {
      const from = all.filter((id) => (out.num(`leak.${id}.confirmedAtGate`) ?? 0) > 0);
      if (from.length === 1) out.say(`All of them came through ${env.name(from[0])}.`);
      else if (from.length) out.say(`By channel: ${from.map((id) => `${env.name(id)} ${out.v(`leak.${id}.confirmedAtGate`)}`).join('; ')}.`);
      out.focus.push(...from);
    }
    if (!ids.length) { await env.call('get_exclusions'); out.say(`Across everyone at the gate, not only confirmed registrants, ${out.v('excl.checkins_denied')} check-ins were denied and ${out.v('excl.checkins_pending_unverified')} were left pending or unverified.`); }
    out.taskHint = 'Write the gate-desk plan for next edition';
  } else if (args.stuck) {
    const s = await env.call('calculate', { expression: 'w + i', variables: { w: 'leak.total.waitlisted', i: 'leak.total.interested' }, label: 'Registrations still waitlisted or only interested', unit: 'count' });
    out.say(`${out.v((s.data as { factId: string }).factId)} registrations never got a yes or a no: ${out.v('leak.total.waitlisted')} still waitlisted and ${out.v('leak.total.interested')} still only interested.`);
    out.taskHint = 'Clear everyone still waitlisted or only interested';
  } else if (ids.length) {
    for (const id of ids) out.say(row(`leak.${id}`, `${env.name(id)}: `));
    out.focus.push(...ids);
  } else {
    out.say(row('leak.total', ''));
    if (args.byChannel) {
      const sorted = [...all].sort((a, b) => (out.num(`leak.${b}.notAttended`) ?? 0) - (out.num(`leak.${a}.notAttended`) ?? 0));
      out.say(`By channel (did not attend / registrations): ${sorted.map((id) => `${env.name(id)} ${out.v(`leak.${id}.notAttended`)} / ${out.v(`leak.${id}.registrations`)}`).join('; ')}.`);
    }
  }
  out.suggest('Which channel were the ones turned away at the gate from?', 'Which channel is worst at turning registrations into attendees?', 'Create a task to clear everyone still waitlisted or only interested.');
};

const quality: Handler = async (_args, env) => {
  const { out } = env;
  await env.call('get_exclusions');
  await env.call('get_funnel');
  out.say(`Correct counts: ${out.v('funnel.identifiedPeople')} identified people, ${out.v('funnel.registrations')} registrations, ${out.v('funnel.verifiedAttendees')} verified attendees. Naive counts of raw rows: ${out.v('raw.people')} people rows, ${out.v('raw.registrations')} registration rows, ${out.v('raw.checkins')} check-in rows.`);
  out.say(`What the rules remove: ${out.v('excl.non_external_people')} people who are internal, staff or test accounts (with ${out.v('excl.non_external_registrations')} registrations and ${out.v('excl.checkins_admitted_verified_non_external')} verified admissions); repeated import rows (${out.v('excl.dup_checkins')} check-in rows, ${out.v('excl.dup_reg_history')} status-history rows, ${out.v('excl.dup_daily_marketing')} daily-marketing rows); ${out.v('excl.checkins_denied')} denied check-ins and ${out.v('excl.checkins_pending_unverified')} pending or unverified ones.`);
  out.say('Attendance counts distinct people, not scans: one person scanned on both days is one attendee. Raw rows are never deleted; the rules are applied when a number is computed.');
  out.caveat('Raw row counts are for the whole table and do not follow the date being viewed.');
  out.suggest('How many people actually attended the festival?', 'Which channel were the ones turned away at the gate from?', 'How many registrations did we get, and how many were confirmed?');
};

const tasks: Handler = async (args, env) => {
  const { out } = env;
  const a: Record<string, unknown> = {};
  if (args.status) a.status = args.status;
  if (args.owner) a.owner = args.owner;
  if (args.campaignId) a.campaign = args.campaignId;
  if (args.overdue) a.due_by = env.scope.asOf;
  const r = await env.call('list_tasks', a);
  let rows = (r.data as M.TasksResult).tasks;
  if (args.overdue || args.open) rows = rows.filter((t) => t.status === 'todo' || t.status === 'doing');
  const what = [args.overdue ? 'overdue' : args.open ? 'open' : args.status ? String(args.status) : '', 'task'].filter(Boolean).join(' ');
  if (!rows.length) { out.say(`There are no ${what}s${args.owner ? ` for ${args.owner}` : ''}${args.campaignId ? ` on ${env.name(String(args.campaignId))}` : ''}.`); out.use('tasks.count'); }
  else {
    out.say(`${rows.length === 1 ? `One ${what}` : `${what[0].toUpperCase() + what.slice(1)}s`}${args.owner ? ` for ${args.owner}` : ''}${args.campaignId ? ` on ${env.name(String(args.campaignId))}` : ''}:`);
    for (const t of rows.slice(0, 8)) out.say(`- Task ${out.v(`tasks.${t.id}.id`)}: ${out.v(`tasks.${t.id}.title`)}; owner ${t.owner ? out.v(`tasks.${t.id}.owner`) : 'not set'}; due ${t.dueDate ? out.v(`tasks.${t.id}.dueDate`) : 'not set'}; ${out.v(`tasks.${t.id}.status`)}${t.campaignName ? `; ${t.campaignName}` : ''}.`);
    if (rows.length > 8) out.say('More tasks are on the Execute screen.');
  }
  out.caveat('Tasks are shared by the Original and the Working copy and are not affected by the date being viewed.');
  out.suggest('Which channels are stopped today?', 'Create a task to review Creator Partners spend.', 'What should we scale, change or stop?');
};

const why: Handler = async (args, env) => {
  const { out } = env;
  const ids = (args.campaignIds as string[]) ?? [];
  await env.call('get_leak_ledger');
  await env.call('get_funnel');
  await env.call('get_campaign_metrics');
  await env.call('get_stop_rule');
  const started = eventStarted(env);
  const all = env.campaigns.map((c) => c.campaignId);
  if (!ids.length) {
    await env.call('get_targets_and_pace');
    out.say(started ? `Where the season stands: ${out.v('targets.verifiedAttendees')} verified attendees against a visitor goal of ${out.v('targets.goalVisitors')} (${out.v('targets.attainment.visitors')}), on ${out.v('targets.usedShare')} of the budget.` : `Where the season stands: ${out.v('targets.registrations')} registrations (${out.v('targets.attainment.registrations')} of the goal) on ${out.v('targets.usedShare')} of the budget; nobody can have attended yet.`);
    out.say('Evidence for a problem:');
    if (started) {
      const sorted = [...all].sort((a, b) => (out.num(`campaign.${a}.showRate`) ?? 1) - (out.num(`campaign.${b}.showRate`) ?? 1));
      out.say(`- Show-up differs widely by channel: lowest ${sorted.slice(0, 2).map((id) => `${env.name(id)} ${out.v(`campaign.${id}.showRate`)}`).join(' and ')}; highest ${env.name(sorted[sorted.length - 1])} ${out.v(`campaign.${sorted[sorted.length - 1]}.showRate`)}; all channels ${out.v('funnel.showRate')}.`);
      out.say(`- ${out.v('leak.total.notAttended')} registrants did not attend; ${out.v('leak.total.confirmedNoShow')} of them had confirmed.`);
    }
    const stopped = all.filter((id) => out.has(`stop.${id}.firedOn`));
    out.say(stopped.length ? `- Stopped by the stop rule: ${stopped.map((id) => `${env.name(id)} (since ${out.v(`stop.${id}.firedOn`)})`).join('; ')}.` : '- No channel is stopped by the stop rule on this date.');
    out.say('Evidence against, and limits:');
    out.say(`- Cost per registration alone does not separate the channels well: it runs from ${(() => { const s = [...all].filter((id) => out.num(`campaign.${id}.costPerRegistration`) != null).sort((a, b) => (out.num(`campaign.${a}.costPerRegistration`) as number) - (out.num(`campaign.${b}.costPerRegistration`) as number)); return s.length ? `${out.v(`campaign.${s[0]}.costPerRegistration`)} (${env.name(s[0])}) to ${out.v(`campaign.${s[s.length - 1]}.costPerRegistration`)} (${env.name(s[s.length - 1])})` : 'no value'; })()}.`);
    out.say('- These are associations from one season with no hold-out group; the data cannot prove what caused the differences.');
    out.focus.push(...stopped);
  }
  for (const id of ids) {
    const n = env.name(id);
    const c = `campaign.${id}`;
    const good: string[] = [];
    const bad: string[] = [];
    const stopLine = out.num('stop.line.stop') ?? Infinity;
    const scaleLine = out.num('stop.line.scale') ?? 0;
    const lastR = out.num(`stop.${id}.lastReading`);
    if (out.has(`stop.${id}.firedOn`)) bad.push(`Stopped by the stop rule on ${out.v(`stop.${id}.firedOn`)}; latest weekly reading ${out.v(`stop.${id}.lastReading`)} against a stop line of ${out.v('stop.line.stop')}.`);
    else if (lastR != null) (lastR > stopLine ? bad : lastR <= scaleLine ? good : bad).push(`Stop rule: not stopped; latest weekly reading ${out.v(`stop.${id}.lastReading`)} on ${out.v(`stop.${id}.lastReadingDate`)} (scale line ${out.v('stop.line.scale')}, stop line ${out.v('stop.line.stop')})${lastR > stopLine ? ', over the stop line' : lastR <= scaleLine ? ', in the scale band' : ', in the change band: change one thing and read again'}.`);
    const cmp = (mine: string, allId: string, lowerBetter: boolean, text: (m: string, a: string) => string) => {
      const x = out.num(mine); const y = out.num(allId);
      if (x == null || y == null) return;
      ((lowerBetter ? x <= y : x >= y) ? good : bad).push(text(out.v(mine), out.v(allId)));
    };
    if (started) {
      cmp(`${c}.showRate`, 'funnel.showRate', false, (m, a) => `Show-up: ${m} of its ${out.v(`${c}.regs`)} registrations attended, against ${a} across all channels.`);
      cmp(`${c}.costPerAttendee`, 'funnel.costPerAttributedAttendee', true, (m, a) => `Cost per attendee: ${m}, against ${a} across all channels.`);
    }
    cmp(`${c}.costPerRegistration`, 'funnel.costPerRegistration', true, (m, a) => `Cost per registration: ${m}, against ${a} across all channels.`);
    out.say(`${n}, evidence that it is performing well:`);
    for (const g of good) out.say(`- ${g}`);
    if (!good.length) out.say('- None of the measures checked.');
    out.say(`${n}, evidence that it is performing badly:`);
    for (const g of bad) out.say(`- ${g}`);
    if (!bad.length) out.say('- None of the measures checked.');
    out.say('Limits:');
    if (started) out.say(`- Of its ${out.v(`leak.${id}.notAttended`)} registrants who did not attend, ${out.v(`leak.${id}.confirmedNoShow`)} had confirmed and ${out.v(`leak.${id}.cancelled`)} cancelled; the data does not record why.`);
    else out.say('- Attendance does not exist yet on this date, so real show-up for this channel is unknown; the stop rule relies on the planned show-up rate, the same for every channel.');
    out.say('- This is association from one season with no hold-out group. Who registers differs by channel, so the data cannot prove the channel itself caused the result.');
    out.focus.push(id);
    out.taskHint = `Review ${n} spend and decide whether to scale, change or stop it`;
  }
  out.assume('Cost per expected attendee uses the planned show-up rate (a target), not observed behaviour.');
  out.suggest('What should we scale, change or stop?', ids[0] ? `Create a task to review ${env.name(ids[0])} spend.` : 'Which channel is worst at turning registrations into attendees?', 'In total, how much money would the stop rule have held back?');
};

/** After a what-if: warn when the amount is large against what the channel has spent, and give the observed-cost version once attendance exists (blind review, 27 Nov). */
async function absorbAndObserved(env: Env, p: string, to: string): Promise<void> {
  const { out } = env;
  const spent = out.num(`campaign.${to}.spend`);
  const amt = out.num(`${p}.amount`);
  if (spent && amt && amt > spent) {
    const x = await env.call('calculate', { expression: 'a / s', variables: { a: `${p}.amount`, s: `campaign.${to}.spend` }, label: `Amount as a multiple of ${env.name(to)}'s spend to date`, unit: 'ratio' });
    out.say(`Caution: that is ${out.v((x.data as { factId: string }).factId)} what ${env.name(to)} has spent to date (${out.v(`campaign.${to}.spend`)}). A channel rarely takes that much more money at the same cost, so read the estimate as an upper bound.`);
  }
  await env.call('get_leak_ledger');
  if (eventStarted(env) && out.num(`campaign.${to}.costPerAttendee`) && amt) {
    const o = await env.call('calculate', { expression: 'a / c', variables: { a: `${p}.amount`, c: `campaign.${to}.costPerAttendee` }, label: `${env.name(to)}: attendees at its actual cost per attendee`, unit: 'count', decimals: 0 });
    out.say(`At its actual cost per attendee this season (${out.v(`campaign.${to}.costPerAttendee`)}, real show-up rather than the planned rate), the same money would bring about ${out.v((o.data as { factId: string }).factId)} attendees.`);
  }
}

const whatif: Handler = async (args, env) => {
  const { out } = env;
  let amount = (args.amount as number | null) ?? null;
  const to = (args.to as string | null) ?? null;
  const from = (args.from as string | null) ?? null;
  await env.call('get_stop_rule');
  await env.call('get_campaign_metrics');
  const all = env.campaigns.map((c) => c.campaignId);
  const stopLine = out.num('stop.line.stop') ?? Infinity;
  const stopped = all.filter((id) => out.has(`stop.${id}.firedOn`));
  const over = all.filter((id) => !stopped.includes(id) && (out.num(`stop.${id}.lastReading`) ?? 0) > stopLine);
  const cost = (id: string) => out.num(`campaign.${id}.costPerExpectedAttendee`);
  const open = all.filter((id) => !stopped.includes(id) && !over.includes(id) && cost(id) != null && (cost(id) as number) > 0).sort((a, b) => (cost(a) as number) - (cost(b) as number));

  if (to && args.multiple && !amount) {
    const sp = out.num(`campaign.${to}.spend`);
    if (!sp) { out.say(`${env.name(to)} has no spend to date, so there is nothing to double.`); return; }
    amount = sp * ((args.multiple as number) - 1);
    out.say(`${env.name(to)} has spent ${out.v(`campaign.${to}.spend`)} to date; ${args.multiple === 3 ? 'tripling' : 'doubling'} it means ${args.multiple === 3 ? 'twice that again' : 'the same again'} on top.`);
  }
  if (to && amount) {
    let r: ToolResult;
    try { r = await env.call('simulate_reallocation', { to, amount_inr: amount, ...(from ? { from } : {}) }); } catch (e) { if (e instanceof ValidationError) { out.say(e.message); return; } throw e; }
    const p = (r.data as { factPrefix: string }).factPrefix;
    const d = r.data as M.ReallocationResult;
    out.say(from ? `Estimate (assumption, not a forecast): moving ${out.v(`${p}.amount`)} from ${env.name(from)} to ${env.name(to)} gives a net change of about ${out.v(`${p}.net`)} expected attendees. ${env.name(to)} changes by about ${out.v(`${p}.to.change`)} (at ${out.v(`${p}.to.costPerExpected`)} per expected attendee); ${env.name(from)} by about ${out.v(`${p}.from.change`)} (at ${out.v(`${p}.from.costPerExpected`)}).` : `Estimate (assumption, not a forecast): ${out.v(`${p}.amount`)} of new money in ${env.name(to)} would add about ${out.v(`${p}.to.change`)} expected attendees, if it kept its cost of ${out.v(`${p}.to.costPerExpected`)} per expected attendee.`);
    if (out.has(`stop.${to}.firedOn`)) out.say(`Evidence against: ${env.name(to)} is stopped by the stop rule (since ${out.v(`stop.${to}.firedOn`)}).`);
    for (const w of d.warnings) out.say(`Warning: ${w.replace(/\(Rs [\d,.]+\)/, '').trim()}`);
    await absorbAndObserved(env, p, to);
    for (const s of d.assumptions) out.assume(s);
    out.focus.push(to, ...(from ? [from] : []));
    out.taskHint = from ? `Move budget from ${env.name(from)} to ${env.name(to)}` : `Put the extra budget into ${env.name(to)}`;
    out.suggest('Make that a task.', `Why is ${env.name(to)} a good place for money?`, 'What should we scale, change or stop?');
    return;
  }

  if (!open.length) { out.say('No channel has a usable cost per expected attendee on this date, so I cannot rank where money should go.'); return; }
  const top = open.slice(0, 3);
  const avoid = [...stopped, ...over];
  out.say(`Recommendation: ${amount ? 'put the money into' : 'scale'} ${list(top.slice(0, 2).map(env.name))}${avoid.length ? (amount ? `, and put none of it into ${list(avoid.map(env.name))}` : `; keep ${list(avoid.map(env.name))} stopped`) : ''}. This is a recommendation; the evidence is below.`);
  out.say(`Evidence, cost per expected attendee to date (lowest first, channels not stopped): ${open.map((id) => `${env.name(id)} ${out.v(`campaign.${id}.costPerExpectedAttendee`)}`).join('; ')}.`);
  for (const id of stopped) out.say(`Evidence against ${env.name(id)}: stopped by the stop rule on ${out.v(`stop.${id}.firedOn`)}; latest weekly reading ${out.v(`stop.${id}.lastReading`)} against a stop line of ${out.v('stop.line.stop')}.`);
  for (const id of over) out.say(`Evidence against ${env.name(id)}: latest weekly reading ${out.v(`stop.${id}.lastReading`)} is over the stop line of ${out.v('stop.line.stop')} (one more Sunday over it and it stops).`);
  const change = all.filter((id) => !stopped.includes(id) && !over.includes(id) && (out.num(`stop.${id}.lastReading`) ?? 0) > (out.num('stop.line.scale') ?? 0));
  if (!amount && change.length) out.say(`Change one thing and read again (latest reading between the lines): ${change.map((id) => `${env.name(id)} ${out.v(`stop.${id}.lastReading`)}`).join('; ')}.`);
  if (amount) {
    try {
      const r = await env.call('simulate_reallocation', { to: top[0], amount_inr: amount });
      const p = (r.data as { factPrefix: string }).factPrefix;
      out.say(`Estimate (assumption): if ${env.name(top[0])} kept its cost, ${out.v(`${p}.amount`)} there would add about ${out.v(`${p}.to.change`)} expected attendees.`);
      await absorbAndObserved(env, p, top[0]);
      for (const s of (r.data as M.ReallocationResult).assumptions) out.assume(s);
    } catch (e) { if (!(e instanceof ValidationError)) throw e; }
  }
  out.say('Limits: cost per expected attendee uses the planned show-up rate, which is the same for every channel, so it cannot see differences in real show-up before the event; and a channel may not absorb much more money at the same cost.');
  out.assume('Cost per expected attendee = net spend / (registrations x planned show-up rate); the planned show-up rate is a target, not observed behaviour.');
  out.focus.push(...top.slice(0, 1), ...stopped);
  out.taskHint = amount ? `Put the extra budget into ${list(top.slice(0, 2).map(env.name))}; none into ${list([...stopped, ...over].map(env.name)) || 'stopped channels'}` : `Scale ${list(top.slice(0, 2).map(env.name))}`;
  out.suggest(stopped[0] ? `And why not ${env.name(stopped[0])}?` : `Why ${env.name(top[0])}?`, 'Make that a task.', 'Which channels are stopped today?');
};

const plan: Handler = async (args, env) => {
  const { out } = env;
  const budget = (args.budget as number | null) ?? null;
  const r = await env.call('plan_targets', budget ? { budget_inr: budget } : {});
  const d = r.data as M.PlanTargetsResult;
  out.say(`Target ladder for a plan budget of ${out.v('plan.budget')}:`);
  if (d.belowBase) out.say(`This is under the base budget of ${out.v('plan.baseBudget')}. The base plan is not scaled down, so no committed figure is given for it.`);
  out.say(`- Base, committed: ${out.v('plan.base.attendees')} verified attendees on ${out.v('plan.base.budget')} (${out.v('plan.base.costPerAttendee')} each).`);
  out.say(`- Stretch on the same money: ${out.v('plan.stretch.attendees')} (${out.v('plan.stretch.costPerAttendee')} each); needs every stretch condition to hold, not committed.`);
  if (out.f('plan.second_tranche.attendees')) {
    out.say(`- With the extra ${out.v('plan.extra')}, if released: about ${out.v('plan.second_tranche.attendees')} at ${out.v('plan.range.central.cost')} per added attendee; range ${out.v('plan.range.high.attendees')} (at ${out.v('plan.range.high.cost')}) to ${out.v('plan.range.low.attendees')} (at ${out.v('plan.range.low.cost')}).`);
    if (out.f('plan.release.wk4')) out.say(`The extra money is released in two halves, ${out.v('plan.release.wk4')} at the week-four checkpoint and ${out.v('plan.release.wk6')} at the week-six checkpoint, each only if the release test passes.`);
  }
  out.assume('The stretch and second-tranche rungs are assumptions (weakest evidence grade); only the base is a committed target.');
  if (args.propose) {
    if (env.viewScope.workspace !== 'live') out.say('To save this as the plan budget, switch to the Working copy; the Original is locked.');
    else if (budget) {
      const pr = await env.call('propose_change', { change: { kind: 'set_assumption', key: 'plan_budget_inr', value: budget, label: 'Plan budget for the next season' }, evidence_fact_ids: ['plan.budget', 'plan.base.attendees'] });
      out.proposal = (pr.data as { proposal: Proposal }).proposal;
      out.outcome = 'proposal';
      out.say('Shall I save this as the plan budget in the Working copy? Nothing is saved until you confirm.');
    }
  }
  out.suggest('What did the week-4 release test read, and did it pass?', 'Did we clear the bar at the six-week mark?', 'What should we scale, change or stop?');
};

const counterfactual: Handler = async (args, env) => {
  const { out } = env;
  const a = args.campaignId as string;
  const b = args.benchmarkId as string;
  await env.call('get_campaign_metrics');
  await env.call('get_leak_ledger');
  if (!eventStarted(env)) { out.say('Nobody has attended yet on this date, so there is no show-up rate to borrow. This what-if can be answered from the event dates onwards.'); return; }
  const would = await env.call('calculate', { expression: 'r * s', variables: { r: `campaign.${a}.regs`, s: `campaign.${b}.showRate` }, label: `${env.name(a)} registrations x ${env.name(b)} show-up rate`, unit: 'count', decimals: 0 });
  const extra = await env.call('calculate', { expression: 'r * s - x', variables: { r: `campaign.${a}.regs`, s: `campaign.${b}.showRate`, x: `campaign.${a}.attended` }, label: `Extra attendees if ${env.name(a)} registrants had shown up at the ${env.name(b)} rate (hypothetical)`, unit: 'count', decimals: 0 });
  let diffId = (extra.data as { factId: string }).factId;
  let diffWord = 'more';
  if (((extra.data as { value: number }).value ?? 0) < 0) {
    const fewer = await env.call('calculate', { expression: 'x - r * s', variables: { r: `campaign.${a}.regs`, s: `campaign.${b}.showRate`, x: `campaign.${a}.attended` }, label: `Fewer attendees if ${env.name(a)} registrants had shown up at the ${env.name(b)} rate (hypothetical)`, unit: 'count', decimals: 0 });
    diffId = (fewer.data as { factId: string }).factId;
    diffWord = 'fewer';
  }
  out.say(`Hypothetical: about ${out.v(diffId)} ${diffWord} attendees. ${env.name(a)} had ${out.v(`campaign.${a}.regs`)} registrations; at the ${env.name(b)} show-up rate of ${out.v(`campaign.${b}.showRate`)} that would be ${out.v((would.data as { factId: string }).factId)} attendees, against the ${out.v(`campaign.${a}.attended`)} who actually attended (${out.v(`campaign.${a}.showRate`)}).`);
  if (/\bcost\b|\bper attendee\b|\bcac\b/i.test(env.question) && out.num(`campaign.${a}.spend`)) {
    const c = await env.call('calculate', { expression: 'm / (r * s)', variables: { m: `campaign.${a}.spend`, r: `campaign.${a}.regs`, s: `campaign.${b}.showRate` }, label: `${env.name(a)} cost per attendee at the ${env.name(b)} show-up rate (hypothetical)`, unit: 'inr_per_unit' });
    out.say(`Its cost per attendee would be ${out.v((c.data as { factId: string }).factId)} (${out.v(`campaign.${a}.spend`)} / ${out.v((would.data as { factId: string }).factId)}), against ${out.v(`campaign.${a}.costPerAttendee`)} actual.`);
  }
  out.say('This is a what-if, not a forecast: show-up depends on who registers, and the data cannot show that these registrants would have behaved like the other channel\'s.');
  out.assume(`Hypothetical: ${env.name(a)} registrants showing up at the ${env.name(b)} rate.`);
  out.focus.push(a);
  out.measures.push('show_rate');
  const next = env.campaigns.find((c) => c.campaignId !== a && c.campaignId !== b);
  out.suggest(next ? `And for ${next.campaignName}?` : 'Show me the show-up rate for every channel.', `Why is ${env.name(a)} underperforming?`, 'Where did we lose the registrants who never attended?');
};

const define: Handler = async (args, env) => {
  const { out } = env;
  const keys = ((args.measures as string[]) ?? []).map((k) => resolveMeasure(k, false).measure).filter((k) => M.METRIC_CATALOG[k] || k === 'cost_per_attendee');
  if (!keys.length) {
    const r = await env.call('describe_data');
    const d = r.data as { tables: { table: string; fields: string }[]; knownGaps: { missing: string }[] };
    out.say(`The data runs from ${out.v('data.start')} to ${out.v('data.end')}. It holds: ${d.tables.map((t) => `${t.table} (${t.fields})`).join('; ')}.`);
    out.say(`It does not hold: ${d.knownGaps.map((g) => g.missing).join('; ')}.`);
    out.suggest('How many people actually attended the festival?', 'What did each attendee cost us?', 'Which channels are stopped today?');
    return;
  }
  for (const k of keys) {
    await env.call('describe_data', { topic: k });
    const f = out.f(`measure.${k}.formula`);
    if (f) out.say(`${M.METRIC_CATALOG[k].label}: ${out.v(`measure.${k}.formula`)}. Label: ${M.METRIC_CATALOG[k].kind}.`);
    if (k === 'cost_per_attendee') out.say('Across all channels there are two valid versions: per verified attendee (walk-ins included) and per campaign-attributed attendee (only attendees who had registered).');
  }
  out.suggest('What did each attendee cost us?', 'Show me the show-up rate for every channel.', 'What data do you have?');
};

const summary: Handler = async (args, env) => {
  const { out } = env;
  const ids = (args.campaignIds as string[]) ?? [];
  await env.call('get_leak_ledger');
  const started = eventStarted(env);
  if (!ids.length) {
    await env.call('get_funnel');
    await env.call('get_targets_and_pace');
    out.say(`Registrations: ${out.v('funnel.registrations')} (${out.v('targets.attainment.registrations')} of the goal of ${out.v('targets.goalRegs')}); confirmed ${out.v('funnel.confirmed')}.`);
    if (started) out.say(`Verified attendees: ${out.v('funnel.verifiedAttendees')} (${out.v('targets.attainment.visitors')} of the visitor goal of ${out.v('targets.goalVisitors')}); show-up rate ${out.v('funnel.showRate')}.`);
    else out.say(`Nobody can have attended yet. Projected attendees: ${out.v('targets.projectedAttendees')} (registrations x planned show-up rate; a projection, not observed).`);
    out.say(`Net spend: ${out.v('funnel.spend')} of a budget of ${out.v('targets.budget')} (${out.v('targets.usedShare')} used); cost per registration ${out.v('funnel.costPerRegistration')}${started ? `; cost per verified attendee ${out.v('funnel.costPerVerifiedAttendee')}` : ''}.`);
    await env.call('get_stop_rule');
    const stopped = env.campaigns.map((c) => c.campaignId).filter((id) => out.has(`stop.${id}.firedOn`));
    out.say(stopped.length ? `Stopped by the stop rule: ${stopped.map((id) => `${env.name(id)} (since ${out.v(`stop.${id}.firedOn`)})`).join('; ')}.` : 'No channel is stopped by the stop rule.');
    out.suggest('What should we scale, change or stop?', 'Where did we lose the registrants who never attended?', 'Show me the show-up rate for every channel.');
    return;
  }
  await env.call('get_campaign_metrics');
  await env.call('get_stop_rule');
  for (const id of ids) {
    const c = `campaign.${id}`;
    out.say(`${env.name(id)}: ${out.v(`${c}.regs`)} registrations for ${out.v(`${c}.spend`)} net spend (${out.v(`${c}.costPerRegistration`)} per registration).`);
    if (started) out.say(`${out.v(`${c}.attended`)} of them attended (show-up ${out.v(`${c}.showRate`)}), so ${out.v(`${c}.costPerAttendee`)} per attendee.`);
    else out.say(`Nobody can have attended yet; cost per expected attendee is ${out.v(`${c}.costPerExpectedAttendee`)} (uses the planned show-up rate).`);
    out.say(out.has(`stop.${id}.firedOn`) ? `Stop rule: stopped on ${out.v(`stop.${id}.firedOn`)}.` : out.has(`stop.${id}.lastReading`) ? `Stop rule: not stopped; latest weekly reading ${out.v(`stop.${id}.lastReading`)} against a stop line of ${out.v('stop.line.stop')}.` : 'Stop rule: no reading that counts yet.');
    out.focus.push(id);
  }
  out.measures.push('cost_per_attendee');
  out.taskHint = `Review ${env.name(ids[0])} spend and decide whether to scale, change or stop it`;
  out.suggest(`Why is ${env.name(ids[0])} where it is?`, `Where did ${env.name(ids[0])} lose its registrants?`, 'What should we scale, change or stop?');
};

const owner: Handler = async (args, env) => {
  const { out } = env;
  await env.call('get_campaign_metrics');
  const ids = ((args.campaignIds as string[]) ?? []).length ? (args.campaignIds as string[]) : env.campaigns.map((c) => c.campaignId);
  for (const id of ids) out.say(`${env.name(id)}: owner ${out.has(`campaign.${id}.owner`) ? out.v(`campaign.${id}.owner`) : 'not set'}; status set by the team: ${out.v(`campaign.${id}.status`)}; decision tag: ${out.v(`campaign.${id}.decisionTag`)}.`);
  out.focus.push(...((args.campaignIds as string[]) ?? []));
  out.suggest('List the open tasks.', 'Which channels are stopped today?', 'What should we scale, change or stop?');
};

const gap: Handler = async (args, env) => {
  const { out } = env;
  const g = KNOWN_GAPS.find((x) => x.key === args.key);
  if (!g) return;
  out.outcome = 'cannot_answer';
  out.missingField = g.missing;
  out.say(`I can't answer that from this data: it has no record of ${g.missing}.`);
  out.say(g.why);
  if (g.key === 'post_registration_messages') {
    const r = await env.call('query_measure', { measure: 'interactions', event_type: 'nurture_email_sent' });
    const p = (r.data as { factPrefix: string }).factPrefix;
    out.say(`For reference, ${out.v(`${p}.total`)} nurture emails are on record, all of them sent before registration and none after.`);
  }
  out.say(g.instead);
  out.say(`Closest question I can answer: "${g.closest}"`);
  out.say(`To answer it next time: ${g.collect}`);
  await env.call('describe_data', { topic: g.key === 'post_registration_messages' ? 'reminder' : g.missing });
  out.suggest(g.closest, 'What data do you have?', 'Where did we lose the registrants who never attended?');
};

const outOfRange: Handler = async (args, env) => {
  const { out } = env;
  await env.call('describe_data');
  out.outcome = 'cannot_answer';
  out.missingField = 'data after the last recorded day';
  out.say(`I can't answer that: the data ends on ${out.v('data.end')} and you asked about ${longDate(String(args.asked))}. Nothing after the last recorded day exists, and I do not forecast beyond it.`);
  out.suggest('How many people actually attended the festival?', 'How far did we get against the visitor goal?', 'What does the target ladder look like?');
};

const help: Handler = async (_args, env) => {
  const { out } = env;
  out.say('I am Usher, the analyst for this desk. I answer from the campaign data through the same calculations the dashboard uses, and I show the evidence under every answer.');
  out.say('I can look up any measure overall, by channel, by week or for a date; compare and rank channels; explain the stop rule and the release test; show where registrants were lost; run what-ifs; and propose tasks for you to confirm.');
  out.suggest('How many people actually attended the festival?', 'Which channels are stopped today?', 'What should we scale, change or stop?');
};

async function campaignEvidence(env: Env, id: string): Promise<string[]> {
  const { out } = env;
  await env.call('get_stop_rule');
  const p = `stop.${id}`;
  const ids: string[] = [`${p}.status`];
  if (out.has(`${p}.firedOn`)) {
    const fired = out.str(`${p}.firedOn`) as string;
    ids.push(`${p}.firedOn`);
    for (const r of [`${p}.reading.${addDays(fired, -7)}`, `${p}.reading.${fired}`]) if (out.f(r)) ids.push(r);
  }
  if (out.has(`${p}.lastReading`)) ids.push(`${p}.lastReading`, `${p}.lastReadingDate`);
  ids.push('stop.line.stop');
  return [...new Set(ids)];
}

function describeEvidence(env: Env, ids: string[]): string {
  const { out } = env;
  return ids.filter((i) => out.f(i)).slice(0, 6).map((i) => `${(out.f(i) as Fact).label}: ${out.v(i)}`).join('; ');
}

const task: Handler = async (args, env) => {
  const { out } = env;
  const title = String(args.title ?? '').trim();
  if (!title) { out.outcome = 'not_understood'; out.say('What should the task say? Give me a title and, if you like, an owner and a due date.'); await env.call('describe_data'); return; }
  const campaignId = (args.campaignId as string | null) ?? null;
  const c = campaignId ? env.campaigns.find((x) => x.campaignId === campaignId) : null;
  const defaults: string[] = [];
  let owner = (args.owner as string | null) ?? null;
  if (!owner && c?.owner) { owner = c.owner; defaults.push(`owner defaulted to ${c.campaignName}'s owner`); }
  let due = (args.dueDate as string | null) ?? null;
  if (!due) { due = addDays(env.viewScope.asOf, 7); defaults.push('due date defaulted to seven days after the date being viewed'); }

  let evidenceIds: string[] = [];
  let carried: UsherContext['last'] | undefined;
  if (args.usePrevious && env.context.last?.facts?.length) carried = env.context.last;
  else if (campaignId) evidenceIds = await campaignEvidence(env, campaignId);
  else if (/wait-?list|only interested|still interested|stuck|limbo/i.test(title)) {
    await env.call('get_leak_ledger');
    const s = await env.call('calculate', { expression: 'w + i', variables: { w: 'leak.total.waitlisted', i: 'leak.total.interested' }, label: 'Registrations still waitlisted or only interested', unit: 'count' });
    evidenceIds = ['leak.total.waitlisted', 'leak.total.interested', (s.data as { factId: string }).factId];
  } else if (/gate|denied|turned away|check-?in|unverified/i.test(title)) { await env.call('get_leak_ledger'); evidenceIds = ['leak.total.confirmedAtGate', 'leak.total.gateDenied', 'leak.total.gatePendingUnverified']; }
  else if (/no-?show|did not attend|show-?up|attend/i.test(title)) { await env.call('get_leak_ledger'); evidenceIds = ['leak.total.notAttended', 'leak.total.confirmedNoShow', 'leak.total.cancelled']; }
  else if (/budget|spend|money/i.test(title)) { await env.call('get_targets_and_pace'); evidenceIds = ['targets.budget', 'targets.spend', 'targets.remaining']; }
  else { await env.call('get_funnel'); evidenceIds = ['funnel.registrations', 'funnel.verifiedAttendees', 'funnel.spend']; }

  let proposal: Proposal;
  let evidenceWords: string;
  if (carried) {
    const v = await M.getDataVersion(env.scope);
    proposal = { type: 'task', summary: `Task: ${title}`, payload: { title, owner, dueDate: due, campaignId, campaignName: c?.campaignName ?? null }, evidenceSnapshot: makeSnapshot(env.scope, v.dataVersion, carried.question, carried.facts as unknown as Fact[]) };
    // the carried facts are shown again, so they must count as evidence of this turn
    for (const f of carried.facts) env.ctx.facts.set(`prev.${f.id}`, { id: `prev.${f.id}`, label: f.label, value: f.value, unit: f.unit, kind: f.kind, source: 'previous answer', filters: [`From the previous answer: "${carried.question}"`], asOf: env.scope.asOf, workspace: env.scope.workspace });
    evidenceWords = carried.facts.slice(0, 6).map((f) => `${f.label}: ${out.v(`prev.${f.id}`)}`).join('; ');
    await env.call('describe_data');
  } else {
    const r = await env.call('propose_task', { title, ...(owner ? { owner } : {}), due_date: due, ...(campaignId ? { campaign: campaignId } : {}), evidence_fact_ids: evidenceIds.filter((i) => out.f(i)) });
    proposal = (r.data as { proposal: Proposal }).proposal;
    evidenceWords = describeEvidence(env, evidenceIds);
  }
  out.proposal = proposal;
  out.outcome = 'proposal';
  env.ctx.facts.set('proposal.due', { id: 'proposal.due', label: 'Proposed due date', value: due, unit: 'date', kind: 'user', source: 'propose_task', filters: [], asOf: env.scope.asOf, workspace: env.scope.workspace });
  out.say(`Proposed task (nothing is saved yet): "${title}". Owner: ${owner ?? 'not set'}. Due: ${out.v('proposal.due')}.${c ? ` Campaign: ${c.campaignName}.` : ''}`);
  if (defaults.length) out.say(`Assumed: ${defaults.join('; ')}.`);
  if (evidenceWords) out.say(`Evidence attached: ${evidenceWords}.`);
  out.say('Shall I create it? Use Confirm or Decline below, or reply yes or no.');
  if (campaignId) out.focus.push(campaignId);
};

const change: Handler = async (args, env) => {
  const { out } = env;
  const payload = args.payload as ChangePayload;
  if (payload.kind !== 'update_task' && env.viewScope.workspace !== 'live') {
    out.say('The Original data is locked, so I cannot propose that change here. Switch to the Working copy and ask again; tasks can be created from either view.');
    out.suggest('Create a task for this instead.', 'Which channels are stopped today?', 'What should we scale, change or stop?');
    return;
  }
  let evidenceIds: string[] = [];
  if (payload.kind === 'campaign_meta' || payload.kind === 'reopen_channel') evidenceIds = await campaignEvidence(env, payload.campaignId);
  if (payload.kind === 'set_assumption') { await env.call('get_assumptions'); evidenceIds = [`assumption.${payload.key}`]; }
  let r: ToolResult;
  try { r = await env.call('propose_change', { change: payload, evidence_fact_ids: evidenceIds.filter((i) => out.f(i)) }); } catch (e) { if (e instanceof ValidationError) { out.say(e.message); return; } throw e; }
  out.proposal = (r.data as { proposal: Proposal }).proposal;
  out.outcome = 'proposal';
  if (typeof args.userValue === 'number') env.ctx.facts.set('user.value', { id: 'user.value', label: 'Value you typed', value: args.userValue, unit: payload.kind === 'set_assumption' && !/budget|line/.test(payload.key) ? 'count' : payload.kind === 'set_assumption' && /line/.test(payload.key) ? 'inr_per_unit' : 'inr', kind: 'user', source: 'question', filters: [], asOf: env.scope.asOf, workspace: env.scope.workspace });
  const typed = out.f('user.value') ? out.v('user.value') : 'the value you gave';
  const words = payload.kind === 'set_assumption' ? `set "${out.f(`assumption.${payload.key}`)?.label ?? payload.key}" to ${typed} (now ${out.v(`assumption.${payload.key}`)})` : payload.kind === 'campaign_meta' ? `update ${env.name(payload.campaignId)}: ${Object.entries(payload.changes).map(([k, v]) => `${k === 'decisionTag' ? 'decision tag' : k === 'plannedBudgetInr' ? 'planned budget' : k} to ${typeof v === 'number' ? typed : `"${String(v)}"`}`).join(', ')}` : payload.kind === 'reopen_channel' ? `reopen ${env.name(payload.campaignId)} from ${longDate(payload.asOf)} (it would stop again only after two further Sundays over the line)` : `update task number ${payload.id}`;
  out.say(`Proposed change to the Working copy (nothing is saved yet): ${words}.`);
  const ev = describeEvidence(env, evidenceIds);
  if (ev) out.say(`Evidence attached: ${ev}.`);
  out.say('Shall I save it? Use Confirm or Decline below, or reply yes or no. The Original stays unchanged.');
};

export const HANDLERS: Record<string, Handler> = { need, showup, owner, summary, kpi, rank, stop, release, targets, funnel, leak, quality, tasks, why, whatif, plan, counterfactual, define, gap, outOfRange, help, task, change };
