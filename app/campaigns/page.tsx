// Campaigns: KPIs per channel, the fields the team manages, and the goals and assumptions behind the numbers.
import Link from 'next/link';
import { CAMPAIGN_STATUSES, DECISION_TAGS } from '@/lib/edits';
import { getAssumptions, getCampaignMetrics, getStopRule, getTargetsAndPace } from '@/lib/metrics';
import { day, dayLong, inr, num, pct, plainValue, ratio, text, unitLabel } from '@/lib/format';
import { href, parseView, toScope } from '@/lib/scope';
import type { RawParams } from '@/lib/scope';
import Frame, { EditLock, Kind, ProblemBox } from '@/components/Frame';
import RowEditor from '@/components/RowEditor';
import { safely } from '@/components/server';
import { statusShort, statusTone, statusWords } from '@/components/stopwords';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Campaigns' };

const STATUS_WORDS: Record<string, string> = { planned: 'Planned', active: 'Active', paused: 'Paused', stopped: 'Stopped', done: 'Done' };
const TAG_WORDS: Record<string, string> = { none: 'No decision', scale: 'Scale', change: 'Change', stop: 'Stop' };

export default async function CampaignsPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const view = parseView(await searchParams);
  const scope = toScope(view);
  const live = view.workspace === 'live';
  const loaded = await safely(async () => {
    const [metrics, stop, targets, assumptions] = await Promise.all([getCampaignMetrics(scope), getStopRule(scope), getTargetsAndPace(scope), getAssumptions(scope)]);
    return { metrics, stop, targets, assumptions };
  });
  const title = 'Campaigns';
  const intro = 'Seven channels: what each has cost and delivered, where each stands on the stop rule, and the fields the team manages. Open a channel for its weekly trend and daily rows.';
  if (!loaded.ok) {
    return (
      <Frame view={view} path="/campaigns" title={title} intro={intro}>
        <ProblemBox problem={loaded.problem} />
      </Frame>
    );
  }
  const { metrics, stop, targets, assumptions } = loaded.data;
  const statusOf = new Map(stop.status.map((s) => [s.campaignId, s]));
  const tt = metrics.totals;

  return (
    <Frame view={view} path="/campaigns" title={title} intro={intro}>
      <section className="card" aria-labelledby="kpi-h">
        <h2 id="kpi-h">Results by channel</h2>
        <p className="sub">
          Cost per expected attendee = spend / (registrations x planned show-up rate), season to date; it uses a goal, so it is a <Kind kind="target" /> figure. The stop-rule status comes from the weekly readings over the last 4 weeks (see <Link href={href('/diagnose', view)}>Diagnose</Link>).
        </p>
        <table>
          <thead>
            <tr>
              <th scope="col">Channel</th>
              <th scope="col" className="num">Spend</th>
              <th scope="col" className="num">Registrations</th>
              <th scope="col" className="num">Attended</th>
              <th scope="col" className="num">Show-up rate</th>
              <th scope="col" className="num">Cost per registration</th>
              <th scope="col" className="num">Cost per attendee</th>
              <th scope="col" className="num">Cost per expected attendee</th>
              <th scope="col">Stop rule</th>
            </tr>
          </thead>
          <tbody>
            {metrics.campaigns.map((c) => {
              const s = statusOf.get(c.campaignId);
              return (
                <tr key={c.campaignId} data-campaign={c.campaignId}>
                  <th scope="row">
                    <Link href={href(`/campaigns/${c.campaignId}`, view)}>{c.campaignName}</Link>
                  </th>
                  <td className="num">{inr(c.spend)}</td>
                  <td className="num">{num(c.regs)}</td>
                  <td className="num">{num(c.attended)}</td>
                  <td className="num">{pct(c.showRate)}</td>
                  <td className="num">{inr(c.costPerRegistration)}</td>
                  <td className="num">{inr(c.costPerAttendee)}</td>
                  <td className="num">{inr(c.costPerExpectedAttendee)}</td>
                  <td>{s ? <span className={`chip ${statusTone(s)}`} title={statusWords(s)}>{statusShort(s)}{s.latched && s.firedOn ? ` since ${day(s.firedOn).replace(/ \d{4}$/, '')}` : ''}</span> : <span className="chip none">n/a</span>}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">All channels</th>
              <td className="num">{inr(tt.spend)}</td>
              <td className="num">{num(tt.regs)}</td>
              <td className="num">{num(tt.attended)}</td>
              <td className="num">{pct(ratio(tt.attended, tt.regs))}</td>
              <td className="num">{inr(ratio(tt.spend, tt.regs))}</td>
              <td className="num">{inr(ratio(tt.spend, tt.attended))}</td>
              <td className="num"></td>
              <td></td>
            </tr>
          </tfoot>
        </table>
        <p className="note">Attended counts registrants admitted and verified at the gate; walk-ins belong to no channel, so they are not in this table.</p>
      </section>

      <section className="card" id="manage" aria-labelledby="manage-h">
        <h2 id="manage-h">Managing the channels</h2>
        <p className="sub">Status, owner, planned budget, the decision taken (scale, change or stop) and notes. Status and Decision are what the team has recorded; &ldquo;Stop rule says&rdquo; is computed, and &ldquo;not yet recorded&rdquo; marks a channel the rule has stopped that the team has not marked yet. {live ? 'Change a field and press Save; the change is logged and the data version goes up.' : ''}</p>
        {live ? null : <EditLock view={view} path="/campaigns#manage" what="these fields" />}
        <table>
          <thead>
            <tr>
              <th scope="col">Channel</th>
              <th scope="col" className="num">Spent so far</th>
              <th scope="col">Stop rule says</th>
              <th scope="col">Status</th>
              <th scope="col">Owner</th>
              <th scope="col" className="num">Planned budget (Rs)</th>
              <th scope="col">Decision</th>
              <th scope="col">Notes</th>
              {live ? <th scope="col"><span className="muted">Save</span></th> : null}
            </tr>
          </thead>
          <tbody>
            {metrics.campaigns.map((c) =>
              live ? (
                <tr key={c.campaignId}>
                  <th scope="row">{c.campaignName}</th>
                  <td className="num">{inr(c.spend)}</td>
                  <td>{(() => { const st = statusOf.get(c.campaignId); if (!st) return <span className="chip none">n/a</span>; const ruleStop = statusTone(st) === 'stop'; const mismatch = ruleStop && c.status !== 'stopped' && c.status !== 'paused' && c.decisionTag !== 'stop'; return <><span className={`chip ${statusTone(st)}`} title={statusWords(st)}>{statusShort(st)}</span>{mismatch ? <span className="muted"> · not yet recorded</span> : null}</>; })()}</td>
                  <RowEditor
                    endpoint="/api/edits/campaign"
                    ids={{ campaignId: c.campaignId }}
                    layout="cells"
                    rowLabel={c.campaignName}
                    fields={[
                      { name: 'status', label: 'Status', type: 'select', value: c.status, options: CAMPAIGN_STATUSES.map((v) => ({ value: v, label: STATUS_WORDS[v] ?? v })) },
                      { name: 'owner', label: 'Owner', type: 'text', value: c.owner, width: 12 },
                      { name: 'plannedBudgetInr', label: 'Planned budget', type: 'int', value: c.plannedBudgetInr, min: 0, width: 8 },
                      { name: 'decisionTag', label: 'Decision', type: 'select', value: c.decisionTag, options: DECISION_TAGS.map((v) => ({ value: v, label: TAG_WORDS[v] ?? v })) },
                      { name: 'notes', label: 'Notes', type: 'text', value: c.notes, width: 15 },
                    ]}
                  />
                </tr>
              ) : (
                <tr key={c.campaignId}>
                  <th scope="row">{c.campaignName}</th>
                  <td className="num">{inr(c.spend)}</td>
                  <td>{(() => { const st = statusOf.get(c.campaignId); if (!st) return <span className="chip none">n/a</span>; const ruleStop = statusTone(st) === 'stop'; const mismatch = ruleStop && c.status !== 'stopped' && c.status !== 'paused' && c.decisionTag !== 'stop'; return <><span className={`chip ${statusTone(st)}`} title={statusWords(st)}>{statusShort(st)}</span>{mismatch ? <span className="muted"> · not yet recorded</span> : null}</>; })()}</td>
                  <td>{STATUS_WORDS[c.status] ?? c.status}</td>
                  <td>{text(c.owner)}</td>
                  <td className="num">{inr(c.plannedBudgetInr)}</td>
                  <td>{TAG_WORDS[c.decisionTag] ?? c.decisionTag}</td>
                  <td className="wrap">{text(c.notes)}</td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </section>

      <section className="card" id="settings" aria-labelledby="settings-h">
        <h2 id="settings-h">Settings: goals and budget <Kind kind="target" /></h2>
        <p className="sub">
          The goals that had taken effect by {dayLong(view.asOf)}. The planned show-up rate is the visitor goal divided by the registration goal, so changing either moves every cost per expected attendee and the stop rule.
        </p>
        {live ? null : <EditLock view={view} path="/campaigns#settings" what="the goals" />}
        <table>
          <thead>
            <tr>
              <th scope="col">Goals</th>
              <th scope="col">In effect from</th>
              <th scope="col" className="num">Planned show-up rate</th>
              <th scope="col" className="num">Identified people</th>
              <th scope="col" className="num">Registrations</th>
              <th scope="col" className="num">Visitors (verified attendees)</th>
              <th scope="col" className="num">Budget (Rs)</th>
              {live ? <th scope="col"><span className="muted">Save</span></th> : null}
            </tr>
          </thead>
          <tbody>
            {targets.versions.map((v) =>
              live ? (
                <tr key={v.targetVersion}>
                  <th scope="row">{v.targetVersion}{targets.inForce?.targetVersion === v.targetVersion ? ' (in force)' : ''}</th>
                  <td>{day(v.effectiveDay)}</td>
                  <td className="num">{pct(v.planShowRate)}</td>
                  <RowEditor
                    endpoint="/api/edits/target"
                    ids={{ targetVersion: v.targetVersion }}
                    layout="cells"
                    rowLabel={v.targetVersion}
                    fields={[
                      { name: 'identifiedExternalPeopleGoal', label: 'Identified people goal', type: 'int', value: v.goalPeople, required: true, min: 0, width: 9 },
                      { name: 'registrationGoal', label: 'Registration goal', type: 'int', value: v.goalRegs, required: true, min: 0, width: 9 },
                      { name: 'uniqueExternalVisitorsGoal', label: 'Visitor goal', type: 'int', value: v.goalVisitors, required: true, min: 0, width: 9 },
                      { name: 'marketingBudgetInr', label: 'Budget', type: 'int', value: v.budget, required: true, min: 0, width: 10 },
                    ]}
                  />
                </tr>
              ) : (
                <tr key={v.targetVersion}>
                  <th scope="row">{v.targetVersion}{targets.inForce?.targetVersion === v.targetVersion ? ' (in force)' : ''}</th>
                  <td>{day(v.effectiveDay)}</td>
                  <td className="num">{pct(v.planShowRate)}</td>
                  <td className="num">{num(v.goalPeople)}</td>
                  <td className="num">{num(v.goalRegs)}</td>
                  <td className="num">{num(v.goalVisitors)}</td>
                  <td className="num">{inr(v.budget)}</td>
                </tr>
              ),
            )}
          </tbody>
        </table>
        {targets.versions.length === 0 ? <p className="note">No goals had taken effect by this date.</p> : null}
      </section>

      <section className="card" id="assumptions" aria-labelledby="assume-h">
        <h2 id="assume-h">Settings: lines and assumptions</h2>
        <p className="sub">
          The stop line, the scale line, the release lines and the plan figures. Each row says whether it is data, a target or an assumption. The Original always uses the starting values; edits apply to the Working copy only.
        </p>
        {live ? null : <EditLock view={view} path="/campaigns#assumptions" what="these values" />}
        <table>
          <thead>
            <tr>
              <th scope="col">Setting</th>
              <th scope="col">Label</th>
              <th scope="col" className={live ? undefined : 'num'}>Value</th>
              {live ? <th scope="col"><span className="muted">Save</span></th> : null}
              <th scope="col">Unit</th>
              <th scope="col" className="num">Starting value</th>
              <th scope="col">What it does</th>
            </tr>
          </thead>
          <tbody>
            {assumptions.assumptions.map((a) => {
              const isText = a.defaultValueText != null;
              return (
                <tr key={a.key}>
                  <th scope="row">{a.label}{a.isEdited ? <span className="chip change" style={{ marginLeft: 6 }}>edited</span> : null}</th>
                  <td><Kind kind={a.kind} /></td>
                  {live ? (
                    <RowEditor
                      endpoint="/api/edits/assumption"
                      ids={{ key: a.key }}
                      wrap={null}
                      layout="cells"
                      rowLabel={a.label}
                      fields={[isText ? { name: 'valueText', label: 'Value', type: a.unit === 'date' ? 'date' : 'text', value: a.valueText, width: 12 } : { name: 'value', label: 'Value', type: 'number', value: a.value, required: true, min: 0, width: 10 }]}
                    />
                  ) : (
                    <td className="num">{isText ? text(a.valueText) : plainValue(a.value)}</td>
                  )}
                  <td>{unitLabel(a.unit)}</td>
                  <td className="num">{isText ? text(a.defaultValueText) : plainValue(a.defaultValue)}</td>
                  <td className="wrap muted">{a.note}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </Frame>
  );
}
