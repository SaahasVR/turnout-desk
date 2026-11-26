// POST /api/usher/confirm : { proposal, decision: 'confirm' | 'decline', workspace }
// Confirm writes the proposal through lib/edits.ts after validating it again; decline writes nothing.
import { confirmProposal } from '@/lib/usher/confirm';
import { getDataVersion } from '@/lib/metrics';

export const dynamic = 'force-dynamic';

const noStore = { 'cache-control': 'no-store' };

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'Send JSON: { proposal, decision, workspace }.' }, { status: 400, headers: noStore });
  }
  const decision = body?.decision === 'decline' ? 'decline' : body?.decision === 'confirm' ? 'confirm' : null;
  if (!decision) return Response.json({ error: 'decision must be "confirm" or "decline".' }, { status: 400, headers: noStore });
  try {
    if (decision === 'decline') {
      const v = await getDataVersion();
      return Response.json({ written: false, message: 'Nothing was saved. The proposal is discarded.', dataVersion: v.dataVersion }, { headers: noStore });
    }
    const w = await confirmProposal(body.proposal, body.workspace === 'live' ? 'live' : 'original');
    return Response.json({ written: true, message: `${w.summary}. Recorded in the change log with Usher as the source.`, entity: w.entity, entityId: w.entityId, auditId: w.auditId, dataVersion: w.dataVersion }, { headers: noStore });
  } catch (err) {
    const e = err as Error;
    if (e?.name === 'ValidationError' || e?.name === 'EditLimitError') return Response.json({ written: false, error: e.message }, { status: 400, headers: noStore });
    return Response.json({ written: false, error: 'The change could not be saved just now. Nothing was written.' }, { status: 503, headers: noStore });
  }
}
