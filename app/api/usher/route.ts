// POST /api/usher : one question in, one answer out. Stateless: the client sends back the context of the last turn.
// GET /api/usher  : whether AI wording is available, and today's model-call count against the daily limit.
import { askUsher, aiConfigured } from '@/lib/usher/index';
import { dailyLimit, modelCallsToday } from '@/lib/usher/llm';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const noStore = { 'cache-control': 'no-store' };

export async function GET() {
  const configured = aiConfigured();
  let used = 0;
  try { used = configured ? await modelCallsToday() : 0; } catch { used = 0; }
  const limit = dailyLimit();
  return Response.json({ aiConfigured: configured, aiAvailable: configured && used < limit, callsToday: used, dailyLimit: limit }, { headers: noStore });
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'Send JSON: { question, workspace, asOf, context, ai }.' }, { status: 400, headers: noStore });
  }
  if (typeof body?.question !== 'string' || !body.question.trim()) return Response.json({ error: 'A question is needed.' }, { status: 400, headers: noStore });
  if (body.question.length > 2000) return Response.json({ error: 'The question is too long.' }, { status: 400, headers: noStore });
  try {
    const res = await askUsher({
      question: body.question,
      workspace: body.workspace === 'live' ? 'live' : body.workspace === 'original' || body.workspace == null ? 'original' : (body.workspace as 'original'),
      asOf: typeof body.asOf === 'string' ? body.asOf : undefined,
      context: (body.context ?? null) as never,
      ai: body.ai !== false,
    });
    return Response.json(res, { headers: noStore });
  } catch (err) {
    const e = err as Error;
    if (e?.name === 'ValidationError') return Response.json({ error: e.message }, { status: 400, headers: noStore });
    return Response.json({ error: 'Usher could not reach the data just now. Nothing was guessed. Try again in a moment.', detail: process.env.NODE_ENV === 'production' ? undefined : e?.message }, { status: 503, headers: noStore });
  }
}
