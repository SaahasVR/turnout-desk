// The planner for instant answers: turns a question (plus the context of the previous turn) into a list of planned
// intents, runs their handlers, and returns the draft answer. Deterministic; no model call.
import * as M from '../metrics.ts';
import type { Scope } from '../db.ts';
import type { ChangePayload, PlannedIntent, ToolResult, UsherContext } from './types.ts';
import { addDays, longDate } from './format.ts';
import { findGap } from './gaps.ts';
import { ToolContext, runTool } from './tools.ts';
import { ELLIPTICAL, OVERALL_WORDS, STRONG_OVERALL, POOL_WORDS, REST_WORDS, findAmount, findDimension, findMeasures, idsIn, parseDates, splitClauses, stripCampaignTokens, tagCampaigns, userNumbers, wordOrNumber } from './parse.ts';
import type { CampaignLite, Dim } from './parse.ts';
import { HANDLERS, Out } from './router.ts';
import type { Draft, Env } from './router.ts';

const YES = /^\s*(yes|yep|yeah|yup|ok(ay)?|sure|confirm(ed)?|go ahead|do it|create it|save it|please do|approved?)\b/i;
const NO = /^\s*(no|nope|nah|cancel|don'?t|do not|decline|never ?mind|discard|drop it|stop)\b/i;

const CLAUSE_INTENTS: { key: string; re: RegExp }[] = [
  { key: 'quality', re: /duplicat|de-?dup|\binternal\b|\bstaff\b|test (accounts?|people|users?)|\bexclu|\bclean(ing|ed)?\b|raw (rows|counts?)|data quality|\bnaive\b|how (do|did) you count|check-?in rows|why (is|are|isn't|aren't|does|do) .{0,60}\b(count|number|total|figure)s?\b.{0,30}\b(not|different|lower|higher|less|more)\b|\b(instead of|rather than|and not) \d/i },
  { key: 'release', re: /release test|\btranches?\b|second half|extra money|second (rs|₹)|checkpoints?\b|week[- ]?(4|6|four|six)\b|\b(four|six|4|6)[- ]week (mark|point|checkpoint|test|gate|check)|clear(ed)? the bar/i },
  // "how much of the budget is left unspent" is about the budget, not the stop rule's held-back money (fresh-question miss, 27 Nov)
  { key: 'targets', re: /\bbudget\b[^?]{0,40}\b(left|remaining|unspent)\b|\b(left|remaining|unspent)\b[^?]{0,30}\bbudget\b/i },
  { key: 'stop', re: /stop rule|\bstopped\b|stop line|scale line|\bunspent\b|held back|hold(s)? back|\bfrozen\b|\bfreeze\b|\breadings?\b|\bfire[ds]?\b|over the line|\breopen(ed)?\b/i },
  { key: 'plan', re: /\bladder\b|base (case|plan|target)|\bstretch\b|plan budget|next (season|edition|year)('s)? (target|plan|goal|budget)|how many (attendees |people )?(could|can|should) we (get|aim|target|reach)/i },
  { key: 'leak', re: /\blos[et]\b|\blosing\b|\bleak|never attended|did(n't| not) (attend|show|turn|come)|no-?shows?|drop(ped|ping)?[- ]off|turned away|at the gate|\bdenied\b|refused entry|not admitted|\bstuck\b|\blimbo\b|not show(ing)? up|failed to (attend|show|turn)/i },
  { key: 'targets', re: /\bgoals?\b|\btargets?\b|on track|\bpace\b|attainment|\bbudget\b|project(ed|ing|ions?)\b|\bforecast|left in\b|\bremaining\b|\bkitty\b|how far (did|have|are) we|\brunway\b|\bheadroom\b|(behind|ahead of) plan|how much is left|what'?s left|plan(ned)? show|when is the (event|festival|fest)|event dates?|days? (until|to go|left|before the (event|festival|fest))|how long (until|to)|what (has |have )?changed|what'?s (new|different)/i },
  { key: 'funnel', re: /\bfunnel\b|conversion rates?|walk me through|step by step|stage by stage|each (stage|step)|bottleneck|biggest drop/i },
  { key: 'owner', re: /who (owns|runs|manages|leads|is (the )?owner|is responsible)|\bowner of\b|whose (channel|campaign)/i },
  { key: 'hindsight', re: /right call|did (it|that) (work|pay off)|in hindsight|how did (it|that) turn out|was (it|that) (right|correct|a good (call|idea|decision))/i },
  { key: 'tasks', re: /\btasks?\b|to-?dos?\b|action items?|\boverdue\b|who owns/i },
  { key: 'why', re: /worth (scaling|it|keeping|the money)|should we (scale|stop|keep|cut|pause|drop|continue|invest|double down)|^why\b|\bwhy (is|are|did|does|do|has|have|was|were|not|isn't|aren't)\b|what('s| is| was) (wrong|driving|behind|going on)|diagnos|underperform|struggl|what happened|saturat|root cause|what caused/i },
  { key: 'rank', re: /\bbest\b|\bworst\b|\btop\b|\bbottom\b|\brank|\bhighest\b|\blowest\b|\bmost\b|\bleast\b|cheapest|cheaper|dearer|costlier|priciest|expensive|\bcompare[ds]?\b|\bversus\b|\bvs\b\.?|\bagainst\b|\bbetter\b|\bworse\b|which (channel|campaign)|weakest|strongest/i },
  { key: 'summary', re: /\bperform(ed|ing|ance)?\b|how (is|are|did|was|were) .{0,40}\b(doing|do|go|going|fare|faring)\b|\bsummary\b|\bsummari[sz]e\b|\boverview\b|\bsnapshot\b|tell me about|how are we doing|where do we stand|give me the headline/i },
  { key: 'define', re: /what (does|do) .{0,40}\bmean\b|\bdefine\b|\bdefinition|how (is|are|do you|did you) .{0,60}(calculated|computed|defined|worked out|measured)|\bformula\b|what data\b|which fields|what (do|can) you (know|have|answer)/i },
];

const WHATIF = /where (should|would|do|can|to) .{0,40}\b(go|put|spend|invest|allocat)|\brealloc|\b(move|shift|pull|take|redirect|put|add)\b[^?]{0,30}(rs\.?|₹|inr|\d[\d,.]*\s*(k\b|lakh)?)[^?]{0,60}\b(from|out of|to|into|in|on)\b[^?]{0,20}@@C|what (should|would) (we|you) (scale|prioriti[sz]e|cut|stop|do next|do with)|which (channel|campaign)s? (should|deserves?|to (scale|back|fund|cut|stop))|\brecommend|what (to|should we) (scale|prioriti[sz]e|stop|change)|scale,? change,? or stop/i;
// calculator questions (blind review, 27 Nov): "how many registrations do we need for 3,000 attendees", "what if show-up were 75%"
const NEED = /\bhow many (?:more )?(?:registrations?|registrants?|sign-?ups?|people (?:to|must) register)\b[^?]{0,40}\b(?:need(?:ed)?|require[ds]?|must|have to|to (?:get|reach|hit|land))\b|\b(?:registrations?|sign-?ups?) (?:needed|required) (?:for|to)\b/i;
const SHOWUP_IF = /\b(?:if|what if|suppose|assuming|at)\b[^?]{0,50}\bshow(?:-| )?up(?: rate)?\b[^?]{0,25}?(\d+(?:\.\d+)?)\s*(?:%|percent)|\b(?:at|with) (?:an? )?(\d+(?:\.\d+)?)\s*(?:%|percent) show(?:-| )?up/i;
const COUNTERFACTUAL = /\bif\b.{0,80}@@(C\d+)@@.{0,80}\b(?:at|had|with|matched|match)\b.{0,30}@@(C\d+)@@(?:'s)?.{0,20}\b(rate|show)/i;
const TASK = /\b(create|add|set up|make|open|log|raise|draft|put|file|write)\b[^.?!]{0,40}\b(task|to-?do|action item)\b|\b(make|turn) (that|this|it|those) (into )?an? (task|to-?do|action item)\b|^\s*task\b/i;
const IMPERATIVE = /^\s*(?:please\s+|can you\s+|could you\s+|let'?s\s+|usher,?\s+)?(pause|stop|reopen|resume|restart|activate|mark|tag|flag|set|change|raise|lower|update|assign|increase|decrease|cut|give)\b/i;

interface Group { intent: string; clauses: string[] }

function clauseIntent(clause: string): string | null {
  const dim = findDimension(clause);
  if (dim && ['week', 'month', 'day'].includes(dim) && findMeasures(stripCampaignTokens(clause)).length && !/stop rule|stopped|release test|\breadings?\b|\bgoal|\bbudget\b/i.test(clause)) return 'kpi';
  for (const i of CLAUSE_INTENTS) if (i.re.test(clause)) return i.key;
  return findMeasures(stripCampaignTokens(clause)).length ? 'kpi' : null;
}

function targetTopics(clauses: string[]): string[] {
  const t = new Set<string>();
  for (const c of clauses) {
    const attain = /how far|\bagainst\b|attain|\breach(ed)?\b|share of|percent|\bhit\b|achiev|get to|\bmet\b|\bmiss(ed)?\b/i.test(c);
    if (/registration (goal|target)|sign-?up (goal|target)/i.test(c)) t.add('regGoal');
    else if (/visitor|attendee|attendance|\bgoals?\b|\btargets?\b/i.test(c)) t.add(attain ? 'attain' : 'goal');
    if (/\bbudget\b|\bkitty\b|\bmoney\b/i.test(c)) { t.add('budget'); if (/\buse[d]?\b|\bspent\b|\bburn|\bleft\b|remain|how much of|headroom|runway/i.test(c)) t.add('used'); }
    if (/\bleft\b|\bremaining\b|\bunspent\b|\bkitty\b|headroom|runway|\bpercent(?:age)?\b|\bshare\b|\bproportion\b|how much of the budget|did we (?:spend|use)/i.test(c)) { t.add('budget'); t.add('used'); }
    if (/project|forecast/i.test(c)) t.add('projection');
    if (/on track|\bpace\b|behind plan|ahead of plan/i.test(c)) { t.add('regGoal'); t.add('projection'); }
    if (/versions?\b|\bchanged?\b|\braised\b|\brevised\b|history|what'?s (new|different)/i.test(c)) t.add('versions');
    if (/plan(ned)? show/i.test(c)) t.add('planRate');
    if (/when is the|event dates?|days? (until|to go|left|before)|how long (until|to)/i.test(c)) t.add('event');
  }
  return [...t];
}

function parseOwner(text: string, campaigns: CampaignLite[]): string | null {
  const re = /\b(?:for|assign(?:ed)? (?:it )?to|owner(?: is|:)?|owned by|give (?:it )?to)\s+([A-Z][a-zA-Z'.-]+(?:\s+[A-Z][a-zA-Z'.-]+){0,2})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const name = m[1].trim();
    if (tagCampaigns(name, campaigns).ids.length) continue;
    if (/^(Rs|INR|The|This|That|Next|Us|Me|It|Them|Now|Today|Tomorrow)\b/.test(name)) continue;
    return name;
  }
  return null;
}

function parseTask(dateText: string, tagged: string, campaigns: CampaignLite[], context: UsherContext): Record<string, unknown> {
  const owner = parseOwner(dateText, campaigns);
  let title = dateText.replace(/^.*?\b(?:tasks?|to-?dos?|action items?)\b/i, '');
  if (owner) title = title.replace(new RegExp(`\\b(?:for|assign(?:ed)? (?:it )?to|owner(?: is|:)?|owned by|give (?:it )?to)\\s+${owner.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), '');
  title = title.replace(/,?\s*\b(?:due|by|before|deadline)(?:\s+(?:on|by|date))?(?:\s+of)?\s*:?\s*##D\d+##/gi, '').replace(/##D\d+##/g, '');
  title = title.replace(/\s+/g, ' ').replace(/^[\s,:;.\-–]+/, '').replace(/^(?:to|that says|saying|called|titled|about)\s+/i, '').replace(/^[\s,:;.\-–]+/, '').replace(/[\s,:;.!?\-–]+$/, '');
  title = title.replace(/^(?:for|about|on) (?:that|this|it)$/i, '');
  const usePrevious = /\b(make|turn) (that|this|it|those) (into )?an? (task|to-?do|action item)\b|\b(for|about|on) (that|this)\b/i.test(dateText);
  if (!title && context.last?.taskHint) title = context.last.taskHint;
  const ids = idsIn(tagged);
  const campaignId = ids[0] ?? (usePrevious ? context.last?.campaignIds?.[0] ?? null : null);
  return { title: title ? title[0].toUpperCase() + title.slice(1) : '', owner, campaignId, usePrevious };
}

function parseChange(t: string, original: string, scope: Scope, campaigns: CampaignLite[]): { intent: string; args: Record<string, unknown> } | null {
  const ids = idsIn(t);
  let m: RegExpExecArray | null;
  const amount = findAmount(t) ?? userNumbers(t)[0] ?? null;
  if ((m = /\b(?:mark|set|move)\s+task\s+(?:number\s+|#)?(\d+)\s+(?:as\s+|to\s+)?(done|doing|todo|dropped)\b/i.exec(t))) return { intent: 'change', args: { payload: { kind: 'update_task', id: Number(m[1]), changes: { status: m[2].toLowerCase() } } satisfies ChangePayload } };
  if (/plan budget|next (season|edition|year)'?s? budget/i.test(t) && amount) return { intent: 'plan', args: { budget: amount, propose: true } };
  if ((m = /\b(stop line|scale line|minimum registrations)\b/i.exec(t)) && amount != null) {
    const key = { 'stop line': 'stop_line', 'scale line': 'scale_line', 'minimum registrations': 'min_window_regs' }[m[1].toLowerCase()] as string;
    return { intent: 'change', args: { payload: { kind: 'set_assumption', key, value: amount } satisfies ChangePayload, userValue: amount } };
  }
  if (!ids.length) return null;
  const id = ids[0];
  const name = campaigns.find((c) => c.campaignId === id)?.campaignName;
  if (/\breopen\b/i.test(t)) return { intent: 'change', args: { payload: { kind: 'reopen_channel', campaignId: id, campaignName: name, asOf: scope.asOf, reason: 'Reopened through Usher' } satisfies ChangePayload } };
  if (/planned budget/i.test(t) && amount != null) return { intent: 'change', args: { payload: { kind: 'campaign_meta', campaignId: id, campaignName: name, changes: { plannedBudgetInr: amount } } satisfies ChangePayload, userValue: amount } };
  if ((m = /\b(?:tag|mark|flag|set)\b.{0,40}\b(?:as|for|to)\s+(scale|change|stop|done|paused|active|stopped|planned)\b/i.exec(t))) {
    const v = m[1].toLowerCase();
    const changes = ['scale', 'change', 'stop'].includes(v) ? { decisionTag: v } : { status: v };
    return { intent: 'change', args: { payload: { kind: 'campaign_meta', campaignId: id, campaignName: name, changes } satisfies ChangePayload } };
  }
  if ((m = /^\s*(?:please\s+|can you\s+|could you\s+|let'?s\s+)?(pause|stop|resume|restart|activate)\b/i.exec(t))) {
    const v = m[1].toLowerCase();
    const changes = v === 'pause' ? { status: 'paused' } : v === 'stop' ? { status: 'stopped', decisionTag: 'stop' } : { status: 'active' };
    return { intent: 'change', args: { payload: { kind: 'campaign_meta', campaignId: id, campaignName: name, changes } satisfies ChangePayload } };
  }
  const owner = /\b(?:assign|give)\b/i.test(t) ? parseOwner(original.replace(/\bto\s+(?=[A-Z])/, 'assign to '), campaigns) : null;
  if (owner) return { intent: 'change', args: { payload: { kind: 'campaign_meta', campaignId: id, campaignName: name, changes: { owner } } satisfies ChangePayload } };
  return null;
}

function buildKpi(clauses: string[], inherited: string[]): Record<string, unknown> {
  const items: { measure: string; campaignIds: string[] | null; dimension: Dim | null }[] = [];
  const groupIds = [...new Set(clauses.flatMap(idsIn))];
  const text = clauses.join(' , ');
  let last: string[] = [];
  let pooled: string[] | null = null;
  for (const c of clauses) {
    const ms = findMeasures(stripCampaignTokens(c));
    const es = idsIn(c);
    const strongAnywhere = clauses.some((x) => STRONG_OVERALL.test(x));
    const namedEarlier = clauses.slice(0, clauses.indexOf(c)).some((x) => idsIn(x).length > 0);
    const ov = STRONG_OVERALL.test(c) || (OVERALL_WORDS.test(c) && (strongAnywhere || !groupIds.length || (namedEarlier && !es.length)));
    const dim = findDimension(c);
    if (/@@C\d+@@\+@@C\d+@@/.test(c) && (POOL_WORDS.test(text))) pooled = es;
    const measures = ms.length ? ms : last;
    if (!measures.length) continue;
    if (!ms.length && !es.length && !dim) continue;
    const scope = es.length ? es : ov || dim === 'campaign' ? null : groupIds.length ? groupIds : inherited.length ? inherited : null;
    if (es.length && ov && ms.length) for (const m of measures) items.push({ measure: m, campaignIds: null, dimension: null });
    for (const m of measures) {
      if (!ms.length && !dim && items.some((i) => i.measure === m && JSON.stringify(i.campaignIds) === JSON.stringify(scope))) continue;
      // "how many registrations ... and how do they split by status": the split replaces a bare repeat
      items.push({ measure: m, campaignIds: scope, dimension: dim, ...(ov && !es.length ? { overall: true } : {}) } as (typeof items)[number]);
    }
    if (ms.length) last = ms;
  }
  // a clause that only named channels after a measure with no channel: scope the earlier bare items too
  if (groupIds.length && !clauses.some((c) => STRONG_OVERALL.test(c))) for (const i of items) if (!i.campaignIds && i.dimension !== 'campaign' && !(i as { overall?: boolean }).overall) i.campaignIds = groupIds;
  const ratio = /\bconversion\b|\bconvert|\bratio\b|\bper\b/i.test(text) && items.length === 2 && !items.some((i) => i.dimension);
  return { items, pooled, ratio };
}

export interface InstantOptions { skipConfirm?: boolean }

export async function answerInstant(question: string, viewScope: Scope, context: UsherContext, ctx: ToolContext): Promise<Draft> {
  const q = question.trim().slice(0, 600);
  const out = new Out(ctx);
  const campaigns: CampaignLite[] = (await M.listCampaigns(viewScope)).campaigns.map((c) => ({ campaignId: c.campaignId, campaignName: c.campaignName, channel: c.channel, owner: c.owner ?? c.sourceOwner ?? null }));
  const name = (id: string) => campaigns.find((c) => c.campaignId === id)?.campaignName ?? id;
  const draft: Draft = { recognised: true, answer: '', out, plans: [], scope: viewScope, from: null, to: null, campaignIds: [] };
  const last = context.last;

  // ---- yes / no to a pending proposal ----
  if (context.pendingProposal && q.length < 60) {
    if (YES.test(q)) { draft.decision = 'confirm'; return draft; }
    if (NO.test(q)) { draft.decision = 'decline'; return draft; }
  }

  if (!context.pendingProposal && q.length < 40 && (YES.test(q) || NO.test(q)) && !/\?/.test(q) && q.split(/\s+/).length <= 5) {
    out.outcome = 'not_understood';
    out.say('There is nothing waiting for a yes or a no. Ask me to create a task or to change something first.');
    out.suggest('Create a task to review Creator Partners spend.', 'Which channels are stopped today?', 'What should we scale, change or stop?');
    draft.answer = out.lines.join('\n');
    draft.plans = [];
    return draft;
  }

  const dates = parseDates(q, viewScope.asOf);
  const tagged = tagCampaigns(dates.text, campaigns);
  const t = tagged.text;
  ctx.userNumbers = userNumbers(t);
  const bare = stripCampaignTokens(t);
  const isTask = TASK.test(t);
  const elliptical = ELLIPTICAL.test(q) || q.split(/\s+/).length <= 3;
  const refers = /\b(it|its|they|their|them|those|there)\b/i.test(bare) || elliptical;
  let ids = tagged.ids;

  // ---- which date and range ----
  let asOf = viewScope.asOf;
  let from = dates.from;
  let to = dates.to;
  let asOfOverride: string | null = null;
  if (!isTask) {
    if (dates.asOf) asOfOverride = dates.asOf;
    if (dates.budgetChangeRef) {
      const tv = await M.getTargetsAndPace({ workspace: viewScope.workspace, asOf: M.DATA_END });
      const latest = tv.versions[tv.versions.length - 1];
      if (latest && tv.versions.length > 1) {
        if (dates.budgetChangeRef === 'before') asOfOverride = addDays(latest.effectiveDay, -1);
        else if (dates.budgetChangeRef === 'on') asOfOverride = latest.effectiveDay;
        else from = latest.effectiveDay;
      }
    }
    if (dates.shiftDays && last) {
      if (last.from || last.to) { from = last.from ? addDays(last.from, dates.shiftDays) : null; to = last.to ? addDays(last.to, dates.shiftDays) : null; }
      else asOfOverride = addDays(last.asOfOverride ?? last.asOf ?? viewScope.asOf, dates.shiftDays);
    } else if (elliptical && last && !asOfOverride && !from && !to) {
      asOfOverride = last.asOfOverride ?? null;
      from = last.from ?? null;
      to = last.to ?? null;
    }
    if (asOfOverride) asOf = asOfOverride;
  }
  const scope: Scope = { workspace: viewScope.workspace, asOf };
  draft.scope = scope;
  draft.from = from;
  draft.to = to;

  const twoMonths = !!from && !!to && from.slice(0, 7) !== to.slice(0, 7) && /\b(vs\.?|versus|against|compared? (to|with)|than)\b/i.test(t);
  const cache = new Map<string, ToolResult>();
  const env: Env = {
    scope, viewScope, ctx, out, campaigns, question: q, context, from, to, name,
    call: async (tool, args = {}) => {
      const key = tool + JSON.stringify(args);
      if (tool !== 'calculate' && cache.has(key)) return cache.get(key) as ToolResult;
      const r = await runTool(tool, scope, args, ctx);
      cache.set(key, r);
      return r;
    },
  };

  // ---- plan ----
  const plans: PlannedIntent[] = [];
  const inherit = (own: string[]): string[] => (own.length ? own : refers && last?.campaignIds?.length ? last.campaignIds : []);
  const gapHit = isTask ? null : findGap(bare);
  let m: RegExpExecArray | null;

  if (!q) plans.push({ intent: 'help', args: {} });
  else if (asOf > M.DATA_END || (from && from > M.DATA_END)) plans.push({ intent: 'outOfRange', args: { asked: asOf > M.DATA_END ? asOf : from } });
  else if (isTask) {
    const a = parseTask(dates.text, t, campaigns, context);
    a.dueDate = dates.due ?? dates.asOf ?? null;
    plans.push({ intent: 'task', args: a });
  } else if (gapHit) plans.push({ intent: 'gap', args: { key: gapHit.key } });
  else if (/^\s*(help|hi|hello|hey)\b|what can you (do|answer|help)|who are you/i.test(q)) plans.push({ intent: 'help', args: {} });
  else if (NEED.test(t) && userNumbers(t).some((n) => n >= 10)) {
    const target = Math.max(...userNumbers(t).filter((n) => n >= 10 && !(n > 1000000)));
    const pm = /(\d+(?:\.\d+)?)\s*(?:%|percent)/i.exec(t);
    plans.push({ intent: 'need', args: { target, rate: pm ? Number(pm[1]) / 100 : null, campaignId: ids[0] ?? null } });
  } else if ((m = SHOWUP_IF.exec(t))) plans.push({ intent: 'showup', args: { rate: Number(m[1] ?? m[2]) / 100, campaignId: ids[0] ?? null } });
  else if ((m = COUNTERFACTUAL.exec(t))) plans.push({ intent: 'counterfactual', args: { campaignId: m[1], benchmarkId: m[2] } });
  else if ((m = /\b(double|doubling|triple|tripling)\b[^?]{0,40}?@@(C\d+)@@|@@(C\d+)@@[^?]{0,40}?\b(double|doubled|doubling|triple|tripled|tripling)\b/i.exec(t))) {
    const word = (m[1] ?? m[4]).toLowerCase();
    plans.push({ intent: 'whatif', args: { amount: null, from: null, to: m[2] ?? m[3], multiple: word.startsWith('tripl') ? 3 : 2 } });
  } else if (WHATIF.test(t)) {
    const amount = findAmount(t);
    let fromId: string | null = null;
    let toId: string | null = null;
    if ((m = /\b(?:from|out of)\s+@@(C\d+)@@/i.exec(t))) fromId = m[1];
    if ((m = /\b(?:to|into|in|on)\s+@@(C\d+)@@/i.exec(t))) toId = m[1];
    if (!toId && !fromId && ids.length === 1 && amount && /\b(put|add|give|spend|invest)\b/i.test(t)) toId = ids[0];
    plans.push({ intent: 'whatif', args: { amount, from: fromId, to: toId } });
  } else {
    const ch = IMPERATIVE.test(t) ? parseChange(t, dates.text, scope, campaigns) : null;
    if (ch) plans.push(ch);
  }

  if (!plans.length) {
    const clauses = splitClauses(t);
    const groups: Group[] = [];
    const pendingFirst: string[] = [];
    for (const c of clauses) {
      const k = clauseIntent(c);
      if (!k) { if (groups.length) groups[groups.length - 1].clauses.push(c); else pendingFirst.push(c); continue; }
      if (groups.length && groups[groups.length - 1].intent === k) groups[groups.length - 1].clauses.push(c);
      else groups.push({ intent: k, clauses: [...(groups.length ? [] : pendingFirst.splice(0)), c] });
    }
    const multi = groups.length > 1;
    let lastRankIds: string[] = [];
    for (const g of groups) {
      const text = g.clauses.join(' , ');
      const own = idsIn(text);
      const gIds = multi ? (own.length ? own : []) : inherit(own.length ? own : ids);
      switch (g.intent) {
        case 'kpi': {
          const ms2 = findMeasures(stripCampaignTokens(text));
          if (!own.length && lastRankIds.length >= 2 && ms2.length && !findDimension(text)) { for (const mm of ms2) plans.push({ intent: 'rank', args: { measure: mm, campaignIds: lastRankIds, pooled: null, direction: null } }); break; }
          plans.push({ intent: 'kpi', args: buildKpi(g.clauses, multi ? [] : inherit([])) });
          break;
        }
        case 'rank': {
          const ms = findMeasures(stripCampaignTokens(text));
          if (own.length <= 1 && ms.length && twoMonths && !/channel|campaign/i.test(text)) { plans.push({ intent: 'kpi', args: { items: ms.map((mm) => ({ measure: mm, campaignIds: own.length ? own : null, dimension: 'month' })), pooled: null } }); break; }
          const timeWord = /\b(week|month|day)s?\b/i.exec(text);
          if (own.length <= 1 && ms.length && timeWord && !/channel|campaign/i.test(text)) { plans.push({ intent: 'kpi', args: { items: ms.map((mm) => ({ measure: mm, campaignIds: own.length ? own : null, dimension: timeWord[1].toLowerCase() })), pooled: null } }); break; }
          let rIds = own;
          const compareCue = /\bcompare[ds]?\b|\bversus\b|\bvs\b|\bagainst\b|\bthan\b/i.test(text);
          if (compareCue && rIds.length === 1 && last?.campaignIds?.length && /\b(that|it|this|those)\b/i.test(text)) rIds = [...last.campaignIds.filter((x) => x !== rIds[0]).slice(0, 1), ...rIds];
          const measure = ms[0] ?? (/\b(that|it|this|those|same)\b/i.test(text) || elliptical ? last?.measures?.[0] ?? null : null);
          const pooled = REST_WORDS.test(text) && rIds.length ? { group: rIds, rest: true } : null;
          const direction = /\bworst\b|\bbottom\b|weakest|poorest|least effective/i.test(text) ? 'worst' : /\bbest\b|\btop\b|strongest|most effective/i.test(text) ? 'best' : /cheapest|cheaper|\blowest\b|\bleast\b|\bfewest\b/i.test(text) ? 'low' : /\bhighest\b|\bmost\b|priciest|expensive|costliest/i.test(text) ? 'high' : null;
          const change = /\bimprov\w*|\bgot (?:better|worse)|\bworsen\w*|\bdeteriorat\w*|\bdeclin\w*|\b(?:grew|growth|rose|risen|fell|fallen|slipped|jumped|surged)\b|\b(?:biggest|largest|most) (?:change|increase|rise|jump|gain|fall|decline)\b/i.test(text);
          const yesNo = /^\s*(?:is|was|are|were|does|did|has|have)\b/i.test(text) && rIds.length === 1;
          // "compare A and B on cost per registration and show-up": one comparison per measure (blind review, 27 Nov)
          if (rIds.length >= 2 && ms.length > 1) { for (const mm of ms) plans.push({ intent: 'rank', args: { measure: mm, campaignIds: rIds, pooled: null, direction } }); lastRankIds = rIds; break; }
          plans.push({ intent: 'rank', args: { measure, campaignIds: rIds, pooled, direction, change, yesNo } });
          if (rIds.length >= 2) lastRankIds = rIds;
          break;
        }
        case 'stop': {
          const nm = /\blast\s+(\w+)\s+(?:weekly\s+)?readings?\b/i.exec(text);
          const n = nm ? wordOrNumber(nm[1]) : /\breadings\b/i.test(text) ? 3 : null;
          plans.push({ intent: 'stop', args: {
            campaignIds: gIds,
            list: /which (channels?|campaigns?)|any (channels?|campaigns?)|what('s| is| are) stopped|anything stopped/i.test(text),
            why: /\bwhy\b|\breason|explain|how come/i.test(text),
            savings: /\bunspent\b|held back|hold(s)? back|\bfrozen\b|\bfreeze\b|\bsav(e|ed|ing)\b/i.test(text),
            explain: /how does|how do|what is the stop rule|explain the|how .* work|stop line|scale line/i.test(text) && !gIds.length,
            nReadings: n,
          } });
          break;
        }
        case 'release': {
          const weeks: number[] = [];
          if (/week[- ]?(4|four)\b|\b(4|four)[- ]week\b|first (half|checkpoint)/i.test(text)) weeks.push(4);
          if (/week[- ]?(6|six)\b|\b(6|six)[- ]week\b|second (half|checkpoint)/i.test(text)) weeks.push(6);
          plans.push({ intent: 'release', args: { weeks, yesNo: /^\s*(did|does|do|has|have|is|are|was|were|will|would)\b|\bpass(ed|es)?\b|\bclear(ed)?\b/i.test(text) } });
          break;
        }
        case 'plan': plans.push({ intent: 'plan', args: { budget: findAmount(t), propose: false } }); break;
        case 'leak': plans.push({ intent: 'leak', args: { campaignIds: gIds, byChannel: findDimension(text) === 'campaign', gate: /\bgate\b|turned away|\bdenied\b|refused|not admitted|unverified/i.test(text), stuck: /wait-?list|only interested|\bstuck\b|\blimbo\b/i.test(text) && !/\blos[et]\b|never attended|no-?show/i.test(text) } }); break;
        case 'targets': {
          const topics = targetTopics(g.clauses);
          plans.push({ intent: 'targets', args: { topics } });
          if (/what (has |have )?changed|what'?s (new|different)/i.test(text) && (from || to)) plans.push({ intent: 'kpi', args: { items: [{ measure: 'spend', campaignIds: null, dimension: null }, { measure: 'registrations', campaignIds: null, dimension: null }], pooled: null } });
          break;
        }
        case 'funnel': {
          // "which channel had the biggest drop from registration to confirmation": a channel ranking on that step (blind review, 27 Nov)
          const step = findMeasures(stripCampaignTokens(text)).find((x) => ['confirm_rate', 'show_rate', 'show_rate_confirmed', 'session_to_start', 'start_to_registration'].includes(x));
          if (/which (?:channel|campaign)|by channel|each channel/i.test(text) && step) { plans.push({ intent: 'rank', args: { measure: step, campaignIds: [], pooled: null, direction: 'worst' } }); break; }
          plans.push({ intent: 'funnel', args: { bottleneck: /bottleneck|biggest drop|where .*\b(drop|lose)/i.test(text) } });
          break;
        }
        case 'quality': plans.push({ intent: 'quality', args: {} }); break;
        case 'summary': plans.push({ intent: 'summary', args: { campaignIds: gIds } }); break;
        case 'owner': plans.push({ intent: 'owner', args: { campaignIds: gIds } }); break;
        case 'hindsight':
          plans.push({ intent: 'rank', args: { measure: 'cost_per_attendee', campaignIds: [], pooled: null, direction: null } });
          plans.push({ intent: 'kpi', args: { items: [{ measure: 'show_rate', campaignIds: null, dimension: 'campaign' }], pooled: null } });
          break;
        case 'tasks': plans.push({ intent: 'tasks', args: { status: /\bdone\b|completed|finished/i.test(text) ? 'done' : /\bdoing\b|in progress/i.test(text) ? 'doing' : /\bdropped\b/i.test(text) ? 'dropped' : null, open: /\bopen\b|pending|outstanding|to-?do|still to do/i.test(text), overdue: /overdue|late\b/i.test(text), owner: parseOwner(dates.text, campaigns), campaignId: own[0] ?? null } }); break;
        case 'why': plans.push({ intent: 'why', args: { campaignIds: own.length ? own : inherit(ids) } }); break;
        case 'define': plans.push({ intent: 'define', args: { measures: findMeasures(stripCampaignTokens(text)) } }); break;
      }
    }
    // ---- follow-ups that carry no intent of their own ----
    const shortFollowUp = ELLIPTICAL.test(q) || /^\s*(for|in|on|at|and)\b/i.test(q) || q.split(/\s+/).length <= 4;
    if (!plans.length && last?.plans?.length && shortFollowUp && (ids.length || dates.shiftDays || asOfOverride || from || to)) {
      for (const p of last.plans) {
        const args = JSON.parse(JSON.stringify(p.args)) as Record<string, any>;
        if (ids.length) {
          if (p.intent === 'kpi') for (const i of args.items ?? []) { i.campaignIds = ids; if (i.dimension === 'campaign') i.dimension = null; }
          else if (p.intent === 'counterfactual') args.campaignId = ids[0];
          else if (p.intent === 'whatif') args.to = ids[0];
          else if (p.intent === 'rank') { args.campaignIds = ids; args.pooled = null; }
          else if ('campaignIds' in args) args.campaignIds = ids;
          if (p.intent === 'kpi') args.pooled = null;
          if (p.intent === 'stop') args.list = false;
        }
        if (['kpi', 'rank', 'stop', 'leak', 'why', 'counterfactual', 'whatif', 'targets', 'funnel', 'release', 'owner', 'summary'].includes(p.intent)) plans.push({ intent: p.intent, args });
      }
    }
    if (!plans.length && /^\s*why\b/i.test(q) && last) plans.push({ intent: 'why', args: { campaignIds: last.campaignIds ?? [] } });
  }

  // a single-intent stop / leak question with no channel named keeps the channels of the previous turn only when it refers back
  draft.plans = plans;
  if (!plans.length) {
    draft.recognised = false;
    out.outcome = 'not_understood';
    out.say('I could not match that to something I can compute from this data, so I have not guessed.');
    out.say('I can look up any measure (overall, by channel, by week, for a date), compare channels, explain the stop rule and the release test, show where registrants were lost, run a what-if, list tasks or propose one.');
    out.suggest('How many people actually attended the festival?', 'Which channels are stopped today?', 'What data do you have?');
    await env.call('describe_data');
  } else {
    for (const p of plans) {
      const h = HANDLERS[p.intent];
      if (!h) continue;
      if (p.intent === 'change' && typeof p.args.userValue === 'number') ctx.userNumbers.push(p.args.userValue as number);
      await h(p.args, env);
    }
    if (!out.lines.length) { draft.recognised = false; out.outcome = 'not_understood'; out.say('I understood the topic but could not work out what to compute. Try naming the measure and the channel.'); }
  }
  if (asOfOverride && asOfOverride !== viewScope.asOf && out.outcome === 'answered') {
    ctx.facts.set('question.date', { id: 'question.date', label: 'Date named in the question', value: asOfOverride, unit: 'date', kind: 'user', source: 'question', filters: [], asOf, workspace: scope.workspace });
    out.lines.unshift(`As of ${out.v('question.date')} (the date in your question):`);
  }
  if (from || to) for (const [k, v] of [['question.from', from], ['question.to', to]] as const) if (v) ctx.facts.set(k, { id: k, label: 'Date range in the question', value: v, unit: 'date', kind: 'user', source: 'question', filters: [], asOf, workspace: scope.workspace });
  draft.answer = out.lines.join('\n');
  draft.campaignIds = [...new Set([...(plans.some((p) => ['task', 'change'].includes(p.intent)) ? [] : ids), ...out.focus])];
  if (!draft.campaignIds.length && last && (out.outcome === 'proposal')) draft.campaignIds = last.campaignIds ?? [];
  void longDate;
  return draft;
}
