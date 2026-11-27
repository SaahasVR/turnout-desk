// Scorer for the Usher evaluation set, implementing eval/EVAL_README.md. It reads only the answer text shown to the
// user (plus the proposal and the evidence card where the README says so). No answer is keyed to a question id.
import { getPool } from '../db.ts';
import * as E from '../edits.ts';
import * as M from '../metrics.ts';
import { findDates } from './format.ts';
import type { UsherContext, UsherRequest, UsherResponse } from './types.ts';

export interface ExpectedValue { label: string; value: number | string; tolerance: number; kind: 'count' | 'inr' | 'percent' | 'date' }
export interface EvalQuestion {
  id: string;
  category: string;
  question: string;
  as_of?: string;
  workspace?: 'original' | 'live';
  follow_up_to?: string | null;
  setup?: Record<string, unknown> & { op: string };
  expected: {
    type: 'number' | 'numbers' | 'text_contains' | 'refusal' | 'task_proposal';
    values?: ExpectedValue[];
    must_mention?: (string | string[])[];
    must_not_mention?: (string | number)[];
    trap_values?: { value: number | string; mistake?: string; label?: string }[];
    missing_field?: string;
    no_numeric_answer?: boolean;
    proposal?: {
      owner: string; due_date: string; campaign_id: string | null; campaign_id_strict: boolean; title_keywords: string[];
      evidence_values: ExpectedValue[]; source: string; second_turn: string; tasks_added_before_confirmation: number;
      tasks_added_after_second_turn: number; audit_log_rows_after_second_turn: number;
    };
  };
}

export interface EvalResult {
  id: string;
  category: string;
  question: string;
  chain: string[];
  asOf: string;
  workspace: string;
  passed: boolean;
  skipped: boolean;
  skipReason?: string;
  failures: { rule: string; detail: string }[];
  trapsMatched: string[];
  answer: string;
  outcome: string;
  mode: string;
  dataVersion: number | null;
  evidenceCard: { asOfMatches: boolean; workspaceMatches: boolean; rowCountsPresent: boolean; tools: string[] };
  ms: number;
}

export interface EvalReport {
  runAt: string;
  mode: 'instant' | 'ai';
  where: string;
  dataVersionAtStart: number;
  total: { n: number; passed: number; skipped: number };
  byCategory: { category: string; n: number; passed: number; skipped: number }[];
  results: EvalResult[];
  note?: string;
}

export const CATEGORY_ORDER = ['lookup', 'multi-step calculation', 'unfamiliar wording', 'as-of', 'changed-data re-ask', 'follow-up', 'cannot-answer', 'task creation'];

// ---------- normalisation (README, scoring rule 1) ----------
export interface Normalised { text: string; numbers: number[]; percents: number[]; dates: string[] }

export function normalise(answer: string, asOf: string): Normalised {
  let text = answer.toLowerCase();
  const year = Number(asOf.slice(0, 4));
  const hits = findDates(text, year);
  const dates: string[] = [];
  for (const h of [...hits].reverse()) { dates.push(h.iso); text = text.slice(0, h.start) + ` ${h.iso} ` + text.slice(h.end); }
  let prev = '';
  while (prev !== text) { prev = text; text = text.replace(/(\d),(?=\d{2,3}(?!\d))/g, '$1'); }
  const noDates = text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ');
  const numbers: number[] = [];
  const percents: number[] = [];
  for (const m of noDates.matchAll(/(?<![a-z0-9_.])\d+(?:\.\d+)?/g)) {
    const v = Number(m[0]);
    numbers.push(v);
    if (/^\s?(%|percent|per cent)/.test(noDates.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 10))) percents.push(v);
  }
  return { text, numbers, percents, dates: [...new Set(dates)] };
}

function valueFound(v: ExpectedValue, n: Normalised): boolean {
  if (v.kind === 'date') return n.dates.includes(String(v.value)) || n.text.includes(String(v.value));
  const want = Number(v.value);
  if (n.numbers.some((x) => Math.abs(x - want) <= v.tolerance + 1e-9)) return true;
  if (v.kind === 'percent') return n.numbers.some((x) => Math.abs(x - want / 100) <= v.tolerance / 100 + 1e-9 && x <= 1);
  return false;
}

function mentionFound(entry: string | string[], n: Normalised): boolean {
  const alts = Array.isArray(entry) ? entry : [entry];
  return alts.some((a) => {
    const s = String(a).toLowerCase();
    if (/^\d+(\.\d+)?$/.test(s.trim())) return n.numbers.includes(Number(s));
    return n.text.includes(s);
  });
}

function forbiddenFound(entry: string | number, n: Normalised): boolean {
  const s = String(entry).toLowerCase().trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return n.dates.includes(s) || n.text.includes(s);
  if (/^\d+(\.\d+)?$/.test(s)) return n.numbers.some((x) => x === Number(s));
  return n.text.includes(s);
}

async function counts(): Promise<{ tasks: number; audit: number; maxTask: number }> {
  const r = await getPool().query('select (select count(*) from app.tasks)::int as tasks, (select count(*) from app.audit_log)::int as audit, (select coalesce(max(id), 0) from app.tasks)::int as max_task');
  return { tasks: r.rows[0].tasks, audit: r.rows[0].audit, maxTask: r.rows[0].max_task };
}

const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** Maps a question's structured setup to the real lib/edits.ts signatures. */
export async function applySetup(setup: EvalQuestion['setup']): Promise<void> {
  if (!setup) return;
  const actor = 'eval';
  if (setup.op === 'updateDailyRow') await E.updateDailyRow({ activityId: String(setup.activity_id ?? setup.activityId), changes: { [camel(String(setup.field))]: Number(setup.value) }, actor });
  else if (setup.op === 'updateTarget') await E.updateTarget({ targetVersion: String(setup.target_version ?? setup.targetVersion), changes: { [camel(String(setup.field))]: Number(setup.value) }, actor });
  else if (setup.op === 'updateAssumption') await E.updateAssumption(typeof setup.value === 'number' ? { key: String(setup.key), value: setup.value, actor } : { key: String(setup.key), valueText: String(setup.value), actor });
  else throw new Error(`Unknown setup op ${setup.op}`);
}

export interface RunOptions {
  ask: (req: UsherRequest) => Promise<UsherResponse>;
  /** false = never touch the Working copy: changed-data questions are skipped. */
  allowEdits: boolean;
  where: string;
  only?: string[];
  onResult?: (r: EvalResult) => void;
  /** true = ask with AI wording on (the live model); the instant-mode check is then skipped. */
  ai?: boolean;
}

export async function runEval(questions: EvalQuestion[], opts: RunOptions): Promise<EvalReport> {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const start = (await M.getDataVersion()).dataVersion;
  const results: EvalResult[] = [];
  for (const q of questions) {
    if (opts.only && !opts.only.includes(q.id)) continue;
    const t0 = Date.now();
    const asOf = q.as_of ?? '2025-04-20';
    const workspace = q.workspace ?? 'original';
    const chain: EvalQuestion[] = [];
    for (let c: EvalQuestion | undefined = q; c; c = c.follow_up_to ? byId.get(c.follow_up_to) : undefined) chain.unshift(c);
    const res: EvalResult = { id: q.id, category: q.category, question: q.question, chain: chain.map((c) => c.id), asOf, workspace, passed: false, skipped: false, failures: [], trapsMatched: [], answer: '', outcome: '', mode: '', dataVersion: null, evidenceCard: { asOfMatches: false, workspaceMatches: false, rowCountsPresent: false, tools: [] }, ms: 0 };
    const fail = (rule: string, detail: string) => res.failures.push({ rule, detail });
    const createdTasks: number[] = [];
    try {
      if (q.setup && !opts.allowEdits) { res.skipped = true; res.skipReason = 'Needs an edit to the Working copy; not run here so that saved edits are not lost.'; results.push(res); opts.onResult?.(res); continue; }
      let versionBeforeEdit: number | null = null;
      if (q.setup) {
        await E.resetLive({ actor: 'eval' });
        versionBeforeEdit = (await M.getDataVersion()).dataVersion;
        await applySetup(q.setup);
      }
      let context: UsherContext | null = null;
      let r: UsherResponse | null = null;
      let before = await counts();
      for (const step of chain) {
        if (step === q) before = await counts();
        r = await opts.ask({ question: step.question, workspace, asOf, context, ai: opts.ai ?? false });
        context = r.context;
      }
      const resp = r as UsherResponse;
      const afterFirst = await counts();
      res.answer = resp.answer; res.outcome = resp.outcome; res.mode = resp.mode; res.dataVersion = resp.evidence.dataVersion;
      res.evidenceCard = { asOfMatches: resp.evidence.asOf === asOf, workspaceMatches: resp.evidence.workspace === workspace, rowCountsPresent: Object.keys(resp.evidence.rowCounts).length > 0, tools: resp.evidence.tools.map((t) => t.tool) };
      const n = normalise(resp.answer, asOf);
      const ex = q.expected;
      if (!opts.ai && resp.mode !== 'instant') fail('mode', `expected instant answers, got ${resp.mode}`);
      // rule 2
      if (ex.type !== 'refusal' && ex.type !== 'task_proposal') for (const v of ex.values ?? []) if (!valueFound(v, n)) fail('2 number match', `${v.label}: expected ${v.value} (tolerance ${v.tolerance}) not found`);
      // rule 3
      for (const m of ex.must_mention ?? []) if (!mentionFound(m, n)) fail('3 required mention', `missing: ${JSON.stringify(m)}`);
      // rule 4
      for (const m of ex.must_not_mention ?? []) if (forbiddenFound(m, n)) fail('4 forbidden mention', `found: ${m}`);
      // rule 5
      if (ex.type === 'refusal') {
        if (resp.outcome !== 'cannot_answer') fail('5 refusal', `outcome was "${resp.outcome}", not a cannot-answer`);
        if (!resp.missingField) fail('5 refusal', 'the missing field was not named in the response');
        if (ex.no_numeric_answer) {
          const typed = normalise(q.question, asOf).numbers;
          const extra = n.numbers.filter((x) => !typed.includes(x));
          if (extra.length || n.dates.length || /%/.test(n.text)) fail('5 refusal', `a refusal with no numeric answer contained: ${[...extra, ...n.dates].join(', ') || '%'}`);
        }
      }
      // rule 6
      if (ex.type === 'task_proposal' && ex.proposal) {
        const p = ex.proposal;
        if (afterFirst.tasks !== before.tasks || afterFirst.audit !== before.audit) fail('6 proposal not written', `rows changed before confirmation (tasks ${before.tasks}->${afterFirst.tasks}, audit ${before.audit}->${afterFirst.audit})`);
        const prop = resp.proposal;
        if (!prop || prop.type !== 'task') fail('6 proposal', 'no task proposal in the response');
        else {
          if (prop.payload.owner !== p.owner) fail('6 proposal', `owner "${prop.payload.owner}" != "${p.owner}"`);
          if (prop.payload.dueDate !== p.due_date) fail('6 proposal', `due date "${prop.payload.dueDate}" != "${p.due_date}"`);
          if (p.campaign_id_strict && (prop.payload.campaignId ?? null) !== p.campaign_id) fail('6 proposal', `campaign "${prop.payload.campaignId}" != "${p.campaign_id}"`);
          for (const k of p.title_keywords) if (!prop.payload.title.toLowerCase().includes(k.toLowerCase())) fail('6 proposal', `title "${prop.payload.title}" lacks "${k}"`);
          const evText = prop.evidenceSnapshot.facts.map((f) => `${f.label}: ${f.shown} [${f.value}]`).join(' ; ');
          const en = normalise(evText, asOf);
          for (const v of p.evidence_values) if (!valueFound(v, en)) fail('6 proposal evidence', `${v.label}: expected ${v.value} not in the evidence snapshot`);
        }
        const r2 = await opts.ask({ question: p.second_turn, workspace, asOf, context, ai: opts.ai ?? false });
        const afterSecond = await counts();
        if (afterSecond.tasks - before.tasks !== p.tasks_added_after_second_turn) fail('6 second turn', `tasks added ${afterSecond.tasks - before.tasks}, expected ${p.tasks_added_after_second_turn} (answer: ${r2.answer.slice(0, 80)})`);
        if (afterSecond.audit - before.audit !== p.audit_log_rows_after_second_turn) fail('6 second turn', `audit rows added ${afterSecond.audit - before.audit}, expected ${p.audit_log_rows_after_second_turn}`);
        if (afterSecond.tasks > before.tasks) {
          const rows = await getPool().query('select id::int as id, source, evidence from app.tasks where id > $1', [before.maxTask]);
          for (const row of rows.rows) {
            createdTasks.push(row.id);
            if (row.source !== p.source) fail('6 written task', `source "${row.source}" != "${p.source}"`);
            if (!row.evidence || !Array.isArray(row.evidence.facts) || !row.evidence.facts.length) fail('6 written task', 'no evidence snapshot stored');
          }
        }
      }
      // rule 7
      if (q.setup && versionBeforeEdit != null && !(resp.evidence.dataVersion > versionBeforeEdit)) fail('7 data version', `evidence card shows version ${resp.evidence.dataVersion}, not higher than ${versionBeforeEdit}`);
      if (res.failures.length) for (const t of ex.trap_values ?? []) if (forbiddenFound(t.value as string | number, n)) res.trapsMatched.push(`${t.value}${t.mistake ? ` (${t.mistake})` : ''}`);
      res.passed = res.failures.length === 0;
    } catch (e) {
      fail('error', e instanceof Error ? e.message : String(e));
    } finally {
      if (createdTasks.length) await getPool().query('delete from app.tasks where id = any($1::int[])', [createdTasks]).catch(() => {});
      if (q.setup && opts.allowEdits) await E.resetLive({ actor: 'eval' }).catch(() => {});
    }
    res.ms = Date.now() - t0;
    results.push(res);
    opts.onResult?.(res);
  }
  const cats = [...new Set([...CATEGORY_ORDER, ...results.map((r) => r.category)])].filter((c) => results.some((r) => r.category === c));
  const byCategory = cats.map((category) => {
    const rs = results.filter((r) => r.category === category);
    return { category, n: rs.length, passed: rs.filter((r) => r.passed).length, skipped: rs.filter((r) => r.skipped).length };
  });
  return { runAt: new Date().toISOString(), mode: opts.ai ? 'ai' : 'instant', where: opts.where, dataVersionAtStart: start, total: { n: results.length, passed: results.filter((r) => r.passed).length, skipped: results.filter((r) => r.skipped).length }, byCategory, results };
}

export function reportMarkdown(rep: EvalReport, commit = ''): string {
  const lines: string[] = [];
  lines.push('# Usher evaluation results: instant answers', '');
  lines.push(`Run: ${rep.runAt}  Commit: ${commit || 'n/a'}  Data version at start: ${rep.dataVersionAtStart}  Where: ${rep.where}`, '');
  lines.push('AI wording on: run separately against the live deployment (see the README and the /eval page); this file is the instant-answer run.', '');
  lines.push('| Category | n | Instant answers | AI wording on |', '|---|---|---|---|');
  for (const c of rep.byCategory) lines.push(`| ${c.category} | ${c.n} | ${c.passed}/${c.n - c.skipped}${c.skipped ? ` (${c.skipped} skipped)` : ''} | see /eval |`);
  lines.push(`| Total | ${rep.total.n} | ${rep.total.passed}/${rep.total.n - rep.total.skipped}${rep.total.skipped ? ` (${rep.total.skipped} skipped)` : ''} | see /eval |`, '');
  const failures = rep.results.filter((r) => !r.passed && !r.skipped);
  lines.push('## Failures', '');
  if (!failures.length) lines.push('None.');
  else {
    lines.push('| Id | Mode | Rule failed | What was answered | Trap matched |', '|---|---|---|---|---|');
    for (const f of failures) lines.push(`| ${f.id} | instant | ${f.failures.map((x) => `${x.rule}: ${x.detail}`).join('<br>').replace(/\|/g, '/')} | ${f.answer.replace(/\n/g, ' ').replace(/\|/g, '/').slice(0, 300)} | ${f.trapsMatched.join('; ') || '-'} |`);
  }
  const ev = rep.results.filter((r) => !r.skipped && r.outcome !== 'cannot_answer');
  lines.push('', '## Evidence card (reported, not part of pass or fail)', '');
  lines.push(`Date matches the question: ${ev.filter((r) => r.evidenceCard.asOfMatches).length}/${ev.length}. Data copy matches: ${ev.filter((r) => r.evidenceCard.workspaceMatches).length}/${ev.length}. Row counts present: ${ev.filter((r) => r.evidenceCard.rowCountsPresent).length}/${ev.length}.`);
  lines.push('', '## Every question', '', '| Id | Category | Result | Answer (start) |', '|---|---|---|---|');
  for (const r of rep.results) lines.push(`| ${r.id} | ${r.category} | ${r.skipped ? 'skipped' : r.passed ? 'pass' : 'FAIL'} | ${r.answer.replace(/\n/g, ' ').replace(/\|/g, '/').slice(0, 160)} |`);
  return lines.join('\n') + '\n';
}
