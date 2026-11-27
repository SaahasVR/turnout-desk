// One channel: headline numbers, weekly trend, its stop-rule readings and its daily rows (editable in the Working copy).
import Link from 'next/link';
import { listDailyRows } from '@/lib/edits';
import type { DailyRow } from '@/lib/edits';
import { getCampaignMetrics, getStopRule, getWeeklyChannel, listCampaigns, queryMeasure } from '@/lib/metrics';
import { day, dayLong, dayShort, inr, num, pct, text } from '@/lib/format';
import { href, parseView, toScope } from '@/lib/scope';
import type { RawParams } from '@/lib/scope';
import { BarChart } from '@/components/charts';
import Frame, { EditLock, Kind, ProblemBox } from '@/components/Frame';
import RowEditor from '@/components/RowEditor';
import { safely } from '@/components/server';
import { statusShort, statusTone, statusWords } from '@/components/stopwords';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Channel' };

interface DayRow {
  key: string;
  activityId: string | null;
  activityDate: string;
  platform: string | null;
  spend: number;
  impressions: number;
  clicks: number;
  sessions: number;
  regStarts: number;
}

export default async function CampaignDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<RawParams> }) {
  const { id: rawId } = await params;
  const id = decodeURIComponent(rawId).slice(0, 80);
  const view = parseView(await searchParams);
  const scope = toScope(view);
  const live = view.workspace === 'live';
  const path = `/campaigns/${encodeURIComponent(id)}`;

  const loaded = await safely(async () => {
    const all = await listCampaigns(scope);
    const campaign = all.campaigns.find((c) => c.campaignId.toLowerCase() === id.toLowerCase() || c.campaignName.toLowerCase() === id.toLowerCase());
    if (!campaign) return { campaign: null, names: all.campaigns };
    const cid = campaign.campaignId;
    const [metrics, weekly, stop] = await Promise.all([getCampaignMetrics(scope, cid), getWeeklyChannel(scope, cid), getStopRule(scope, cid)]);
    let days: DayRow[];
    if (live) {
      const rows: DailyRow[] = await listDailyRows(cid, null, view.asOf);
      days = rows.map((r) => ({ key: r.activityId, activityId: r.activityId, activityDate: r.activityDate, platform: r.platform, spend: r.marketingSpendInr, impressions: r.impressions, clicks: r.clicks, sessions: r.landingPageSessions, regStarts: r.registrationStarts }));
    } else {
      // the Original is read through the metric layer, one measure at a time, split by day
      const measures = ['spend', 'impressions', 'clicks', 'sessions', 'registration_starts'] as const;
      const results = await Promise.all(measures.map((m) => queryMeasure(scope, { measure: m, dimension: 'day', filters: { campaignId: cid } })));
      const byDay = new Map<string, DayRow>();
      results.forEach((r, i) => {
        for (const row of r.rows) {
          if (!row.key) continue;
          const d = byDay.get(row.key) ?? { key: row.key, activityId: null, activityDate: row.key, platform: null, spend: 0, impressions: 0, clicks: 0, sessions: 0, regStarts: 0 };
          const v = row.value ?? 0;
          if (i === 0) d.spend = v;
          else if (i === 1) d.impressions = v;
          else if (i === 2) d.clicks = v;
          else if (i === 3) d.sessions = v;
          else d.regStarts = v;
          byDay.set(row.key, d);
        }
      });
      days = [...byDay.values()].sort((a, b) => (a.activityDate < b.activityDate ? -1 : 1));
    }
    return { campaign, names: all.campaigns, metrics: metrics.campaigns[0], weekly, stop, days };
  });

  if (!loaded.ok) {
    return (
      <Frame view={view} path={path} title="Channel">
        <ProblemBox problem={loaded.problem} />
      </Frame>
    );
  }
  if (!loaded.data.campaign || !loaded.data.metrics) {
    return (
      <Frame view={view} path="/campaigns" title="Channel not found">
        <section className="card">
          <p>There is no channel called &ldquo;{id}&rdquo;. The channels are:</p>
          <ul className="plain">
            {loaded.data.names.map((c) => (
              <li key={c.campaignId}>
                <Link href={href(`/campaigns/${c.campaignId}`, view)}>{c.campaignName}</Link>
              </li>
            ))}
          </ul>
        </section>
      </Frame>
    );
  }
  const { campaign, metrics: c, weekly, stop, days } = loaded.data;
  const s = stop!.status[0];
  const readings = stop!.readings;
  const weeks = weekly!.rows;

  return (
    <Frame
      view={view}
      path={`/campaigns/${campaign.campaignId}`}
      title={campaign.campaignName}
      intro={
        <>
          {campaign.channel}
          {campaign.targetAudience ? `: ${campaign.targetAudience}` : ''}. Owner: {text(c.owner)}.
          {campaign.plannedStartDay ? ` Planned ${day(campaign.plannedStartDay)} to ${day(campaign.plannedEndDay)}.` : ''}
        </>
      }
    >
      <p className="crumbs">
        <Link href={href('/campaigns', view)}>All channels</Link>
        {loaded.data.names.map((n) => (
          <span key={n.campaignId}>
            {' · '}
            {n.campaignId === campaign.campaignId ? <strong>{n.campaignName}</strong> : <Link href={href(`/campaigns/${n.campaignId}`, view)}>{n.campaignName}</Link>}
          </span>
        ))}
      </p>

      <div className="tiles">
        <div className="tile">
          <div className="t-label">Spend</div>
          <div className="t-value">{inr(c.spend)}</div>
          <div className="t-sub">planned budget {inr(c.plannedBudgetInr)}</div>
        </div>
        <div className="tile">
          <div className="t-label">Registrations</div>
          <div className="t-value">{num(c.regs)}</div>
          <div className="t-sub">{inr(c.costPerRegistration)} each; {num(c.confirmed)} confirmed</div>
        </div>
        <div className="tile">
          <div className="t-label">Attended</div>
          <div className="t-value">{num(c.attended)}</div>
          <div className="t-sub">show-up rate {pct(c.showRate)}; {inr(c.costPerAttendee)} per attendee</div>
        </div>
        <div className="tile">
          <div className="t-label">Cost per expected attendee <Kind kind="target" /></div>
          <div className="t-value">{inr(c.costPerExpectedAttendee)}</div>
          <div className="t-sub">season to date, at the planned show-up rate of {pct(c.planShowRate)}</div>
        </div>
      </div>

      <section className="card" aria-labelledby="rule-h">
        <h2 id="rule-h">
          Stop rule {s ? <span className={`chip ${statusTone(s)}`}>{statusShort(s)}</span> : null}
        </h2>
        {s ? (
          <p>
            {campaign.campaignName}: {statusWords(s)}
            {s.todayValue != null ? ` Over the last 4 weeks to ${dayLong(view.asOf)} the cost per expected attendee is ${inr(s.todayValue)} (information only; the status follows the Sunday readings).` : ''}
          </p>
        ) : null}
        <p className="formula">{stop!.formula}. A reading counts only if the last 4 weeks hold at least {num(stop!.lines.minWindowRegs)} registrations. At or under {inr(stop!.lines.scaleLine)}: scale. Over {inr(stop!.lines.stopLine)} on two Sundays in a row: stop. <Kind kind={stop!.lines.kind} /></p>
        {readings.length ? (
          <table>
            <thead>
              <tr>
                <th scope="col">Sunday</th>
                <th scope="col" className="num">Season week</th>
                <th scope="col" className="num">Spend, last 4 weeks</th>
                <th scope="col" className="num">Registrations, last 4 weeks</th>
                <th scope="col" className="num">Planned show-up rate</th>
                <th scope="col" className="num">Cost per expected attendee</th>
                <th scope="col">Reading</th>
              </tr>
            </thead>
            <tbody>
              {readings.map((r) => (
                <tr key={r.sunday}>
                  <th scope="row">{day(r.sunday)}</th>
                  <td className="num">{num(r.seasonWeek)}</td>
                  <td className="num">{inr(r.spend)}</td>
                  <td className="num">{num(r.regs)}</td>
                  <td className="num">{pct(r.planShowRate)}</td>
                  <td className={`num band-${r.isValid ? (r.band ?? 'none') : 'none'}`}>{r.isValid ? inr(r.reading) : 'too few to read'}</td>
                  <td>
                    {!r.isValid ? <span className="muted">does not count</span> : r.band === 'stop' ? 'over the stop line' : r.band === 'scale' ? 'at or under the scale line' : 'between the lines'}
                    {r.secondOverInARow ? ', second Sunday in a row' : ''}
                    {s?.firstFiredOn === r.sunday ? ': the stop rule fired' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="note">No Sunday reading has closed yet on this date.</p>
        )}
      </section>

      <section className="card" aria-labelledby="trend-h">
        <h2 id="trend-h">Weekly trend</h2>
        <p className="sub">Weeks run Monday to Sunday. A paler bar is a week that had not finished on {dayLong(view.asOf)}.</p>
        <div className="grid two">
          <figure>
            <BarChart ariaLabel={`Weekly spend for ${campaign.campaignName}`} money data={weeks.map((w) => ({ label: dayShort(w.weekStart), value: w.spend, partial: w.isPartial, title: `Week of ${day(w.weekStart)}: ${inr(w.spend)}` }))} />
            <figcaption>Spend per week (Rs)</figcaption>
          </figure>
          <figure>
            <BarChart ariaLabel={`Weekly registrations for ${campaign.campaignName}`} colour="#072972" data={weeks.map((w) => ({ label: dayShort(w.weekStart), value: w.registrations, partial: w.isPartial, title: `Week of ${day(w.weekStart)}: ${num(w.registrations)} registrations` }))} />
            <figcaption>Registrations per week</figcaption>
          </figure>
        </div>
        <table>
          <thead>
            <tr>
              <th scope="col">Week</th>
              <th scope="col" className="num">Spend</th>
              <th scope="col" className="num">Impressions</th>
              <th scope="col" className="num">Clicks</th>
              <th scope="col" className="num">Sessions</th>
              <th scope="col" className="num">Form starts</th>
              <th scope="col" className="num">Registrations</th>
              <th scope="col" className="num">Of those, attended so far</th>
              <th scope="col" className="num">Cost per registration</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((w) => (
              <tr key={w.weekStart} className={w.isPartial ? 'is-partial' : undefined}>
                <th scope="row">
                  {num(w.seasonWeek)}: {dayShort(w.weekStart)} to {dayShort(w.weekEnd)}
                  {w.isPartial ? ' (not finished)' : ''}
                </th>
                <td className="num">{inr(w.spend)}</td>
                <td className="num">{num(w.impressions)}</td>
                <td className="num">{num(w.clicks)}</td>
                <td className="num">{num(w.sessions)}</td>
                <td className="num">{num(w.regStarts)}</td>
                <td className="num">{num(w.registrations)}</td>
                <td className="num">{num(w.attendedToDate)}</td>
                <td className="num">{inr(w.costPerRegistration)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card" id="daily" aria-labelledby="daily-h">
        <h2 id="daily-h">Daily rows</h2>
        <p className="sub">
          Spend, impressions, clicks, sessions and form starts as recorded for each day up to {dayLong(view.asOf)}. A negative spend is a credit.
          {live ? ' Change a number and press Save: the change is logged, the data version goes up and every screen recomputes.' : ''}
        </p>
        {live ? null : <EditLock view={view} path={`/campaigns/${campaign.campaignId}#daily`} what="these rows" />}
        <table>
          <thead>
            <tr>
              <th scope="col">Day</th>
              {live ? <th scope="col">Row</th> : null}
              <th scope="col" className="num">Spend (Rs)</th>
              <th scope="col" className="num">Impressions</th>
              <th scope="col" className="num">Clicks</th>
              <th scope="col" className="num">Sessions</th>
              <th scope="col" className="num">Form starts</th>
              {live ? <th scope="col"><span className="muted">Save</span></th> : null}
            </tr>
          </thead>
          <tbody>
            {days.map((d) =>
              live && d.activityId ? (
                <tr key={d.key} data-activity={d.activityId}>
                  <th scope="row">{day(d.activityDate)}</th>
                  <td className="muted">
                    <code>{d.activityId}</code>
                    {d.platform ? ` ${d.platform}` : ''}
                  </td>
                  <RowEditor
                    endpoint="/api/edits/daily-row"
                    ids={{ activityId: d.activityId }}
                    layout="cells"
                    rowLabel={`${day(d.activityDate)}, row ${d.activityId}`}
                    fields={[
                      { name: 'marketingSpendInr', label: 'Spend', type: 'int', value: d.spend, required: true, width: 9 },
                      { name: 'impressions', label: 'Impressions', type: 'int', value: d.impressions, required: true, min: 0, width: 9 },
                      { name: 'clicks', label: 'Clicks', type: 'int', value: d.clicks, required: true, min: 0, width: 7 },
                      { name: 'landingPageSessions', label: 'Sessions', type: 'int', value: d.sessions, required: true, min: 0, width: 7 },
                      { name: 'registrationStarts', label: 'Form starts', type: 'int', value: d.regStarts, required: true, min: 0, width: 7 },
                    ]}
                  />
                </tr>
              ) : (
                <tr key={d.key}>
                  <th scope="row">{day(d.activityDate)}</th>
                  <td className="num">{inr(d.spend)}</td>
                  <td className="num">{num(d.impressions)}</td>
                  <td className="num">{num(d.clicks)}</td>
                  <td className="num">{num(d.sessions)}</td>
                  <td className="num">{num(d.regStarts)}</td>
                </tr>
              ),
            )}
          </tbody>
        </table>
        {days.length === 0 ? <p className="note">No daily rows for this channel up to this date.</p> : null}
      </section>
    </Frame>
  );
}
