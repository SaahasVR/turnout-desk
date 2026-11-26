// GET /api/health : funnel totals, data version and seed row counts, straight from lib/metrics.ts.
import { DEFAULT_SCOPE, getDataVersion, getExclusions, getFunnel } from '@/lib/metrics';

export const dynamic = 'force-dynamic';

export async function GET() {
  const started = Date.now();
  try {
    const [funnel, version, original, live] = await Promise.all([
      getFunnel(DEFAULT_SCOPE),
      getDataVersion(DEFAULT_SCOPE),
      getExclusions(DEFAULT_SCOPE),
      getExclusions({ workspace: 'live', asOf: DEFAULT_SCOPE.asOf }),
    ]);
    const f = funnel.funnel;
    return Response.json(
      {
        ok: true,
        scope: DEFAULT_SCOPE,
        dataVersion: version.dataVersion,
        seedVersion: version.seedVersion,
        lastResetAt: version.lastResetAt,
        editsSinceReset: version.editsSinceReset,
        funnel: {
          identifiedPeople: f.identifiedPeople,
          registrations: f.registrations,
          confirmed: f.confirmed,
          cancelled: f.cancelled,
          waitlisted: f.waitlisted,
          interested: f.interested,
          verifiedAttendees: f.verifiedAttendees,
          attendeesRegistered: f.attendeesRegistered,
          attendeesWalkin: f.attendeesWalkin,
          spend: f.spend,
          impressions: f.impressions,
          clicks: f.clicks,
          sessions: f.sessions,
          regStarts: f.regStarts,
          reportedReach: f.reportedReach,
        },
        seedRowCounts: { original: original.rawRows, live: live.rawRows },
        llm: { configured: Boolean(process.env.GEMINI_API_KEY) },
        ms: Date.now() - started,
      },
      { headers: { 'cache-control': 'no-store' } },
    );
  } catch (err) {
    return Response.json(
      { ok: false, error: err instanceof Error ? err.message : 'unknown error', hint: 'Set DATABASE_URL and run `npm run db:setup` (see STATUS.md).', ms: Date.now() - started },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  }
}
