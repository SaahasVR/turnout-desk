// Diagnose: the stop rule (chart, readings, status in plain words), where registrants were lost, week-on-week change,
// and the release test for a second tranche of budget.
import Link from 'next/link';
import { getLeakLedger, getReleaseTest, getStopRule, getWeeklyChannel, planTargets } from '@/lib/metrics';
import type { LeakLedgerRow, WeeklyChannelRow, WeeklyTotalRow } from '@/lib/metrics';
import { day, dayLong, dayShort, inr, num, pct, signed, signedInr } from '@/lib/format';
import { href, parseView, toScope } from '@/lib/scope';
import type { RawParams } from '@/lib/scope';
import ActionButton from '@/components/ActionButton';
import { StopRuleChart } from '@/components/charts';
import Frame, { Kind, ProblemBox } from '@/components/Frame';
import { safely } from '@/components/server';
import { statusShort, statusTone, statusWords } from '@/components/stopwords';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Diagnose' };

function LeakRow({ r, head }: { r: LeakLedgerRow; head?: boolean }) {
  const Cell = head ? 'th' : 'td';
  return (
    <>
      <Cell className="num">{num(r.registrations)}</Cell>
      <Cell className="num">{num(r.attended)}</Cell>
      <Cell className="num">{num(r.notAttended)}</Cell>
      <Cell className="num">{num(r.confirmedNeverAtGate)}</Cell>
      <Cell className="num">{num(r.gateDenied)}</Cell>
      <Cell className="num">{num(r.gatePendingUnverified)}</Cell>
      <Cell className="num">{num(r.cancelled)}</Cell>
      <Cell className="num">{num(r.waitlisted)}</Cell>
      <Cell className="num">{num(r.interested)}</Cell>
    </>
  );
}

export default async function DiagnosePage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const view = parseView(await searchParams);
  const scope = toScope(view);
  const live = view.workspace === 'live';
  const loaded = await safely(async () => {
    const [stop, leak, weekly, release, plan] = await Promise.all([getStopRule(scope), getLeakLedger(scope), getWeeklyChannel(scope), getReleaseTest(scope), planTargets(scope)]);
    // the release test is about a second tranche: use the plan budget if it already holds one, else twice the base budget
    const tranche = plan.extraInr > 0 ? plan : await planTargets(scope, { budgetInr: plan.baseBudgetInr * 2 });
    return { stop, leak, weekly, release, tranche };
  });
  const title = 'Diagnose';
  const intro = 'Which channels to scale, change or stop; where registrants were lost on the way to the gate; what changed week on week; and whether a second tranche of budget would have been released.';
  if (!loaded.ok) {
    return (
      <Frame view={view} path="/diagnose" title={title} intro={intro}>
        <ProblemBox problem={loaded.problem} />
      </Frame>
    );
  }
  const { stop, leak, weekly, release, tranche } = loaded.data;
  const sundays = [...new Set(stop.readings.map((r) => r.sunday))].sort();
  const readingAt = new Map(stop.readings.map((r) => [`${r.campaignId}|${r.sunday}`, r]));
  const stopped = stop.status.filter((s) => s.latched);

  // week on week: the last finished week against the one before it
  const complete = weekly.totals.filter((w) => !w.isPartial);
  const last: WeeklyTotalRow | null = complete.length ? complete[complete.length - 1] : null;
  const prev: WeeklyTotalRow | null = complete.length > 1 ? complete[complete.length - 2] : null;
  const rowAt = (id: string, w: WeeklyTotalRow | null): WeeklyChannelRow | null => (w ? (weekly.rows.find((r) => r.campaignId === id && r.weekStart === w.weekStart) ?? null) : null);
  const channels = stop.status.map((s) => ({ campaignId: s.campaignId, campaignName: s.campaignName }));

  return (
    <Frame view={view} path="/diagnose" title={title} intro={intro}>
      <section className="card" id="stop-rule" aria-labelledby="rule-h">
        <h2 id="rule-h">Stop rule: weekly cost per expected attendee <Kind kind={stop.lines.kind} /></h2>
        <p className="formula">
          <strong>{stop.formula}.</strong> Read every Sunday. A reading counts only if the last 4 weeks hold at least {num(stop.lines.minWindowRegs)} registrations. At or under {inr(stop.lines.scaleLine)}: scale. Between {inr(stop.lines.scaleLine)} and{' '}
          {inr(stop.lines.stopLine)}: change one thing (audience or creative), then read again. Over {inr(stop.lines.stopLine)} on two Sundays in a row: stop, and the channel stays stopped until someone reopens it. The planned show-up rate is the visitor goal divided by the registration goal in force on the reading day; no gate data is used. {stop.lines.note}.
        </p>
        <StopRuleChart readings={stop.readings} status={stop.status} stopLine={stop.lines.stopLine} scaleLine={stop.lines.scaleLine} />
      </section>

      <section className="card" aria-labelledby="status-h">
        <h2 id="status-h">Where each channel stands on {dayLong(view.asOf)}</h2>
        <ul className="status-list">
          {stop.status.map((s) => (
            <li key={s.campaignId} data-campaign={s.campaignId} data-status={s.latched ? 'stopped' : s.status}>
              <strong>
                <Link href={href(`/campaigns/${s.campaignId}`, view)}>{s.campaignName}</Link>
              </strong>
              <span>
                <span className={`chip ${statusTone(s)}`}>{statusShort(s)}</span>
              </span>
              <span>
                {`${s.campaignName} ${statusWords(s)}${s.latched ? '.' : ''} `}
                <span className="muted">
                  {s.lastReading != null ? `Last weekly reading: ${inr(s.lastReading)} on ${dayShort(s.lastReadingDate)}. ` : ''}
                  {s.todayValue != null ? `Last 4 weeks to ${dayShort(view.asOf)}: ${inr(s.todayValue)} (${inr(s.todaySpend)} over ${num(s.todayRegs)} registrations; information only). ` : ''}
                  {s.latched && s.spentAfterFireToAsOf != null ? `Spent after the stop, up to ${dayShort(view.asOf)}: ${inr(s.spentAfterFireToAsOf)}. ` : ''}
                  {s.latched && s.unspentAfterFire != null ? `With hindsight (all data to ${dayShort(s.latestDataDay)}): ${inr(s.unspentAfterFire)} was spent after the stop date and would not have been.` : ''}
                </span>
                <span className="status-action">
                {s.latched ? (
                  live ? (
                    <ActionButton
                      endpoint="/api/edits/reopen"
                      payload={{ campaignId: s.campaignId, asOf: view.asOf }}
                      label="Reopen"
                      busyLabel="Reopening"
                      doneText="Reopened"
                      reasonKey="reason"
                      reasonPrompt={`Why is ${s.campaignName} being reopened? (optional; kept in the edit log)`}
                      confirmText={`Reopen ${s.campaignName} as of ${dayLong(view.asOf)}? It will stop again only after two more Sunday readings in a row over the stop line.`}
                    />
                  ) : (
                    <Link className="btn small" href={href('/diagnose', { ...view, workspace: 'live' })}>
                      Switch to the Working copy to reopen
                    </Link>
                  )
                ) : null}
                </span>
              </span>
            </li>
          ))}
        </ul>
        {stopped.length ? (
          <p className="note">
            Spent after the stop dates across stopped channels, with hindsight (all data, including days after {dayShort(view.asOf)}): <strong>{inr(stop.totalUnspentAfterFire)}</strong>, net of credits.
          </p>
        ) : (
          <p className="note">No channel is stopped on this date.</p>
        )}
      </section>

      <section className="card" aria-labelledby="readings-h">
        <h2 id="readings-h">Weekly readings</h2>
        <p className="sub">Rupees per expected attendee, one column per Sunday. &ldquo;few&rdquo; means too few registrations in the last 4 weeks for the reading to count. A boxed cell is the reading on which the stop rule fired.</p>
        {sundays.length ? (
          <table>
            <thead>
              <tr>
                <th scope="col">Channel</th>
                {sundays.map((s) => (
                  <th key={s} scope="col" className="num">
                    {dayShort(s)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {stop.status.map((s) => (
                <tr key={s.campaignId}>
                  <th scope="row">{s.campaignName}</th>
                  {sundays.map((d) => {
                    const r = readingAt.get(`${s.campaignId}|${d}`);
                    if (!r) return <td key={d} className="num band-none">n/a</td>;
                    const firedHere = s.firstFiredOn === d;
                    return (
                      <td key={d} className={`num band-${r.isValid ? (r.band ?? 'none') : 'none'}${firedHere ? ' fired' : ''}`} title={`${inr(r.spend)} over ${num(r.regs)} registrations at a planned show-up rate of ${pct(r.planShowRate)}${firedHere ? '. The stop rule fired here.' : ''}`}>
                        {r.isValid ? num(r.reading) : 'few'}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="note">No Sunday reading has closed yet on this date.</p>
        )}
      </section>

      <section className="card" id="leaks" aria-labelledby="leak-h">
        <h2 id="leak-h">Where registrants were lost</h2>
        <p className="sub">
          Of {num(leak.total.registrations)} registrations, {num(leak.total.attended)} attended and <strong>{num(leak.total.notAttended)}</strong> did not. Each of those is counted once, by where it stopped.
          {leak.eventStarted ? '' : ' The event had not started on this date, so nobody has attended yet and the split below only shows registration status so far.'}
        </p>
        <table>
          <thead>
            <tr>
              <th scope="col">Channel</th>
              <th scope="col" className="num">Registrations</th>
              <th scope="col" className="num">Attended</th>
              <th scope="col" className="num">Did not attend</th>
              <th scope="col" className="num">Confirmed, never came to the gate</th>
              <th scope="col" className="num">At the gate: denied</th>
              <th scope="col" className="num">At the gate: left unverified</th>
              <th scope="col" className="num">Cancelled</th>
              <th scope="col" className="num">Waitlisted</th>
              <th scope="col" className="num">Interested only</th>
            </tr>
          </thead>
          <tbody>
            {leak.rows.map((r) => (
              <tr key={r.campaignId ?? r.campaignName}>
                <th scope="row">{r.campaignName}</th>
                <LeakRow r={r} />
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">{leak.total.campaignName}</th>
              <LeakRow r={leak.total} head />
            </tr>
          </tfoot>
        </table>
        <p className="note">
          Confirmed and did not attend: {num(leak.total.confirmedNoShow)} ({num(leak.total.confirmedNeverAtGate)} never came to the gate, {num(leak.total.confirmedAtGate)} came and were not admitted and verified).
          {leak.total.otherStatus ? ` Other status: ${num(leak.total.otherStatus)}.` : ''}
        </p>
      </section>

      <section className="card" aria-labelledby="wow-h">
        <h2 id="wow-h">Week-on-week change by channel</h2>
        {last ? (
          <>
            <p className="sub">
              The last finished week (week {num(last.seasonWeek)}, {dayShort(last.weekStart)} to {dayShort(last.weekEnd)}) against the week before
              {prev ? ` (${dayShort(prev.weekStart)} to ${dayShort(prev.weekEnd)})` : ''}. Registrations are counted on the day they were made.
            </p>
            <table>
              <thead>
                <tr>
                  <th scope="col">Channel</th>
                  <th scope="col" className="num">Registrations, last week</th>
                  <th scope="col" className="num">Week before</th>
                  <th scope="col" className="num">Change</th>
                  <th scope="col" className="num">Spend, last week</th>
                  <th scope="col" className="num">Week before</th>
                  <th scope="col" className="num">Change</th>
                  <th scope="col" className="num">Cost per registration, last week</th>
                  <th scope="col" className="num">Week before</th>
                </tr>
              </thead>
              <tbody>
                {channels.map((c) => {
                  const a = rowAt(c.campaignId, last);
                  const b = rowAt(c.campaignId, prev);
                  return (
                    <tr key={c.campaignId}>
                      <th scope="row">{c.campaignName}</th>
                      <td className="num">{num(a?.registrations ?? null)}</td>
                      <td className="num">{num(b?.registrations ?? null)}</td>
                      <td className="num">{a && b ? signed(a.registrations - b.registrations) : 'n/a'}</td>
                      <td className="num">{inr(a?.spend ?? null)}</td>
                      <td className="num">{inr(b?.spend ?? null)}</td>
                      <td className="num">{a && b ? signedInr(a.spend - b.spend) : 'n/a'}</td>
                      <td className="num">{inr(a?.costPerRegistration ?? null)}</td>
                      <td className="num">{inr(b?.costPerRegistration ?? null)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">All channels</th>
                  <td className="num">{num(last.registrations)}</td>
                  <td className="num">{num(prev?.registrations ?? null)}</td>
                  <td className="num">{prev ? signed(last.registrations - prev.registrations) : 'n/a'}</td>
                  <td className="num">{inr(last.spend)}</td>
                  <td className="num">{inr(prev?.spend ?? null)}</td>
                  <td className="num">{prev ? signedInr(last.spend - prev.spend) : 'n/a'}</td>
                  <td className="num">{inr(last.costPerRegistration)}</td>
                  <td className="num">{inr(prev?.costPerRegistration ?? null)}</td>
                </tr>
              </tfoot>
            </table>
            <h3>Registrations by week</h3>
            <table>
              <thead>
                <tr>
                  <th scope="col">Channel</th>
                  {weekly.totals.map((w) => (
                    <th key={w.weekStart} scope="col" className="num" title={`Week ${w.seasonWeek}: ${day(w.weekStart)} to ${day(w.weekEnd)}${w.isPartial ? ' (not finished)' : ''}`}>
                      {dayShort(w.weekStart)}
                      {w.isPartial ? '*' : ''}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {channels.map((c) => (
                  <tr key={c.campaignId}>
                    <th scope="row">{c.campaignName}</th>
                    {weekly.totals.map((w) => (
                      <td key={w.weekStart} className="num">
                        {num(rowAt(c.campaignId, w)?.registrations ?? 0)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">All channels</th>
                  {weekly.totals.map((w) => (
                    <td key={w.weekStart} className="num">
                      {num(w.registrations)}
                    </td>
                  ))}
                </tr>
              </tfoot>
            </table>
            <p className="note">Columns are weeks by their Monday. * a week that had not finished on {dayLong(view.asOf)}.</p>
          </>
        ) : (
          <p className="note">No week has finished yet on this date.</p>
        )}
      </section>

      <section className="card" id="release" aria-labelledby="release-h">
        <h2 id="release-h">Release test for a second {inr(tranche.extraInr)} <Kind kind={release.kind} /></h2>
        <p className="sub">
          Extra budget is released in two halves{tranche.release.map((r, i) => `${i ? ' and' : ':'} ${inr(r.amountInr)} at the Sunday close of week ${r.checkpointWeek}`).join('')}. A half is released only if both conditions hold at its checkpoint; a half not released then is not released later.
        </p>
        <ul className="plain">
          <li>
            <strong>Cost:</strong> the cost per registration over the last 4 weeks, pooled across {release.pooledChannels.map((c) => c.campaignName).join(', ')} (every channel except {release.excludedChannels.map((c) => c.campaignName).join(' and ')}), is at or under the line for that week on the checkpoint Sunday and on the Sunday before.
          </li>
          <li>
            <strong>Pace:</strong> registrations so far are at or above the share of the registration goal needed by that week.
          </li>
        </ul>
        <table>
          <thead>
            <tr>
              <th scope="col">Checkpoint</th>
              <th scope="col" className="num">Sunday before: cost per registration</th>
              <th scope="col" className="num">Its line</th>
              <th scope="col" className="num">Checkpoint Sunday: cost per registration</th>
              <th scope="col" className="num">Its line</th>
              <th scope="col">Cost</th>
              <th scope="col" className="num">Registrations so far / goal</th>
              <th scope="col" className="num">Pace</th>
              <th scope="col" className="num">Pace needed</th>
              <th scope="col">Pace</th>
              <th scope="col">Result</th>
            </tr>
          </thead>
          <tbody>
            {release.checkpoints.map((c) => (
              <tr key={c.checkpointWeek} data-checkpoint={c.checkpointWeek}>
                <th scope="row">
                  Week {num(c.checkpointWeek)} ({day(c.checkpointSunday)})
                </th>
                <td className="num" title={c.prevSpend != null ? `${inr(c.prevSpend)} over ${num(c.prevRegs)} registrations, ${dayShort(c.prevSunday)}` : undefined}>{inr(c.prevReading, 1)}</td>
                <td className="num">{inr(c.prevLine)}</td>
                <td className="num" title={c.spend != null ? `${inr(c.spend)} over ${num(c.regs)} registrations` : undefined}>{inr(c.reading, 1)}</td>
                <td className="num">{inr(c.line)}</td>
                <td>{c.costOk == null ? <span className="chip none">not yet</span> : c.costOk ? <span className="chip ok">met</span> : <span className="chip bad">not met</span>}</td>
                <td className="num">
                  {num(c.cumRegs)} / {num(c.regGoal)}
                </td>
                <td className="num">{pct(c.paceShare)}</td>
                <td className="num">
                  {pct(c.paceNeededShare, 0)}
                  {c.paceNeededRegs != null ? ` (${num(c.paceNeededRegs)})` : ''}
                </td>
                <td>{c.paceOk == null ? <span className="chip none">not yet</span> : c.paceOk ? <span className="chip ok">met</span> : <span className="chip bad">not met</span>}</td>
                <td>
                  <span className={`chip ${c.status === 'released' ? 'ok' : c.status === 'pending' ? 'none' : 'bad'}`}>{c.status === 'released' ? 'Released' : c.status === 'pending' ? 'Not reached yet' : 'Not released'}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="note">{release.note}</p>
        <blockquote className="quote">
          The line is 2025 x 1.17, so 2025 passes the cost condition by construction; what is tested is whether the new season is within 17% of 2025&rsquo;s cost per registration at the same week, and on pace. A flat Rs 130 line was rejected because on 2025 it was first met in week 9 and met on two Sundays running only in week 10, too late to spend, and because the base plan itself assumes costs 17% above 2025. Calibrated on the 2025 season shape, not validated.
        </blockquote>
        <p className="note">
          The lines and the pace shares are assumptions and can be changed in the Working copy under <Link href={href('/campaigns#assumptions', view)}>Campaigns, Settings</Link>. With the plan budget at {inr(tranche.budgetInr)} the ladder reaches up to about {num(tranche.rungs.find((r) => r.key === 'second_tranche')?.attendees ?? null)} verified attendees (<Link href={href('/#ladder', view, { budget: tranche.budgetInr })}>see the ladder</Link>).
        </p>
      </section>
    </Frame>
  );
}
