// Overview: the whole funnel, goals against actuals, budget, the projection, the target ladder and what was left out.
import Link from 'next/link';
import { getExclusions, getFunnel, getTargetsAndPace, planTargets } from '@/lib/metrics';
import type { PlanTargetsResult } from '@/lib/metrics';
import { day, dayLong, inr, num, pct, ratio } from '@/lib/format';
import { REPLAY_DAY, REPLAY_QUESTION, href, param, parseView, toScope } from '@/lib/scope';
import type { RawParams } from '@/lib/scope';
import BudgetInput from '@/components/BudgetInput';
import Frame, { Kind, ProblemBox } from '@/components/Frame';
import { safely } from '@/components/server';

export const dynamic = 'force-dynamic';

function Bar({ share }: { share: number | null }) {
  const w = share == null ? 0 : Math.max(0, Math.min(1, share));
  return (
    <div className={`bar${share != null && share >= 1 ? ' over' : ''}`} aria-hidden="true">
      <span style={{ width: `${(w * 100).toFixed(1)}%` }} />
    </div>
  );
}

function Ladder({ plan }: { plan: PlanTargetsResult }) {
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">Rung</th>
          <th scope="col" className="num">Budget</th>
          <th scope="col" className="num">Verified attendees</th>
          <th scope="col" className="num">Cost per attendee</th>
          <th scope="col">Label</th>
          <th scope="col">What it rests on</th>
        </tr>
      </thead>
      <tbody>
        {plan.rungs.map((r) => (
          <tr key={r.key}>
            <th scope="row">{r.label}</th>
            <td className="num">{inr(r.budgetInr)}</td>
            <td className="num">{num(r.attendees)}</td>
            <td className="num">{inr(r.costPerAttendee)}</td>
            <td>
              <Kind kind={r.kind} />
            </td>
            <td className="wrap">{r.note.replace(/INR/g, 'Rs')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default async function OverviewPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const params = await searchParams;
  const view = parseView(params);
  const scope = toScope(view);
  const budgetRaw = param(params, 'budget');
  const budgetAsked = budgetRaw != null && /^\d{1,9}$/.test(budgetRaw) ? Number(budgetRaw) : null;
  const budgetProblem = budgetRaw != null && budgetRaw !== '' && budgetAsked == null ? 'That budget is not a whole number of rupees, so the plan budget from the assumptions is used.' : null;

  const loaded = await safely(async () => {
    const [funnel, targets, plan, exclusions] = await Promise.all([
      getFunnel(scope),
      getTargetsAndPace(scope),
      planTargets(scope, budgetAsked == null ? {} : { budgetInr: budgetAsked }),
      getExclusions(scope),
    ]);
    // "what a second tranche could add": the same ladder at twice the base budget, shown when the budget asked for has no extra in it
    const doubled = plan.extraInr > 0 ? null : await planTargets(scope, { budgetInr: plan.baseBudgetInr * 2 });
    return { funnel: funnel.funnel, targets, plan, doubled, exclusions };
  });

  const title = 'Overview';
  const intro = 'The funnel from reach to verified attendees, goals against actuals, the budget and what the current registrations would turn into.';
  if (!loaded.ok) {
    return (
      <Frame view={view} path="/" title={title} intro={intro}>
        <ProblemBox problem={loaded.problem} />
      </Frame>
    );
  }
  const { funnel: f, targets: t, plan, doubled, exclusions } = loaded.data;

  const steps: { label: string; value: number; from: number | null; note: string }[] = [
    { label: 'Reach (as reported)', value: f.reportedReach, from: null, note: 'Daily reach summed over days and channels; not unique people.' },
    { label: 'Landing-page sessions', value: f.sessions, from: f.reportedReach, note: 'Sessions per reach event.' },
    { label: 'Form starts', value: f.regStarts, from: f.sessions, note: 'Anonymous counts of people who began the registration form.' },
    { label: 'Identified people', value: f.identifiedPeople, from: f.regStarts, note: 'External people known by name. Compared with form starts (a different kind of count), so read it as indicative.' },
    { label: 'Registrations', value: f.registrations, from: f.identifiedPeople, note: 'External people with a registration, repeats removed.' },
    { label: 'Confirmed', value: f.confirmed, from: f.registrations, note: 'Registrations whose latest status is confirmed.' },
    { label: 'Attended (had registered)', value: f.attendeesRegistered, from: f.confirmed, note: 'Registrants admitted and verified at the gate.' },
  ];
  const goals: { label: string; goal: number | null; actual: number; share: number | null }[] = [
    { label: 'Identified people', goal: t.inForce?.goalPeople ?? null, actual: t.actuals.identifiedPeople, share: t.attainment.people },
    { label: 'Registrations', goal: t.inForce?.goalRegs ?? null, actual: t.actuals.registrations, share: t.attainment.registrations },
    { label: 'Verified attendees (visitor goal)', goal: t.inForce?.goalVisitors ?? null, actual: t.actuals.verifiedAttendees, share: t.attainment.visitors },
  ];
  const secondRung = (doubled ?? plan).rungs.find((r) => r.key === 'second_tranche') ?? null;
  const baseRung = plan.rungs.find((r) => r.key === 'base') ?? null;

  return (
    <Frame view={view} path="/" title={title} intro={intro}>
      <section className="start" aria-labelledby="start-h">
        <h2 id="start-h">Start here</h2>
        <ol>
          <li>
            <Link className="btn" href={href('/diagnose', { workspace: 'original', asOf: REPLAY_DAY, ai: view.ai }, { q: REPLAY_QUESTION })}>
              1. Replay {dayLong(REPLAY_DAY)}
            </Link>
            <p>Opens Diagnose on the Original data as of the day the budget was raised, with the analyst ready to answer: &ldquo;{REPLAY_QUESTION}&rdquo;</p>
          </li>
          <li>
            <Link className="btn" href={href('/campaigns', { workspace: 'live', asOf: view.asOf, ai: view.ai })}>
              2. Change a number and ask again
            </Link>
            <p>Opens Campaigns on the Working copy. Edit a spend row or a goal; every screen and the analyst recompute, and the data version goes up.</p>
          </li>
          <li>
            <Link className="btn" href={href('/', { ...view, ai: 'off' })}>
              3. Switch the AI wording off and ask again
            </Link>
            <p>The analyst then gives instant answers computed from the same numbers, with no AI model involved.</p>
          </li>
        </ol>
      </section>

      <div className="tiles">
        <div className="tile">
          <div className="t-label">Verified attendees</div>
          <div className="t-value" data-testid="verified-attendees">{num(f.verifiedAttendees)}</div>
          <div className="t-sub">
            {num(f.attendeesRegistered)} registered + {num(f.attendeesWalkin)} walk-ins; goal {num(f.goalVisitors)} ({pct(f.visitorAttainment)})
          </div>
        </div>
        <div className="tile">
          <div className="t-label">Registrations</div>
          <div className="t-value">{num(f.registrations)}</div>
          <div className="t-sub">
            goal {num(f.goalRegs)} ({pct(f.registrationAttainment)}); {num(f.confirmed)} confirmed
          </div>
        </div>
        <div className="tile">
          <div className="t-label">Spend</div>
          <div className="t-value" data-testid="spend">{inr(f.spend)}</div>
          <div className="t-sub">
            {pct(f.budgetUsedShare)} of the {inr(f.budget)} budget; {inr(f.budgetRemaining)} left
          </div>
        </div>
        <div className="tile">
          <div className="t-label">
            Projected attendees <Kind kind="projection" />
          </div>
          <div className="t-value">{num(t.projection.projectedAttendees)}</div>
          <div className="t-sub">
            {pct(t.projection.projectedAttainment)} of the visitor goal of {num(t.projection.goalVisitors)}
          </div>
        </div>
      </div>

      <div className="grid two">
        <section className="card" aria-labelledby="funnel-h">
          <h2 id="funnel-h">Funnel</h2>
          <p className="sub">Each line is compared with the line above it.</p>
          <table>
            <thead>
              <tr>
                <th scope="col">Step</th>
                <th scope="col" className="num">Count</th>
                <th scope="col" className="num">Of the step above</th>
                <th scope="col" className="bar-cell"><span className="muted">Share</span></th>
              </tr>
            </thead>
            <tbody>
              {steps.map((s) => {
                const share = s.from == null ? null : ratio(s.value, s.from);
                return (
                  <tr key={s.label}>
                    <th scope="row" title={s.note}>{s.label}</th>
                    <td className="num">{num(s.value)}</td>
                    <td className="num">{s.from == null ? '' : pct(share)}</td>
                    <td className="bar-cell">{s.from == null ? null : <Bar share={share} />}</td>
                  </tr>
                );
              })}
              <tr>
                <th scope="row" title="Verified external attendees who had no registration.">Walk-ins (no registration)</th>
                <td className="num">+{num(f.attendeesWalkin)}</td>
                <td className="num"></td>
                <td className="bar-cell"></td>
              </tr>
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Verified attendees</th>
                <td className="num">{num(f.verifiedAttendees)}</td>
                <td className="num"></td>
                <td className="bar-cell"></td>
              </tr>
            </tfoot>
          </table>
          <h3>Rates</h3>
          <table>
            <tbody>
              <tr><th scope="row">Clicks per impression</th><td className="num">{pct(f.ctr)}</td><td className="muted">{num(f.clicks)} of {num(f.impressions)}</td></tr>
              <tr><th scope="row">Sessions that start the form</th><td className="num">{pct(f.sessionToStart)}</td><td className="muted">{num(f.regStarts)} of {num(f.sessions)}</td></tr>
              <tr><th scope="row">Registrations per form start</th><td className="num">{pct(f.startToRegistration)}</td><td className="muted">indicative: different kinds of count</td></tr>
              <tr><th scope="row">Confirmed share of registrations</th><td className="num">{pct(f.confirmRate)}</td><td className="muted">{num(f.confirmed)} of {num(f.registrations)}</td></tr>
              <tr><th scope="row">Show-up rate (attended / registrations)</th><td className="num">{pct(f.showRate)}</td><td className="muted">{num(f.attendeesRegistered)} of {num(f.registrations)}</td></tr>
              <tr><th scope="row">Show-up rate of confirmed</th><td className="num">{pct(f.showRateConfirmed)}</td><td className="muted">{num(f.attendeesConfirmed)} of {num(f.confirmed)}</td></tr>
              <tr><th scope="row">Cost per registration</th><td className="num">{inr(f.costPerRegistration)}</td><td className="muted">spend / registrations</td></tr>
              <tr><th scope="row">Cost per verified attendee</th><td className="num">{inr(f.costPerVerifiedAttendee)}</td><td className="muted">spend / all verified attendees, walk-ins included</td></tr>
              <tr><th scope="row">Cost per attendee who had registered</th><td className="num">{inr(f.costPerAttributedAttendee)}</td><td className="muted">spend / attendees traced to a campaign</td></tr>
            </tbody>
          </table>
        </section>

        <div>
          <section className="card" aria-labelledby="goals-h">
            <h2 id="goals-h">Goals against actuals <Kind kind="target" /></h2>
            {t.inForce ? (
              <p className="sub">
                Goals in force on {dayLong(view.asOf)}: &ldquo;{t.inForce.targetVersion}&rdquo;, effective {day(t.inForce.effectiveDay)}.
                {t.event.startDay ? ` ${t.event.name ?? 'The event'} starts ${day(t.event.startDay)}${t.event.daysToEvent != null && t.event.daysToEvent > 0 ? ` (${num(t.event.daysToEvent)} days away)` : ''}.` : ''}
              </p>
            ) : (
              <p className="sub">No goals had taken effect by this date.</p>
            )}
            <table>
              <thead>
                <tr>
                  <th scope="col">Measure</th>
                  <th scope="col" className="num">Goal</th>
                  <th scope="col" className="num">Actual</th>
                  <th scope="col" className="num">Reached</th>
                  <th scope="col" className="bar-cell"><span className="muted">Progress</span></th>
                </tr>
              </thead>
              <tbody>
                {goals.map((g) => (
                  <tr key={g.label}>
                    <th scope="row">{g.label}</th>
                    <td className="num">{num(g.goal)}</td>
                    <td className="num">{num(g.actual)}</td>
                    <td className="num">{pct(g.share)}</td>
                    <td className="bar-cell"><Bar share={g.share} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {t.versions.length > 1 ? (
              <p className="note">
                Goal history:{' '}
                {t.versions.map((v, i) => (
                  <span key={v.targetVersion}>
                    {i ? '; ' : ''}
                    {v.targetVersion} from {day(v.effectiveDay)}: {num(v.goalRegs)} registrations, {num(v.goalVisitors)} visitors, {inr(v.budget)}
                  </span>
                ))}
                .
              </p>
            ) : null}
          </section>

          <section className="card" aria-labelledby="budget-h">
            <h2 id="budget-h">Budget used</h2>
            <table>
              <tbody>
                <tr><th scope="row">Budget in force</th><td className="num">{inr(t.budget.budgetInr)}</td><td className="bar-cell" rowSpan={3}><Bar share={t.budget.usedShare} /></td></tr>
                <tr><th scope="row">Spent to date (net of credits)</th><td className="num">{inr(t.budget.spendInr)}</td></tr>
                <tr><th scope="row">Left</th><td className="num">{inr(t.budget.remainingInr)}</td></tr>
                <tr><th scope="row">Share used</th><td className="num">{pct(t.budget.usedShare)}</td><td className="bar-cell"></td></tr>
              </tbody>
            </table>
          </section>

          <section className="card" aria-labelledby="proj-h">
            <h2 id="proj-h">Projected attendees <Kind kind="projection" /></h2>
            <p className="sub">
              A projection, not a count: {t.projection.formula}. It uses the planned show-up rate (a target), not observed behaviour.
            </p>
            <table>
              <tbody>
                <tr><th scope="row">Registrations to date</th><td className="num">{num(t.projection.registrations)}</td></tr>
                <tr><th scope="row">Planned show-up rate in force</th><td className="num">{pct(t.projection.planShowRate)}</td></tr>
                <tr><th scope="row">Projected attendees</th><td className="num">{num(t.projection.projectedAttendees)}</td></tr>
                <tr><th scope="row">Visitor goal</th><td className="num">{num(t.projection.goalVisitors)}</td></tr>
                <tr><th scope="row">Projection as a share of the goal</th><td className="num">{pct(t.projection.projectedAttainment)}</td></tr>
              </tbody>
            </table>
          </section>
        </div>
      </div>

      <section className="card" id="ladder" aria-labelledby="ladder-h">
        <h2 id="ladder-h">Target ladder for the next season <Kind kind="target" /> <Kind kind="assumption" /></h2>
        <p className="sub">
          What a plan budget is expected to deliver. The base rung is the committed target on {inr(plan.baseBudgetInr)}
          {baseRung ? ` (${num(baseRung.attendees)} verified attendees)` : ''}; everything above it is an assumption. Nothing here is measured data.
        </p>
        <BudgetInput view={view} path="/" budget={plan.budgetInr} extra={{}} />
        {budgetProblem ? <p className="field-error" role="alert">{budgetProblem}</p> : null}
        {plan.belowBase ? <p className="note">This budget is under the base budget of {inr(plan.baseBudgetInr)}. The base plan is not scaled down, so no figure is given for a smaller budget.</p> : null}
        <h3>Ladder at a plan budget of {inr(plan.budgetInr)}</h3>
        <Ladder plan={plan} />
        {doubled && secondRung ? (
          <>
            <h3>
              What a second {inr(doubled.extraInr)} could add <Kind kind="assumption" />
            </h3>
            <p className="note">
              With {inr(doubled.budgetInr)} in total: up to about {num(secondRung.attendees)} verified attendees ({inr(secondRung.costPerAttendee)} each overall). {secondRung.note.replace(/INR/g, 'Rs')}
            </p>
          </>
        ) : null}
        {(doubled ?? plan).secondTrancheRange.length ? (
          <>
            <h3>Range for the second tranche <Kind kind="assumption" /></h3>
            <table>
              <thead>
                <tr>
                  <th scope="col">Case</th>
                  <th scope="col" className="num">Cost per added attendee</th>
                  <th scope="col" className="num">Verified attendees at {inr((doubled ?? plan).budgetInr)}</th>
                </tr>
              </thead>
              <tbody>
                {(doubled ?? plan).secondTrancheRange.map((r) => (
                  <tr key={r.key}>
                    <th scope="row">{r.key === 'central' ? 'Central (used above)' : r.key === 'low' ? 'Optimistic' : r.key === 'mid' ? 'Cautious' : 'Pessimistic'}</th>
                    <td className="num">{inr(r.costPerAddedAttendee)}</td>
                    <td className="num">{num(r.attendees)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="note">
              {(doubled ?? plan).formula}. The extra money is released in two halves
              {(doubled ?? plan).release.map((r, i) => `${i ? ' and' : ':'} ${inr(r.amountInr)} at the Sunday close of week ${r.checkpointWeek}`).join('')}, each only if the release test passes.{' '}
              <Link href={href('/diagnose#release', view)}>See the release test</Link>.
            </p>
          </>
        ) : null}
        <p className="note">
          Planned show-up for the next season: {pct(baseRung?.attendees != null && plan.walkinsAssumed != null && plan.baseRegistrations ? (baseRung.attendees - plan.walkinsAssumed) / plan.baseRegistrations : null)} of registrants attend ({num(baseRung?.attendees != null && plan.walkinsAssumed != null ? baseRung.attendees - plan.walkinsAssumed : null)} of {num(plan.baseRegistrations)} registrations, the same definition as this season&apos;s show-up rate). With {num(plan.walkinsAssumed)} walk-ins assumed, that is {num(baseRung?.attendees ?? null)} attendees, or {pct(plan.planShowRate)} per registration; the stop rule uses this per-registration figure.
        </p>
      </section>

      <section className="card" aria-labelledby="excl-h">
        <h2 id="excl-h">What was left out of the numbers, and why</h2>
        <p className="sub">Raw rows are never changed or deleted. These rules are applied each time a number is computed, to rows dated on or before {dayLong(view.asOf)}.</p>
        <table>
          <thead>
            <tr>
              <th scope="col">Rule</th>
              <th scope="col" className="num">Rows or people left out</th>
            </tr>
          </thead>
          <tbody>
            {exclusions.rows.map((r) => (
              <tr key={r.ruleKey}>
                <th scope="row">{r.rule}</th>
                <td className="num">{num(r.n)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="note">
          Raw rows in this copy of the data, all dates, repeats included:{' '}
          {Object.entries(exclusions.rawRows)
            .map(([k, v]) => `${k.replace(/([A-Z])/g, ' $1').toLowerCase()} ${num(v)}`)
            .join('; ')}
          .
        </p>
      </section>
    </Frame>
  );
}
