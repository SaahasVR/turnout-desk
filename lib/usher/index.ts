// Usher's entry point: instant answer first, AI wording second, the checker last. Used by the API route, the
// evaluation runner and the tests.
import * as M from '../metrics.ts';
import { ValidationError, normalizeScope } from '../db.ts';
import type { Scope } from '../db.ts';
import type { Fact, ToolCallRecord, UsherContext, UsherRequest, UsherResponse } from './types.ts';
import { show } from './format.ts';
import { ToolContext } from './tools.ts';
import { answerInstant } from './instant.ts';
import { templateFromFacts, verifyAnswer } from './verify.ts';
import { confirmProposal } from './confirm.ts';
import { FAILURE_WORDS, answerWithTools, llmConfigFromEnv, rephrase, reserveModelCall } from './llm.ts';
import type { LlmConfig, TurnDeps } from './llm.ts';

export interface AskOptions {
  /** Injected in tests; defaults to the environment. Pass null to force instant answers. */
  llm?: LlmConfig | null;
  reserve?: () => Promise<boolean>;
}

function cleanContext(c: unknown): UsherContext {
  if (!c || typeof c !== 'object') return {};
  const x = c as UsherContext;
  const out: UsherContext = {};
  if (x.last && typeof x.last === 'object' && Array.isArray(x.last.plans)) {
    out.last = {
      question: String(x.last.question ?? '').slice(0, 600),
      plans: x.last.plans.slice(0, 6).filter((p) => p && typeof p.intent === 'string' && p.args && typeof p.args === 'object'),
      campaignIds: Array.isArray(x.last.campaignIds) ? x.last.campaignIds.filter((s) => typeof s === 'string' && /^C\d{2}$/.test(s)).slice(0, 7) : [],
      measures: Array.isArray(x.last.measures) ? x.last.measures.filter((s) => typeof s === 'string').slice(0, 8) : [],
      asOf: typeof x.last.asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.last.asOf) ? x.last.asOf : '',
      asOfOverride: typeof x.last.asOfOverride === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.last.asOfOverride) ? x.last.asOfOverride : null,
      from: typeof x.last.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.last.from) ? x.last.from : null,
      to: typeof x.last.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.last.to) ? x.last.to : null,
      taskHint: typeof x.last.taskHint === 'string' ? x.last.taskHint.slice(0, 200) : null,
      facts: Array.isArray(x.last.facts) ? x.last.facts.slice(0, 40).filter((f) => f && typeof f.id === 'string' && typeof f.label === 'string').map((f) => ({ id: f.id.slice(0, 120), label: f.label.slice(0, 200), value: typeof f.value === 'number' || typeof f.value === 'string' ? f.value : null, unit: f.unit, kind: f.kind, shown: String(f.shown ?? '').slice(0, 80) })) : [],
    };
  }
  if (x.pendingProposal && typeof x.pendingProposal === 'object' && (x.pendingProposal.type === 'task' || x.pendingProposal.type === 'change')) out.pendingProposal = x.pendingProposal;
  return out;
}

function evidenceOf(ctx: ToolContext, scope: Scope, facts: Fact[], dataVersion: number): UsherResponse['evidence'] {
  const tools: ToolCallRecord[] = ctx.calls.map((c) => ({ tool: c.meta.tool, args: c.meta.args, filters: c.meta.filters, rowCounts: c.meta.rowCounts }));
  const filters: string[] = [];
  const rowCounts: Record<string, number> = {};
  for (const c of ctx.calls) {
    for (const f of c.meta.filters) if (!filters.includes(f) && filters.length < 14) filters.push(f);
    for (const [k, v] of Object.entries(c.meta.rowCounts)) rowCounts[k] = Math.max(rowCounts[k] ?? 0, v);
  }
  return { tools, filters, rowCounts, asOf: scope.asOf, workspace: scope.workspace, dataVersion, facts };
}

export function aiConfigured(): boolean {
  return llmConfigFromEnv() !== null;
}

export async function askUsher(req: UsherRequest, options: AskOptions = {}): Promise<UsherResponse> {
  const viewScope = normalizeScope({ workspace: req.workspace, asOf: req.asOf });
  const question = String(req.question ?? '').replace(/\s+/g, ' ').trim().slice(0, 600);
  const context = cleanContext(req.context);
  const ctx = new ToolContext(question);
  const cfg = options.llm === undefined ? llmConfigFromEnv() : options.llm;
  const aiWanted = req.ai !== false;
  let modeNote = !cfg ? 'Instant answers (no AI key is configured)' : !aiWanted ? 'Instant answers (AI wording is switched off)' : 'Instant answers';

  let draft;
  try {
    draft = await answerInstant(question, viewScope, context, ctx);
  } catch (e) {
    if (!(e instanceof ValidationError)) throw e;
    const v = await M.getDataVersion(viewScope);
    return { answer: e.message, mode: 'instant', modeNote, outcome: 'error', evidence: evidenceOf(ctx, viewScope, [], v.dataVersion), assumptions: [], caveats: [], context: { last: context.last, pendingProposal: context.pendingProposal ?? null }, suggestions: ['How many people actually attended the festival?', 'Which channels are stopped today?', 'What data do you have?'] };
  }
  const scope = draft.scope;

  // ---- yes / no to a pending proposal ----
  if (draft.decision) {
    const pending = context.pendingProposal;
    if (draft.decision === 'decline' || !pending) {
      const v = await M.getDataVersion(viewScope);
      return { answer: 'Nothing was saved. The proposal is discarded.', mode: 'instant', modeNote, outcome: 'declined', evidence: evidenceOf(ctx, viewScope, [], v.dataVersion), assumptions: [], caveats: [], context: { last: context.last, pendingProposal: null }, suggestions: ['Which channels are stopped today?', 'What should we scale, change or stop?', 'List the open tasks.'] };
    }
    try {
      const w = await confirmProposal(pending, viewScope.workspace);
      const facts: Fact[] = [
        { id: 'written.dataVersion', label: 'Data version after saving', value: w.dataVersion, unit: 'count', kind: 'data', source: 'confirm', filters: [], asOf: viewScope.asOf, workspace: viewScope.workspace },
        { id: 'written.entityId', label: `Saved ${w.entity}`, value: w.entityId, unit: 'text', kind: 'data', source: 'confirm', filters: [], asOf: viewScope.asOf, workspace: viewScope.workspace },
      ];
      return { answer: `${w.summary}. It is recorded in the change log with Usher as the source. Data version is now ${show(facts[0])}.`, mode: 'instant', modeNote, outcome: 'confirmed', evidence: evidenceOf(ctx, viewScope, facts, w.dataVersion), assumptions: [], caveats: [], written: { entity: w.entity, entityId: w.entityId, auditId: w.auditId, dataVersion: w.dataVersion }, context: { last: context.last, pendingProposal: null }, suggestions: ['List the open tasks.', 'Which channels are stopped today?', 'What should we scale, change or stop?'] };
    } catch (e) {
      if (!(e instanceof Error) || (e.name !== 'ValidationError' && e.name !== 'EditLimitError')) throw e;
      const v = await M.getDataVersion(viewScope);
      return { answer: `Nothing was saved: ${e.message}`, mode: 'instant', modeNote, outcome: 'error', evidence: evidenceOf(ctx, viewScope, [], v.dataVersion), assumptions: [], caveats: [], context: { last: context.last, pendingProposal: pending }, suggestions: [] };
    }
  }

  const out = draft.out;
  const year = Number(viewScope.asOf.slice(0, 4));
  const allowedDates = [viewScope.asOf, scope.asOf];
  const check = (text: string) => verifyAnswer({ text, facts: [...ctx.facts.values()], userNumbers: ctx.userNumbers, allowedDates, defaultYear: year });

  let answer = draft.answer;
  let mode: 'instant' | 'ai' = 'instant';
  let usedFacts = out.used;
  let proposal = out.proposal;
  let outcome = out.outcome;

  // the instant answer is checked like any other prose
  if (!check(answer).ok) answer = templateFromFacts(usedFacts, show);

  // ---- AI wording ----
  if (cfg && aiWanted && question) {
    const deps: TurnDeps = { cfg, reserve: options.reserve ?? (async () => (await reserveModelCall()).allowed) };
    try {
      if (!draft.recognised) {
        const before = ctx.calls.length;
        const r = await answerWithTools(question, scope, ctx, deps, context.last?.question);
        const gathered = ctx.calls.slice(before).flatMap((c) => c.facts);
        if (r.text && check(r.text).ok && !(gathered.some((f) => f.value !== null) && claimsMissing(r.text))) {
          answer = r.text; mode = 'ai'; outcome = r.proposal ? 'proposal' : 'answered'; usedFacts = gathered; proposal = r.proposal;
          modeNote = `AI wording on (${r.model}); every number checked against the facts`;
        } else if (gathered.some((f) => f.value !== null) && (r.text || r.failure)) {
          answer = templateFromFacts(gathered.filter((f) => f.kind !== 'user'), show, 'I could not word this reliably, so here are the figures the tools returned:');
          usedFacts = gathered; outcome = r.proposal ? 'proposal' : 'answered'; proposal = r.proposal;
          modeNote = `Instant answers (${r.text ? FAILURE_WORDS.unverified : FAILURE_WORDS[r.failure ?? 'no_text']})`;
        } else modeNote = `Instant answers (${r.text ? FAILURE_WORDS.unverified : FAILURE_WORDS[r.failure ?? 'no_text']})`;
      } else if (outcome === 'answered' && usedFacts.length) {
        const r = await rephrase(question, answer, usedFacts, scope, deps);
        if (r.text && check(r.text).ok && r.text.length <= answer.length * 2 + 200 && !claimsMissing(r.text)) { answer = r.text; mode = 'ai'; modeNote = `AI wording on (${r.model}); every number checked against the facts`; }
        else modeNote = `Instant answers (${r.text ? FAILURE_WORDS.unverified : FAILURE_WORDS[r.failure ?? 'no_text']})`;
      } else modeNote = 'Instant answers (refusals, proposals and confirmations are never reworded by the AI)';
    } catch (e) {
      if (e instanceof ValidationError) modeNote = `Instant answers (${FAILURE_WORDS.no_text})`;
      else throw e;
    }
  }

  let dataVersion = 0;
  for (const c of ctx.calls) dataVersion = Math.max(dataVersion, c.meta.dataVersion);
  if (!dataVersion) dataVersion = (await M.getDataVersion(viewScope)).dataVersion;

  const snapshot = usedFacts.slice(0, 40).map((f) => ({ id: f.id, label: f.label, value: f.value, unit: f.unit, kind: f.kind, shown: show(f) }));
  const carry = outcome === 'proposal' || outcome === 'not_understood';
  const nextContext: UsherContext = {
    last: carry && context.last ? context.last : {
      question, plans: draft.plans, campaignIds: draft.campaignIds, measures: out.measures, asOf: scope.asOf,
      asOfOverride: scope.asOf !== viewScope.asOf ? scope.asOf : null, from: draft.from, to: draft.to, taskHint: out.taskHint, facts: snapshot,
    },
    pendingProposal: proposal ?? null,
  };
  const assumptions = [...out.assumptions];
  if (usedFacts.some((f) => f.kind === 'assumption' || f.basis?.includes('assumption')) && !assumptions.length) assumptions.push('This answer uses figures labelled as assumptions; see the tags in the evidence.');
  return {
    answer, mode, modeNote, outcome, ...(out.missingField ? { missingField: out.missingField } : {}),
    evidence: evidenceOf(ctx, scope, usedFacts, dataVersion),
    assumptions, caveats: out.caveats, ...(proposal ? { proposal } : {}),
    context: nextContext, suggestions: out.suggestions.slice(0, 3),
  };
}

export type { UsherRequest, UsherResponse, UsherContext } from './types.ts';


/** The model may not say the data is missing when the tools returned figures: that would be a false refusal.
 *  Such wording is discarded and the instant answer is shown instead (found in a live check on 27 Nov 2026). */
export function claimsMissing(text: string): boolean {
  return /\b(cannot|can't|can not|unable to)\s+(answer|calculate|compute|determine|say)\b|\bdoes not (contain|exist|include|have)\b|\b(is|are) (missing|not available|unavailable)\b|\bno data\b|\bnot in the data\b/i.test(text);
}
