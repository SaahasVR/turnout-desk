// Placeholder home page (the dashboard replaces it). It already reads live numbers through lib/metrics.ts,
// so a deploy that renders this page proves the database, the seed and the metric layer are in place.
import { DEFAULT_SCOPE, formatDay, getDataVersion, getFunnel } from '@/lib/metrics';

export const dynamic = 'force-dynamic';

export default async function Home() {
  let body;
  try {
    const [{ funnel, meta }, version] = await Promise.all([getFunnel(DEFAULT_SCOPE), getDataVersion(DEFAULT_SCOPE)]);
    const n = (v: number) => v.toLocaleString('en-IN');
    body = (
      <>
        <p>
          Viewing the Original data as of {formatDay(meta.asOf)}. Data version {version.dataVersion}.
        </p>
        <dl>
          <dt>People identified</dt>
          <dd>{n(funnel.identifiedPeople)}</dd>
          <dt>Registrations</dt>
          <dd>{n(funnel.registrations)}</dd>
          <dt>Confirmed</dt>
          <dd>{n(funnel.confirmed)}</dd>
          <dt>Verified attendees</dt>
          <dd>{n(funnel.verifiedAttendees)}</dd>
          <dt>Spend</dt>
          <dd>Rs {n(funnel.spend)}</dd>
        </dl>
      </>
    );
  } catch (err) {
    body = <p>The database is not reachable or not set up yet ({err instanceof Error ? err.message : 'unknown error'}). See STATUS.md.</p>;
  }
  return (
    <main className="placeholder">
      <h1>Turnout Desk</h1>
      <p>The data and metric layer is in place. The dashboard and Usher are built on top of it.</p>
      {body}
    </main>
  );
}
