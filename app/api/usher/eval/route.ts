// POST /api/usher/eval { category } : runs one category of the evaluation set in instant-answer mode, server-side,
// and stores the result. Changed-data questions edit the Working copy and reset it, so they run only when the
// Working copy has no saved edits; otherwise they are skipped and reported as skipped.
// GET /api/usher/eval : the latest stored in-app results.
import questionsFile from '@/eval/questions.json';
import { getPool } from '@/lib/db';
import { getDataVersion } from '@/lib/metrics';
import { askUsher } from '@/lib/usher/index';
import { CATEGORY_ORDER, runEval } from '@/lib/usher/eval';
import type { EvalQuestion, EvalReport } from '@/lib/usher/eval';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const noStore = { 'cache-control': 'no-store' };
const KEY = 'usher_eval_inapp';
const questions = (questionsFile as unknown as { questions: EvalQuestion[] }).questions;

export interface StoredEval { byCategory: Record<string, EvalReport> }

async function readStored(): Promise<StoredEval> {
  const r = await getPool().query('select value from app.meta where key = $1', [KEY]);
  if (!r.rows.length) return { byCategory: {} };
  try { return JSON.parse(r.rows[0].value) as StoredEval; } catch { return { byCategory: {} }; }
}

export async function GET() {
  try {
    return Response.json(await readStored(), { headers: noStore });
  } catch {
    return Response.json({ byCategory: {} }, { headers: noStore });
  }
}

let running = false;

export async function POST(request: Request) {
  let body: { category?: string };
  try { body = (await request.json()) as { category?: string }; } catch { body = {}; }
  const category = String(body.category ?? '');
  if (!CATEGORY_ORDER.includes(category)) return Response.json({ error: `category must be one of: ${CATEGORY_ORDER.join(', ')}` }, { status: 400, headers: noStore });
  if (running) return Response.json({ error: 'An evaluation run is already in progress. Try again in a moment.' }, { status: 409, headers: noStore });
  running = true;
  try {
    const version = await getDataVersion();
    const pristine = version.editsSinceReset === 0;
    const ids = questions.filter((q) => q.category === category).map((q) => q.id);
    const report = await runEval(questions, {
      ask: (req) => askUsher(req, { llm: null }),
      allowEdits: pristine,
      where: 'this deployment',
      only: ids,
    });
    if (!pristine && category === 'changed-data re-ask') report.note = `The Working copy has ${version.editsSinceReset} saved edit(s), so the changed-data questions were skipped rather than resetting it. Reset the Working copy and run again, or see the offline run.`;
    const stored = await readStored();
    stored.byCategory[category] = report;
    await getPool().query('insert into app.meta (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value', [KEY, JSON.stringify(stored)]);
    return Response.json(report, { headers: noStore });
  } catch (e) {
    return Response.json({ error: 'The evaluation could not run: ' + (e instanceof Error ? e.message : 'unknown error') }, { status: 503, headers: noStore });
  } finally {
    running = false;
  }
}
