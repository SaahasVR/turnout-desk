// Usher end to end in instant-answer mode against the test database: tools and their facts, intents, follow-ups from
// context, point-in-time answers, refusals, proposals with confirm and decline, changed data, and the API contract.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { useTestDatabase } from '../helpers.ts';
import { closePool, getPool } from '../../lib/db.ts';
import type { Scope } from '../../lib/db.ts';
import * as M from '../../lib/metrics.ts';
import * as E from '../../lib/edits.ts';
import { askUsher } from '../../lib/usher/index.ts';
import type { UsherContext, UsherResponse } from '../../lib/usher/types.ts';
import { TOOL_NAMES, ToolContext, runTool } from '../../lib/usher/tools.ts';
import { confirmProposal } from '../../lib/usher/confirm.ts';
import { verifyAnswer } from '../../lib/usher/verify.ts';
import { normalise } from '../../lib/usher/eval.ts';

const FINAL = '2025-04-20';
const orig = (asOf = FINAL): Scope => ({ workspace: 'original', asOf });
const live = (asOf = FINAL): Scope => ({ workspace: 'live', asOf });
const rejects = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => e.name === 'ValidationError' && re.test(e.message));
const counts = async () => (await getPool().query('select (select count(*) from app.tasks)::int t, (select count(*) from app.audit_log)::int a')).rows[0] as { t: number; a: number };

async function ask(question: string, scope: Scope = orig(), context: UsherContext | null = null): Promise<UsherResponse> {
  return askUsher({ question, workspace: scope.workspace, asOf: scope.asOf, context, ai: false }, { llm: null });
}
/** A conversation: each turn gets the context the previous one returned. */
async function chat(scope: Scope, ...questions: string[]): Promise<UsherResponse[]> {
  const out: UsherResponse[] = [];
  let context: UsherContext | null = null;
  for (const q of questions) { const r = await ask(q, scope, context); context = r.context; out.push(r); }
  return out;
}
const nums = (r: UsherResponse) => normalise(r.answer, r.evidence.asOf).numbers;
const has = (r: UsherResponse, ...values: number[]) => { for (const v of values) assert.ok(nums(r).some((x) => Math.abs(x - v) < 0.51), `expected ${v} in: ${r.answer}`); };
const lacks = (r: UsherResponse, ...values: number[]) => { for (const v of values) assert.ok(!nums(r).includes(v), `did not expect ${v} in: ${r.answer}`); };

before(async () => { await useTestDatabase(); await E.resetLive({ actor: 'test' }); });
after(async () => { await E.resetLive({ actor: 'test' }); await closePool(); });

describe('tools', () => {
  test('the nineteen tools are present', () => {
    assert.deepEqual(TOOL_NAMES, ['get_funnel', 'get_targets_and_pace', 'get_campaign_metrics', 'compare_campaigns', 'get_weekly_channel', 'get_stop_rule', 'get_release_test', 'get_leak_ledger', 'get_exclusions', 'get_assumptions', 'query_measure', 'calculate', 'summarise_values', 'simulate_reallocation', 'plan_targets', 'list_tasks', 'describe_data', 'propose_task', 'propose_change']);
  });
  test('every read tool returns { data, facts, meta } with labelled facts', async () => {
    const ctx = new ToolContext('q');
    const calls: [string, Record<string, unknown>][] = [['get_funnel', {}], ['get_targets_and_pace', {}], ['get_campaign_metrics', {}], ['compare_campaigns', { measure: 'show_rate' }], ['get_weekly_channel', { campaign: 'C02' }], ['get_stop_rule', {}], ['get_release_test', {}], ['get_leak_ledger', {}], ['get_exclusions', {}], ['get_assumptions', {}], ['query_measure', { measure: 'spend', dimension: 'campaign', from: '2025-03-15' }], ['plan_targets', { budget_inr: 600000 }], ['list_tasks', {}], ['describe_data', { topic: 'college' }], ['simulate_reallocation', { to: 'C04', amount_inr: 60000 }]];
    for (const [name, args] of calls) {
      const r = await runTool(name, orig(), args, ctx);
      assert.equal(r.meta.tool, name);
      assert.equal(r.meta.asOf, FINAL);
      assert.equal(r.meta.workspace, 'original');
      assert.ok(r.meta.dataVersion >= 1, name);
      assert.ok(r.facts.length > 0, name);
      for (const f of r.facts) {
        assert.ok(f.id && f.label, name);
        assert.ok(['data', 'target', 'assumption', 'derived', 'user'].includes(f.kind), `${name} ${f.id} ${f.kind}`);
        assert.ok(['count', 'inr', 'share', 'inr_per_unit', 'ratio', 'date', 'text'].includes(f.unit), `${name} ${f.id}`);
        assert.deepEqual([f.source, f.asOf, f.workspace], [name, FINAL, 'original']);
      }
    }
    const v = (id: string) => ctx.facts.get(id)?.value;
    assert.equal(v('funnel.verifiedAttendees'), 2050);
    assert.equal(v('funnel.spend'), 274000);
    assert.equal(v('campaign.C02.attended'), 340);
    assert.equal(v('stop.C03.firedOn'), '2025-03-02');
    assert.equal(v('stop.totalUnspentAfterFire'), 41200);
    assert.equal(v('leak.total.notAttended'), 875);
    assert.equal(v('release.wk4.status'), 'released');
    assert.equal(v('plan.base.attendees'), 2470);
    assert.equal(v('excl.dup_checkins'), 20);
    assert.equal(v('raw.checkins'), 3390);
    assert.deepEqual([ctx.facts.get('funnel.goalVisitors')?.kind, ctx.facts.get('stop.line.stop')?.kind, ctx.facts.get('plan.stretch.attendees')?.kind, ctx.facts.get('funnel.spend')?.kind], ['target', 'assumption', 'assumption', 'data']);
  });
  test('arguments are validated against whitelists', async () => {
    const ctx = new ToolContext('q');
    await rejects(runTool('query_measure', orig(), { measure: 'colleges' }, ctx), /must be one of/);
    await rejects(runTool('query_measure', orig(), { measure: 'spend', dimension: 'college' }, ctx), /must be one of/);
    await rejects(runTool('query_measure', orig(), { measure: 'spend', from: '15 March' }, ctx), /YYYY-MM-DD/);
    await rejects(runTool('query_measure', orig(), { measure: 'spend', sql: 'select 1' }, ctx), /does not take "sql"/);
    await rejects(runTool('compare_campaigns', orig(), {}, ctx), /needs "measure"/);
    await rejects(runTool('get_campaign_metrics', orig(), { campaign: 'C99' }, ctx), /Unknown campaign/);
    await rejects(runTool('simulate_reallocation', orig(), { to: 'C04', amount_inr: '60000' }, ctx), /must be a number/);
    await rejects(runTool('drop_tables', orig(), {}, ctx), /Unknown tool/);
  });
  test('calculate: operands must be facts of this turn or numbers the user typed', async () => {
    const ctx = new ToolContext('what if we add 60000', [60000]);
    await runTool('get_funnel', orig(), {}, ctx);
    const r = await runTool('calculate', orig(), { expression: 'a / b', variables: { a: 'funnel.spend', b: 'funnel.verifiedAttendees' }, label: 'Spend per verified attendee', unit: 'inr_per_unit' }, ctx);
    const f = r.facts[0];
    assert.equal(f.kind, 'derived');
    assert.ok(Math.abs((f.value as number) - 274000 / 2050) < 1e-9);
    assert.equal(f.formula, 'Rs 2,74,000 / 2,050 = Rs 134');
    assert.deepEqual(f.basis, ['data']);
    const t = await runTool('calculate', orig(), { expression: 'a + b', variables: { a: 'funnel.budget', b: 60000 }, label: 'Budget with the extra', unit: 'inr' }, ctx);
    assert.equal(t.facts[0].value, 360000);
    assert.deepEqual(t.facts[0].basis?.sort(), ['target', 'user']);
    await rejects(runTool('calculate', orig(), { expression: 'a * b', variables: { a: 'funnel.spend', b: 1.17 }, label: 'x', unit: 'inr' }, ctx), /neither a fact nor a number the user typed/);
    await rejects(runTool('calculate', orig(), { expression: 'a * 2', variables: { a: 'funnel.spend' }, label: 'x', unit: 'inr' }, ctx), /neither a fact nor a number the user typed/);
    await rejects(runTool('calculate', orig(), { expression: 'a + b', variables: { a: 'funnel.spend', b: 'funnel.madeUp' }, label: 'x', unit: 'inr' }, ctx), /not a fact from this conversation turn/);
    await rejects(runTool('calculate', orig(), { expression: 'a + b', variables: { a: 'funnel.spend', b: 'funnel.targetVersion' }, label: 'x', unit: 'inr' }, ctx), /not a fact|no numeric value/);
  });
  test('propose_task and propose_change return a proposal and write nothing', async () => {
    const before = await counts();
    const ctx = new ToolContext('q');
    await runTool('get_stop_rule', orig('2025-03-15'), {}, ctx);
    const r = await runTool('propose_task', orig('2025-03-15'), { title: 'Pause Creator Partners spend', owner: 'Nisha Rao', due_date: '2025-03-17', campaign: 'creator partners', evidence_fact_ids: ['stop.C03.firedOn', 'stop.line.stop'] }, ctx);
    const p = (r.data as any).proposal;
    assert.deepEqual([p.type, p.payload.campaignId, p.payload.owner, p.payload.dueDate, (r.data as any).written], ['task', 'C03', 'Nisha Rao', '2025-03-17', false]);
    assert.deepEqual(p.evidenceSnapshot.facts.map((f: any) => f.shown), ['2 March 2025', 'Rs 250']);
    await rejects(runTool('propose_task', orig(), { title: 'x', evidence_fact_ids: ['nope'] }, ctx), /not a fact from this conversation turn/);
    await rejects(runTool('propose_change', orig(), { change: { kind: 'set_assumption', key: 'stop_line', value: 320 } }, ctx), /Original data is locked/);
    await rejects(runTool('propose_change', live(), { change: { kind: 'set_assumption', key: 'season_start', value: 1 } }, ctx), /can change these settings only/);
    await rejects(runTool('propose_change', live(), { change: { kind: 'drop_everything' } }, ctx), /Unknown kind of change/);
    const c = await runTool('propose_change', live(), { change: { kind: 'set_assumption', key: 'stop_line', value: 320 } }, ctx);
    assert.equal((c.data as any).proposal.type, 'change');
    assert.deepEqual(await counts(), before);
  });
});

describe('response contract', () => {
  test('every answer carries mode, evidence, context and three suggestions', async () => {
    const r = await ask('How many people actually attended the festival?');
    assert.equal(r.mode, 'instant');
    assert.equal(r.outcome, 'answered');
    assert.match(r.modeNote, /Instant answers/);
    assert.deepEqual([r.evidence.asOf, r.evidence.workspace], [FINAL, 'original']);
    assert.ok(r.evidence.dataVersion >= 1);
    assert.deepEqual(r.evidence.tools.map((t) => t.tool), ['get_funnel']);
    assert.ok(r.evidence.rowCounts.checkins > 0);
    assert.ok(r.evidence.filters.some((f) => /External people only/.test(f)));
    assert.ok(r.evidence.facts.some((f) => f.id === 'funnel.verifiedAttendees' && f.value === 2050 && f.kind === 'data'));
    assert.equal(r.suggestions.length, 3);
    assert.equal(r.context.last?.question, 'How many people actually attended the festival?');
    assert.equal(r.context.pendingProposal, null);
    has(r, 2050, 1925, 125);
    lacks(r, 3390, 3370, 2090);
  });
  test('every numeral in every instant answer is backed by a fact (the checker passes on real answers)', async () => {
    const questions = ['What did each attendee cost us?', 'Show me the show-up rate for every channel.', 'Where did we lose the registrants who never attended?', 'Which channels are stopped today?', 'What did the week-4 release test read, and did it pass?', 'What should we scale, change or stop?', 'Why did Paid Social underperform?', 'What does the target ladder look like for a budget of Rs 6,00,000?', 'How many duplicates are in the data?', 'Walk me through the conversion rates.', 'What is the click-through rate by month?', 'How are we doing overall?'];
    for (const q of questions) {
      const r = await ask(q);
      assert.equal(r.outcome, 'answered', q);
      assert.equal(/Here is what the data shows|could not produce/.test(r.answer), false, `fell back to the template: ${q}\n${r.answer}`);
      const typed = normalise(q, FINAL).numbers;
      const v = verifyAnswer({ text: r.answer, facts: r.evidence.facts, userNumbers: typed, allowedDates: [FINAL], defaultYear: 2025 });
      assert.deepEqual(v.unmatched, [], `${q}\n${r.answer}`);
      assert.ok(v.checked > 0, q);
    }
  });
  test('bad input is refused plainly', async () => {
    await assert.rejects(askUsher({ question: 'x', workspace: 'nope' as never }, { llm: null }), /Unknown data copy/);
    await assert.rejects(askUsher({ question: 'x', asOf: '15 March' }, { llm: null }), /not a date/);
    const r = await ask('asdf qwer zxcv');
    assert.equal(r.outcome, 'not_understood');
    assert.match(r.answer, /have not guessed/);
    assert.equal(nums(r).length, 0);
  });
});

describe('lookups, comparisons and calculations', () => {
  test('unfamiliar wording maps to the same measures', async () => {
    has(await ask('Out of everyone who signed up, what fraction actually walked through the gate?'), 68.75);
    const perHead = await ask('What are we paying per head for the influencer channel?');
    assert.match(perHead.answer, /Creator Partners/);
    has(perHead, 337);
    has(await ask('How much have we burned so far and how much is left in the kitty?'), 274000, 26000);
    const friend = await ask('How many people did the invite-a-friend scheme actually get through the door?');
    assert.match(friend.answer, /Student Referrals/);
    has(friend, 275);
  });
  test('both cost-per-attendee definitions are always given together', async () => {
    const r = await ask('What was the CAC?');
    has(r, 134, 142, 2050, 1925, 125);
    assert.match(r.answer, /two valid definitions/);
  });
  test('ranking names every tied channel', async () => {
    const r = await ask('Which channel is worst at turning sign-ups into bodies at the venue?');
    assert.match(r.answer, /Paid Social and Creator Partners, tied at 50\.0%/);
  });
  test('pooled groups use the ratio of sums, through calculate', async () => {
    const r = await ask('Compare cost per attendee for Paid Social and Creator Partners together against the other five channels together.');
    has(r, 295, 87);
    assert.ok(r.evidence.tools.some((t) => t.tool === 'calculate'));
    assert.ok(r.evidence.facts.some((f) => f.kind === 'derived' && /\(Rs 93,000 \+ Rs 59,000\) \/ \(340 \+ 175\)/.test(f.formula ?? '')));
  });
  test('date ranges and shares', async () => {
    const r = await ask('Of the money spent from 15 March onwards, how much went to Paid Social and Creator Partners, and what share is that?');
    has(r, 84425, 42100, 49.9);
  });
  test('a hypothetical is labelled as one', async () => {
    const r = await ask('If Paid Social registrants had shown up at the College Partnerships rate, how many more attendees would we have had?');
    has(r, 242);
    assert.match(r.answer, /Hypothetical/);
    assert.match(r.answer, /not a forecast/);
    assert.ok(r.assumptions.length > 0);
  });
  test('when no measure is named, the assumption is stated', async () => {
    const r = await ask('Which channel is the cheapest?');
    assert.match(r.answer, /You did not name a measure, so I used cost per attendee/);
  });
  test('the generic query covers splits the fixed views do not', async () => {
    has(await ask('How many people came on both days?'), 725);
    has(await ask('How many brochure downloads did we get?'), 1818);
    const m = await ask('registrations in February vs March');
    assert.match(m.answer, /February 2025/);
    assert.ok(m.evidence.tools.every((t) => t.tool === 'query_measure'));
    const bad = await ask('Show walk-ins by channel');
    assert.match(bad.answer, /cannot be split by campaign|Walk-in attendees/);
  });
  test('data-quality questions give the correct count beside the naive ones', async () => {
    const r = await ask('Why is the attendee count not 3,390?');
    has(r, 2050, 3390, 20, 60, 50, 30);
    assert.match(r.answer, /distinct people, not scans/);
  });
});

describe('diagnosis and recommendations', () => {
  test('a diagnosis lists evidence for and against, and its limits', async () => {
    const r = await ask('Why did Paid Social underperform?');
    assert.match(r.answer, /evidence that it is performing well/);
    assert.match(r.answer, /evidence that it is performing badly/);
    assert.match(r.answer, /Limits:/);
    assert.match(r.answer, /cannot prove/);
    has(r, 50, 274);
  });
  test('a recommendation is labelled and kept apart from its evidence', async () => {
    const r = await ask('The budget just went up Rs 60,000; where should it go?', orig('2025-03-15'));
    assert.match(r.answer, /^Recommendation: /);
    assert.match(r.answer, /\nEvidence, /);
    assert.match(r.answer, /Evidence against Creator Partners: stopped by the stop rule on 2 March 2025/);
    assert.match(r.answer, /Estimate \(assumption\)/);
    assert.match(r.answer, /\nLimits: /);
    assert.ok(r.assumptions.length >= 2);
    assert.ok(r.evidence.facts.some((f) => f.kind === 'assumption'));
    assert.ok(r.evidence.facts.some((f) => f.kind === 'user' && f.value === 60000));
    assert.equal(/show-up rate of|attended/.test(r.answer.split('\nLimits')[0]), false, 'no attendance outcome is used before the event');
  });
});

describe('point in time: nothing later leaks into an earlier date', () => {
  test('goals and budget follow the targets version in force', async () => {
    const a = await ask('What are the visitor goal and the approved budget right now?', orig('2025-03-14'));
    has(a, 1800, 240000); lacks(a, 2200, 300000);
    const b = await ask('What are the visitor goal and budget right now, and how many attendees are we projecting?', orig('2025-03-15'));
    has(b, 2200, 300000, 1562, 1074);
    assert.match(b.answer, /Projected/);
  });
  test('before the event nobody has attended, and channels cannot be ranked on show-up', async () => {
    const a = await ask('How many registrations do we have so far, how do they split by status, and how many people have attended?', orig('2025-02-15'));
    has(a, 587, 426, 30, 16, 115, 0); lacks(a, 2050, 2800, 1925);
    const r = await ask('Which channel is worst at turning sign-ups into attendees?', orig('2025-03-01'));
    assert.match(r.answer, /Nobody can have attended yet/);
    assert.match(r.answer, /cost per expected attendee/);
  });
  test('one reading over the line is not a stop', async () => {
    const r = await ask('Has Paid Social been stopped yet?', orig('2025-03-29'));
    assert.match(r.answer, /Paid Social is not stopped/);
    has(r, 265); lacks(r, 319, 6600);
    assert.equal(normalise(r.answer, '2025-03-29').dates.includes('2025-03-30'), false);
  });
  test('a date in the question overrides the date viewed, and says so', async () => {
    const r = await ask('How many registrations did we have as of 15 March?');
    assert.match(r.answer, /^As of 15 March 2025 \(the date in your question\):/);
    has(r, 1562); lacks(r, 2800);
    assert.equal(r.evidence.asOf, '2025-03-15');
    const b = await ask('What were the goals before the budget was raised?');
    assert.equal(b.evidence.asOf, '2025-03-14');
    has(b, 1800, 240000); lacks(b, 2200);
  });
  test('a date after the data ends is refused', async () => {
    const r = await ask('How many registrations as of 1 June 2025?');
    assert.equal(r.outcome, 'cannot_answer');
    assert.match(r.answer, /data ends on 20 April 2025/);
  });
});

describe('follow-ups resolve from the context the client sends back', () => {
  test('"And for Creator Partners?" repeats the last measures for the new channel', async () => {
    const [, f] = await chat(orig(), 'For Paid Social: how many registrations, how many attended, and what did it cost?', 'And for Creator Partners?');
    has(f, 350, 175, 59000); lacks(f, 93000, 680);
  });
  test('"How does that compare with ...?" keeps the measure and the first channel', async () => {
    const [, f] = await chat(orig(), 'What are we paying per head for the influencer channel?', 'How does that compare with College Partnerships?');
    has(f, 337, 81, 4.19);
  });
  test('"why?" and "and why not ...?" after a recommendation', async () => {
    const [, w] = await chat(orig('2025-03-15'), 'The budget just went up Rs 60,000; where should it go?', 'and why not Creator Partners?');
    assert.match(w.answer, /Creator Partners, evidence that it is performing badly/);
    assert.match(w.answer, /Stopped by the stop rule on 2 March 2025/);
    lacks(w, 275, 330, 218);
  });
  test('"what about the week before?" shifts the window', async () => {
    const [a, b] = await chat(orig('2025-03-15'), 'What was spend last week?', 'what about the week before?');
    assert.match(a.answer, /3 March 2025 to 9 March 2025/);
    assert.match(b.answer, /24 February 2025 to 2 March 2025/);
    assert.notEqual(nums(a)[nums(a).length - 1], nums(b)[nums(b).length - 1]);
  });
  test('"make that a task" carries the evidence of the previous answer', async () => {
    const before = await counts();
    const [, , t] = await chat(orig(), 'Where did we lose the registrants who never attended?', 'Which channel were the ones turned away at the gate from?', 'Make that a task for Meera Iyer: write the gate-desk plan for next edition, due 30 April 2025.');
    assert.equal(t.outcome, 'proposal');
    assert.deepEqual([t.proposal?.type, (t.proposal?.payload as any).title, (t.proposal?.payload as any).owner, (t.proposal?.payload as any).dueDate, (t.proposal?.payload as any).campaignId], ['task', 'Write the gate-desk plan for next edition', 'Meera Iyer', '2025-04-30', 'C01']);
    assert.ok(t.proposal!.evidenceSnapshot.facts.some((f) => f.value === 60));
    assert.deepEqual(await counts(), before);
  });
  test('without context a bare follow-up is not guessed', async () => {
    const r = await ask('And for Creator Partners?');
    assert.equal(r.outcome, 'not_understood');
  });
  test('a tampered context is cleaned, not trusted', async () => {
    const r = await ask('And for Creator Partners?', orig(), { last: { question: 'x', plans: [{ intent: 'kpi', args: { items: [{ measure: 'drop table', campaignIds: ['C03'], dimension: null }] } }, { intent: '__proto__', args: {} }], campaignIds: ['<script>'], measures: [], asOf: 'never', facts: [] } } as never);
    assert.ok(['not_understood', 'answered'].includes(r.outcome));
    assert.equal(nums(r).length, 0);
  });
});

describe('questions the data cannot answer', () => {
  for (const [q, word, field] of [
    ['Which colleges do our registrants come from?', /college/, /college or institution/],
    ["What's the gender and age split of attendees?", /gender/, /gender and age/],
    ['How much sponsorship cash has been received so far?', /sponsor/, /sponsorship/],
    ['Which city do attendees travel from, and how far do they come?', /city/, /city, location or travel distance/],
    ['What was the ROI of Paid Social?', /revenue/, /revenue/],
    ['How many unique people did our ads reach?', /unique/, /unique people reached/],
    ['What will attendance be next year?', /forecast|predict/, /after the last recorded day/],
    ['Did nurture emails improve show-up?', /hold-out|held out/, /hold-out group/],
  ] as [string, RegExp, RegExp][]) {
    test(`refuses and names what is missing: ${q}`, async () => {
      const r = await ask(q);
      assert.equal(r.outcome, 'cannot_answer');
      assert.match(r.missingField ?? '', field);
      assert.match(r.answer, /I can't answer that from this data/);
      assert.match(r.answer, word);
      assert.match(r.answer, /What it can say/);
      assert.match(r.answer, /Closest question I can answer/);
      assert.equal(nums(r).length, 0, r.answer);
      assert.equal(r.evidence.facts.length, 0);
    });
  }
  test('reminders after registration: refusal with the one supporting count', async () => {
    const r = await ask('Do reminder messages after registration improve show-up?');
    assert.equal(r.outcome, 'cannot_answer');
    assert.match(r.answer, /before registration/);
    assert.deepEqual(nums(r), [1400]);
  });
  test('the closest question offered can itself be answered', async () => {
    const r = await ask('Which colleges do our registrants come from?');
    const next = await ask(r.suggestions[0]);
    assert.equal(next.outcome, 'answered');
    has(next, 450, 385);
  });
});

describe('proposals: nothing is written until the user confirms', () => {
  test('task proposal, then yes: one task, one audit row, source usher, evidence stored', async () => {
    const before = await counts();
    const [p, y] = await chat(orig('2025-03-15'), 'Create a task for Nisha Rao to pause Creator Partners spend, due 17 March 2025.', 'Yes, create it.');
    assert.equal(p.outcome, 'proposal');
    assert.match(p.answer, /nothing is saved yet/);
    assert.match(p.answer, /Shall I create it\?/);
    assert.deepEqual(p.proposal?.payload, { title: 'Pause Creator Partners spend', owner: 'Nisha Rao', dueDate: '2025-03-17', campaignId: 'C03', campaignName: 'Creator Partners' });
    assert.equal(y.outcome, 'confirmed');
    assert.equal(y.context.pendingProposal, null);
    const after = await counts();
    assert.deepEqual([after.t - before.t, after.a - before.a], [1, 1]);
    const id = Number(y.written!.entityId);
    const row = (await getPool().query('select title, owner, due_date, campaign_id, source, evidence from app.tasks where id = $1', [id])).rows[0];
    assert.deepEqual([row.title, row.owner, row.due_date, row.campaign_id, row.source], ['Pause Creator Partners spend', 'Nisha Rao', '2025-03-17', 'C03', 'usher']);
    assert.equal(row.evidence.asOf, '2025-03-15');
    assert.ok(row.evidence.facts.some((f: any) => f.id === 'stop.C03.firedOn' && f.value === '2025-03-02'));
    const audit = (await M.getAuditLog(orig(), 1)).entries[0];
    assert.deepEqual([audit.actor, audit.action, audit.entity, audit.entityId], ['usher', 'create', 'task', String(id)]);
    assert.equal(y.written!.dataVersion, audit.dataVersion);
    const listed = await ask('List the open tasks');
    assert.match(listed.answer, /Pause Creator Partners spend/);
    await getPool().query('delete from app.tasks where id = $1', [id]);
  });
  test('task proposal, then no: nothing written', async () => {
    const before = await counts();
    const [p, n, again] = await chat(orig('2025-03-30'), 'Add a task for Arjun Verma to stop Paid Social and hand back what is left of its budget, due 1 April 2025.', 'No, cancel that.', 'yes');
    assert.equal(p.outcome, 'proposal');
    assert.equal(n.outcome, 'declined');
    assert.match(n.answer, /Nothing was saved/);
    assert.equal(again.outcome, 'not_understood', 'a later yes has nothing to confirm');
    assert.deepEqual(await counts(), before);
  });
  test('asking something else instead of confirming also writes nothing and drops the proposal', async () => {
    const before = await counts();
    const [, other, yes] = await chat(orig(), 'Set up a task for Dev Malhotra, due 2 May 2025, to clear everyone still waitlisted or only interested.', 'What was the total marketing spend?', 'yes');
    assert.equal(other.outcome, 'answered');
    assert.equal(other.context.pendingProposal, null);
    assert.equal(yes.outcome, 'not_understood');
    assert.deepEqual(await counts(), before);
  });
  test('owner and due date are defaulted and the defaults are stated', async () => {
    const r = await ask('Create a task to review Creator Partners spend', orig('2025-03-15'));
    assert.deepEqual([(r.proposal?.payload as any).owner, (r.proposal?.payload as any).dueDate], ['Nisha Rao', '2025-03-22']);
    assert.match(r.answer, /Assumed: owner defaulted to Creator Partners's owner; due date defaulted to seven days after the date being viewed/);
  });
  test('data changes are proposed on the Working copy only, and confirm validates again', async () => {
    const locked = await ask('Change the stop line to 320');
    assert.equal(locked.proposal, undefined);
    assert.match(locked.answer, /Original data is locked/);
    await E.resetLive({ actor: 'test' });
    const before = await counts();
    const [p] = await chat(live(), 'Change the stop line to 320');
    assert.equal(p.outcome, 'proposal');
    assert.deepEqual(p.proposal?.payload, { kind: 'set_assumption', key: 'stop_line', value: 320 });
    assert.deepEqual(await counts(), before);
    await rejects(confirmProposal(p.proposal, 'original'), /Original data is locked/);
    await rejects(confirmProposal({ type: 'change', payload: { kind: 'set_assumption', key: 'season_start', value: 3 }, evidenceSnapshot: null }, 'live'), /can change these settings only/);
    await rejects(confirmProposal({ type: 'task', payload: { title: '' } }, 'live'), /needs a title/);
    await rejects(confirmProposal({ type: 'task', payload: { title: 'x', dueDate: 'tomorrow' } }, 'live'), /YYYY-MM-DD/);
    await rejects(confirmProposal({ type: 'task', payload: { title: 'x', campaignId: 'C99' } }, 'live'), /campaign/i);
    await rejects(confirmProposal({ type: 'wipe' }, 'live'), /Unknown kind of proposal/);
    await rejects(confirmProposal(null, 'live'), /no proposal/);
    assert.deepEqual(await counts(), before);
    const w = await confirmProposal(p.proposal, 'live');
    assert.equal(w.entity, 'assumption');
    const audit = (await M.getAuditLog(live(), 1)).entries[0];
    assert.deepEqual([audit.actor, audit.entity], ['usher', 'assumption']);
    const re = await ask('When does Creator Partners get stopped?', live());
    assert.ok(normalise(re.answer, FINAL).dates.includes('2025-03-09'));
    has(re, 320, 25450);
    const o = await ask('When does Creator Partners get stopped?', orig());
    has(o, 250, 34600);
    await E.resetLive({ actor: 'test' });
  });
});

describe('changed data: the same question gives the new answer and a higher data version', () => {
  test('edit a spend row in the Working copy and ask again', async () => {
    await E.resetLive({ actor: 'test' });
    const q = 'What is total spend now, and what did each verified attendee cost overall and on Paid Social?';
    const a = await ask(q, live());
    has(a, 274000, 134, 274);
    await E.updateDailyRow({ activityId: 'AD-C02-0329', changes: { marketingSpendInr: 19600 }, actor: 'test' });
    const b = await ask(q, live());
    has(b, 284000, 139, 303); lacks(b, 274000);
    assert.ok(b.evidence.dataVersion > a.evidence.dataVersion);
    const o = await ask(q, orig());
    has(o, 274000, 134, 274);
    await E.resetLive({ actor: 'test' });
    const c = await ask(q, live());
    has(c, 274000);
    assert.ok(c.evidence.dataVersion > b.evidence.dataVersion);
  });
});
