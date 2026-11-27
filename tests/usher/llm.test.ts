// The model client with a mocked fetch: success, the tool-call loop, timeout, 429, 404, malformed output, the daily
// limit, and the rule that every failure falls back to instant answers. The real API is never called.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { useTestDatabase } from '../helpers.ts';
import { closePool, getPool } from '../../lib/db.ts';
import { askUsher } from '../../lib/usher/index.ts';
import { DEFAULT_FALLBACK_MODEL, DEFAULT_MODEL, generateOnce, llmConfigFromEnv, reserveModelCall, resetStickyModel, dailyLimit } from '../../lib/usher/llm.ts';
import type { FetchLike, LlmConfig } from '../../lib/usher/llm.ts';
import { toolDeclarations } from '../../lib/usher/tools.ts';

interface Call { url: string; body: any; headers: Record<string, string> }
type Reply = { status?: number; json?: unknown; hang?: boolean; throws?: boolean; badJson?: boolean };

function mock(replies: Reply[]): { cfg: LlmConfig; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (r.throws) throw new Error('socket hang up');
    if (r.hang) return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    const status = r.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => { if (r.badJson) throw new SyntaxError('bad json'); return r.json; } };
  };
  return { cfg: { apiKey: 'test-key', model: DEFAULT_MODEL, fallbackModel: DEFAULT_FALLBACK_MODEL, timeoutMs: 60, fetchImpl }, calls };
}
const text = (t: string) => ({ json: { candidates: [{ content: { role: 'model', parts: [{ text: t }] }, finishReason: 'STOP' }] } });
const toolCall = (name: string, args: Record<string, unknown>, id = 'call-1') => ({ json: { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name, args, id }, thoughtSignature: 'sig-abc' }] } }] } });
const always = async () => true;
const scope = { workspace: 'original' as const, asOf: '2025-04-20' };
const UNKNOWN = 'Give me your wisest thought on our numbers, please'; // not recognised by the instant reader
const KNOWN = 'What was the total marketing spend?';

before(async () => { await useTestDatabase(); });
after(async () => { await closePool(); });
beforeEach(() => resetStickyModel());

describe('configuration', () => {
  test('no key means no AI wording; model names come from the environment with defaults', () => {
    assert.equal(llmConfigFromEnv({}), null);
    assert.equal(llmConfigFromEnv({ GEMINI_API_KEY: '  ' }), null);
    const c = llmConfigFromEnv({ GEMINI_API_KEY: 'k' })!;
    assert.deepEqual([c.model, c.fallbackModel, c.timeoutMs], [DEFAULT_MODEL, DEFAULT_FALLBACK_MODEL, 20000]);
    assert.equal(llmConfigFromEnv({ GEMINI_API_KEY: 'k', GEMINI_MODEL: 'some-flash' })!.model, 'some-flash');
    assert.equal(dailyLimit({}), 300);
    assert.equal(dailyLimit({ USHER_DAILY_LLM_LIMIT: '5' }), 5);
    assert.equal(dailyLimit({ USHER_DAILY_LLM_LIMIT: 'abc' }), 300);
  });
  test('function declarations are plain JSON schema objects for every tool', () => {
    const d = toolDeclarations();
    assert.equal(d.length, 19);
    for (const f of d) {
      assert.match(f.name, /^[a-z_]+$/);
      assert.equal(f.parameters.type, 'object');
      assert.ok(f.description.length > 20);
      for (const p of Object.values(f.parameters.properties)) assert.equal('format' in p, false, 'no format keyword is sent');
    }
  });
});

describe('one request', () => {
  test('sends the key in a header, never in the address, and the documented body shape', async () => {
    const { cfg, calls } = mock([text('hello')]);
    const r = await generateOnce(cfg, cfg.model, { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] });
    assert.equal(r.ok, true);
    assert.equal(calls[0].url, `https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_MODEL}:generateContent`);
    assert.equal(calls[0].headers['x-goog-api-key'], 'test-key');
    assert.equal(calls[0].url.includes('test-key'), false);
  });
  test('failures are classified', async () => {
    const reason = async (r: Reply) => { const { cfg } = mock([r]); const x = await generateOnce(cfg, cfg.model, {}); return x.ok ? 'ok' : x.reason; };
    assert.equal(await reason({ status: 429 }), 'rate_limited');
    assert.equal(await reason({ status: 404 }), 'model_not_found');
    assert.equal(await reason({ status: 500 }), 'http_error');
    assert.equal(await reason({ hang: true }), 'timeout');
    assert.equal(await reason({ throws: true }), 'network');
    assert.equal(await reason({ badJson: true }), 'malformed');
    assert.equal(await reason({ json: {} }), 'malformed');
    assert.equal(await reason({ json: { candidates: [{ content: { parts: [] } }] } }), 'malformed');
    assert.equal(await reason({ json: { candidates: [{ content: { parts: [{ functionCall: { args: {} } }] } }] } }), 'malformed');
    assert.equal(await reason({ json: { promptFeedback: { blockReason: 'SAFETY' } } }), 'blocked');
  });
});

describe('recognised question: the AI only rewords', () => {
  test('wording that keeps the figures is accepted and the mode says AI', async () => {
    const { cfg, calls } = mock([text('We spent Rs 2,74,000 in total, after vendor credits.')]);
    const r = await askUsher({ question: KNOWN, ...scope }, { llm: cfg, reserve: always });
    assert.equal(r.mode, 'ai');
    assert.match(r.answer, /after vendor credits/);
    assert.match(r.modeNote, /AI wording on/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.tools, undefined, 'rewording needs no tools');
    assert.equal(calls[0].body.generationConfig.temperature, undefined, 'no sampling parameters are sent');
    const sent = JSON.stringify(calls[0].body);
    assert.match(sent, /Rs 2,74,000/);
    assert.equal(/person_id|registered_at/.test(sent), false, 'no raw rows or row fields are sent');
  });
  test('wording with a number that is not a fact is discarded', async () => {
    const { cfg } = mock([text('We spent Rs 2,80,500 in total.')]);
    const r = await askUsher({ question: KNOWN, ...scope }, { llm: cfg, reserve: always });
    assert.equal(r.mode, 'instant');
    assert.match(r.answer, /Rs 2,74,000/);
    assert.equal(/2,80,500/.test(r.answer), false);
    assert.match(r.modeNote, /not in the data/);
  });
  for (const [name, reply, words] of [
    ['timeout', { hang: true }, /did not respond in time/],
    ['server error', { status: 500 }, /returned an error/],
    ['malformed reply', { json: { nonsense: true } }, /could not be read/],
    ['empty text', text('   '), /did not produce/],
  ] as [string, Reply, RegExp][]) {
    test(`${name}: instant answer, with the reason shown`, async () => {
      const { cfg } = mock([reply]);
      const r = await askUsher({ question: KNOWN, ...scope }, { llm: cfg, reserve: always });
      assert.equal(r.mode, 'instant');
      assert.match(r.answer, /Rs 2,74,000/);
      assert.match(r.modeNote, words);
    });
  }
  test('429 on the first model moves to the second model, which is then preferred', async () => {
    const { cfg, calls } = mock([{ status: 429 }, text('Total net spend: Rs 2,74,000.'), text('Total net spend: Rs 2,74,000.')]);
    const r = await askUsher({ question: KNOWN, ...scope }, { llm: cfg, reserve: always });
    assert.equal(r.mode, 'ai');
    assert.match(calls[0].url, new RegExp(DEFAULT_MODEL));
    assert.match(calls[1].url, new RegExp(DEFAULT_FALLBACK_MODEL));
    await askUsher({ question: KNOWN, ...scope }, { llm: cfg, reserve: always });
    assert.match(calls[2].url, new RegExp(DEFAULT_FALLBACK_MODEL), 'the working model is tried first next time');
  });
  test('404 on both models: instant answer, two requests at most', async () => {
    const { cfg, calls } = mock([{ status: 404 }]);
    const r = await askUsher({ question: KNOWN, ...scope }, { llm: cfg, reserve: always });
    assert.equal(r.mode, 'instant');
    assert.equal(calls.length, 2);
    assert.match(r.modeNote, /model was not found/);
  });
  test('daily limit reached: no request is made', async () => {
    const { cfg, calls } = mock([text('x')]);
    const r = await askUsher({ question: KNOWN, ...scope }, { llm: cfg, reserve: async () => false });
    assert.equal(r.mode, 'instant');
    assert.equal(calls.length, 0);
    assert.match(r.modeNote, /daily AI limit/);
  });
  test('AI wording switched off by the visitor: no request, even with a key', async () => {
    const { cfg, calls } = mock([text('x')]);
    const r = await askUsher({ question: KNOWN, ...scope, ai: false }, { llm: cfg, reserve: always });
    assert.equal(r.mode, 'instant');
    assert.equal(calls.length, 0);
    assert.match(r.modeNote, /switched off/);
  });
  test('refusals and proposals are never reworded', async () => {
    const { cfg, calls } = mock([text('The top college is IIT with 400 registrants.')]);
    const r = await askUsher({ question: 'Which colleges do our registrants come from?', ...scope }, { llm: cfg, reserve: always });
    assert.equal(r.outcome, 'cannot_answer');
    assert.equal(calls.length, 0);
    assert.equal(/\d/.test(r.answer), false);
    const p = await askUsher({ question: 'Create a task for Nisha Rao to pause Creator Partners spend, due 17 March 2025.', workspace: 'original', asOf: '2025-03-15' }, { llm: cfg, reserve: always });
    assert.equal(p.outcome, 'proposal');
    assert.equal(calls.length, 0);
  });
});

describe('unrecognised question: the model picks tools, code runs them', () => {
  test('tool-call loop: call, run the tool, send facts back, accept checked prose', async () => {
    const { cfg, calls } = mock([toolCall('get_funnel', {}), text('In short: 2,050 people attended on a net spend of Rs 2,74,000.')]);
    const r = await askUsher({ question: UNKNOWN, ...scope }, { llm: cfg, reserve: always });
    assert.equal(r.mode, 'ai');
    assert.equal(r.outcome, 'answered');
    assert.match(r.answer, /2,050 people attended/);
    assert.equal(calls.length, 2);
    assert.ok(calls[0].body.tools[0].functionDeclarations.length === 19);
    assert.match(calls[0].body.systemInstruction.parts[0].text, /Every number you write must be the value of a fact/);
    const second = calls[1].body.contents;
    assert.equal(second.length, 3);
    assert.deepEqual(second[1], { role: 'model', parts: [{ functionCall: { name: 'get_funnel', args: {}, id: 'call-1' }, thoughtSignature: 'sig-abc' }] }, 'the model turn goes back unchanged, signature included');
    const fr = second[2].parts[0].functionResponse;
    assert.equal(second[2].role, 'user');
    assert.deepEqual([fr.name, fr.id], ['get_funnel', 'call-1']);
    assert.ok(fr.response.facts.some((f: any) => f.id === 'funnel.verifiedAttendees' && f.shown === '2,050'));
    assert.deepEqual(Object.keys(fr.response).sort(), ['facts', 'filters'], 'tool data objects are not sent, only facts and filters');
    assert.deepEqual(Object.keys(fr.response.facts[0]).sort(), ['id', 'kind', 'label', 'shown']);
    assert.ok(r.evidence.tools.some((t) => t.tool === 'get_funnel'));
    assert.ok(r.evidence.facts.length > 0);
  });
  test('prose with an invented number after tools: replaced by the figures themselves', async () => {
    const { cfg } = mock([toolCall('get_funnel', {}), text('About 2,300 people attended, up 15%.')]);
    const r = await askUsher({ question: UNKNOWN, ...scope }, { llm: cfg, reserve: always });
    assert.equal(r.mode, 'instant');
    assert.equal(/2,300|15%/.test(r.answer), false);
    assert.match(r.answer, /2,050/);
    assert.match(r.modeNote, /not in the data/);
  });
  test('a second round of tool calls is not followed: two model calls at most', async () => {
    const { cfg, calls } = mock([toolCall('get_funnel', {}), toolCall('get_stop_rule', {})]);
    const r = await askUsher({ question: UNKNOWN, ...scope }, { llm: cfg, reserve: always });
    assert.equal(calls.length, 2);
    assert.equal(r.mode, 'instant');
    assert.match(r.answer, /2,050/);
  });
  test('bad tool arguments from the model become an error result, not a crash', async () => {
    const { cfg, calls } = mock([toolCall('query_measure', { measure: 'colleges' }), text('The data cannot answer that: there is no such measure.')]);
    const r = await askUsher({ question: UNKNOWN, ...scope }, { llm: cfg, reserve: always });
    assert.match(calls[1].body.contents[2].parts[0].functionResponse.response.error, /must be one of/);
    assert.equal(r.mode, 'ai');
    assert.equal(/\d/.test(r.answer), false);
  });
  test('an unknown tool name is handled the same way', async () => {
    const { cfg, calls } = mock([toolCall('run_sql', { sql: 'select 1' }), text('I cannot answer that from this data.')]);
    await askUsher({ question: UNKNOWN, ...scope }, { llm: cfg, reserve: always });
    assert.match(calls[1].body.contents[2].parts[0].functionResponse.response.error, /Unknown tool/);
  });
  test('timeout on the first call: the instant "not understood" answer, nothing invented', async () => {
    const { cfg } = mock([{ hang: true }]);
    const r = await askUsher({ question: UNKNOWN, ...scope }, { llm: cfg, reserve: always });
    assert.equal(r.mode, 'instant');
    assert.equal(r.outcome, 'not_understood');
    assert.match(r.modeNote, /did not respond in time/);
  });
  test('a text-only reply with a number the user never typed is discarded', async () => {
    const { cfg } = mock([text('Roughly 3,390 people came.')]);
    const r = await askUsher({ question: UNKNOWN, ...scope }, { llm: cfg, reserve: always });
    assert.equal(r.mode, 'instant');
    assert.equal(/3,390/.test(r.answer), false);
  });
  test('a task proposed by the model is a proposal only: nothing is written', async () => {
    const count = async () => Number((await getPool().query('select count(*) n from app.tasks')).rows[0].n);
    const n0 = await count();
    const { cfg } = mock([toolCall('propose_task', { title: 'Check the gate desk', owner: 'Meera Iyer', due_date: '2025-04-30' }), text('I have drafted a task for Meera Iyer. Nothing is saved yet; confirm it below.')]);
    const r = await askUsher({ question: UNKNOWN, ...scope }, { llm: cfg, reserve: always });
    assert.equal(r.outcome, 'proposal');
    assert.equal(r.proposal?.type, 'task');
    assert.equal(await count(), n0);
  });
});

describe('daily call counter in the database', () => {
  test('counts up and refuses past the limit', async () => {
    await getPool().query(`delete from app.meta where key like 'usher_llm_calls_%'`);
    const a = await reserveModelCall(2);
    const b = await reserveModelCall(2);
    const c = await reserveModelCall(2);
    assert.deepEqual([a.allowed, a.used, b.allowed, b.used, c.allowed, c.used], [true, 1, true, 2, false, 3]);
    assert.equal((await reserveModelCall(0)).allowed, false);
    await getPool().query(`delete from app.meta where key like 'usher_llm_calls_%'`);
  });
});
