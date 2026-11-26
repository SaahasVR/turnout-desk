// Compares every lib/metrics.ts function with the independent pandas oracle (tests/oracle/expected.json) at six as-of
// dates, on the Original and on a fresh Working copy; then checks the figures quoted in BUILD_SPEC.md, the as-of
// rule and the data traps.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Comparer, ROOT, useTestDatabase } from './helpers.ts';
import { closePool, getPool } from '../lib/db.ts';
import type { Scope, Workspace } from '../lib/db.ts';
import * as M from '../lib/metrics.ts';

const oracle = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/oracle/expected.json'), 'utf8'));
const DATES: string[] = oracle.asOfDates;
let totalCompared = 0;

before(async () => {
  await useTestDatabase({ forceReseed: true });
});
after(async () => {
  console.log(`# oracle values compared: ${totalCompared}`);
  await closePool();
});

function expectMatch(expected: unknown, actual: unknown, label: string): void {
  const c = new Comparer();
  c.check(expected, actual, label);
  totalCompared += c.compared;
  assert.equal(c.mismatches.length, 0, `${c.mismatches.length} of ${c.compared} values differ from the oracle\n${c.report()}`);
}

function checkMeta(meta: M.Meta, scope: Scope): void {
  assert.equal(meta.workspace, scope.workspace);
  assert.equal(meta.asOf, scope.asOf);
  assert.ok(Number.isInteger(meta.dataVersion) && meta.dataVersion >= 1);
  assert.ok(meta.filters.length >= 2 && meta.filters.every((f) => typeof f === 'string' && f.length > 0));
  assert.ok(Object.keys(meta.rowCounts).length >= 1 && Object.values(meta.rowCounts).every((n) => Number.isInteger(n)));
}

for (const workspace of ['original', 'live'] as Workspace[]) {
  describe(`oracle comparison on ${workspace}`, () => {
    for (const asOf of DATES) {
      const scope: Scope = { workspace, asOf };
      const exp = oracle.snapshots[asOf];
      describe(`as of ${asOf}`, () => {
        test('getFunnel', async () => {
          const r = await M.getFunnel(scope);
          expectMatch(exp.funnel, r.funnel, 'funnel');
          checkMeta(r.meta, scope);
        });
        test('getTargetsAndPace', async () => {
          const r = await M.getTargetsAndPace(scope);
          expectMatch(exp.targetsAndPace, r, 'targetsAndPace');
          checkMeta(r.meta, scope);
        });
        test('getCampaignMetrics (all, and one campaign by id and by name)', async () => {
          const r = await M.getCampaignMetrics(scope);
          expectMatch(exp.campaignMetrics, r, 'campaignMetrics');
          checkMeta(r.meta, scope);
          expectMatch(exp.campaignMetricsOne.C02, await M.getCampaignMetrics(scope, 'C02'), 'campaignMetrics(C02)');
          expectMatch(exp.campaignMetricsOne.C04, await M.getCampaignMetrics(scope, 'college partnerships'), 'campaignMetrics(C04 by name)');
        });
        test('getWeeklyChannel', async () => {
          for (const c of exp.weeklyChannel) {
            const r = await M.getWeeklyChannel(scope, c.args.campaignId, c.args.from, c.args.to);
            expectMatch(c.expected, r, `weeklyChannel(${JSON.stringify(c.args)})`);
            checkMeta(r.meta, scope);
          }
        });
        test('getStopRule', async () => {
          const r = await M.getStopRule(scope);
          expectMatch(exp.stopRule, r, 'stopRule');
          checkMeta(r.meta, scope);
        });
        test('getReleaseTest', async () => {
          const r = await M.getReleaseTest(scope);
          expectMatch(exp.releaseTest, r, 'releaseTest');
          checkMeta(r.meta, scope);
        });
        test('getLeakLedger', async () => {
          const r = await M.getLeakLedger(scope);
          expectMatch(exp.leakLedger, r, 'leakLedger');
          checkMeta(r.meta, scope);
        });
        test('getExclusions', async () => {
          const r = await M.getExclusions(scope);
          expectMatch(exp.exclusions, r, 'exclusions');
          checkMeta(r.meta, scope);
        });
        test('queryMeasure (every measure, and splits, filters and date ranges)', async () => {
          for (const c of exp.queryMeasure) {
            const r = await M.queryMeasure(scope, c.args);
            expectMatch(c.expected, r, `queryMeasure(${JSON.stringify(c.args)})`);
            assert.equal(r.measure.key, c.args.measure);
            checkMeta(r.meta, scope);
          }
        });
        test('compareCampaigns', async () => {
          for (const c of exp.compareCampaigns) {
            const r = await M.compareCampaigns(scope, c.args.ids, c.args.measure);
            expectMatch(c.expected, r, `compareCampaigns(${JSON.stringify(c.args)})`);
            checkMeta(r.meta, scope);
          }
        });
        test('simulateReallocation', async () => {
          for (const c of exp.simulateReallocation) {
            const r = await M.simulateReallocation(scope, c.args);
            expectMatch(c.expected, r, `simulateReallocation(${JSON.stringify(c.args)})`);
            checkMeta(r.meta, scope);
          }
        });
        test('planTargets and getAssumptions', async () => {
          for (const c of oracle.planTargets) {
            const r = await M.planTargets(scope, c.args);
            expectMatch(c.expected, r, `planTargets(${JSON.stringify(c.args)})`);
            checkMeta(r.meta, scope);
          }
          const a = await M.getAssumptions(scope);
          const got = Object.fromEntries(a.assumptions.map((x) => [x.key, x.value ?? x.valueText]));
          expectMatch(oracle.assumptions, got, 'assumptions');
          assert.equal(a.assumptions.length, Object.keys(oracle.assumptions).length, 'no assumption the oracle does not know about');
          assert.ok(a.assumptions.every((x) => ['data', 'target', 'assumption', 'benchmark'].includes(x.kind) && x.label));
          checkMeta(a.meta, scope);
        });
        test('listTasks, getAuditLog, getDataVersion carry meta', async () => {
          const t = await M.listTasks(scope);
          checkMeta(t.meta, scope);
          const l = await M.getAuditLog(scope, 5);
          checkMeta(l.meta, scope);
          assert.ok(l.entries.length >= 1 && l.entries[0].action === 'seed');
          const v = await M.getDataVersion(scope);
          checkMeta(v.meta, scope);
          assert.equal(v.dataVersion, l.entries[0].dataVersion);
          assert.equal(v.editsSinceReset, 0);
        });
      });
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Figures quoted in BUILD_SPEC.md (the contract). The literals below are the contract's, not the product's.
describe('contract figures on the Original', () => {
  const FINAL: Scope = { workspace: 'original', asOf: '2025-04-20' };
  const round = (v: number | null, dp = 0) => (v == null ? null : Math.round(v * 10 ** dp) / 10 ** dp);

  test('reference totals at 20 April 2025', async () => {
    const { funnel: f } = await M.getFunnel(FINAL);
    assert.deepEqual(
      [f.identifiedPeople, f.registrations, f.confirmed, f.cancelled, f.waitlisted, f.interested, f.verifiedAttendees, f.attendeesRegistered, f.attendeesWalkin],
      [3625, 2800, 2500, 183, 88, 29, 2050, 1925, 125],
    );
    assert.deepEqual([f.spend, f.impressions, f.clicks, f.sessions, f.regStarts, f.reportedReach], [274000, 1029015, 32070, 24645, 5548, 666297]);
  });

  test('per channel registrations / attended / spend', async () => {
    const { campaigns } = await M.getCampaignMetrics(FINAL);
    const got = Object.fromEntries(campaigns.map((c) => [c.campaignName, [c.regs, c.attended, c.spend]]));
    assert.deepEqual(got, {
      'Campus Ambassadors': [520, 390, 42000], 'Paid Social': [680, 340, 93000], 'Creator Partners': [350, 175, 59000],
      'College Partnerships': [450, 385, 31000], 'Student Referrals': [350, 275, 19000], 'Organic Search': [250, 195, 14000],
      'Community Groups': [200, 165, 16000],
    });
  });

  test('stop rule: Creator Partners and Paid Social readings, fire dates and unspent amounts; nobody else fires', async () => {
    const r = await M.getStopRule(FINAL);
    const valid = (id: string) => r.readings.filter((x) => x.campaignId === id && x.isValid).map((x) => [x.sunday, round(x.reading)]);
    assert.deepEqual(valid('C03').slice(0, 6), [['2025-02-23', 312], ['2025-03-02', 336], ['2025-03-09', 357], ['2025-03-16', 275], ['2025-03-23', 330], ['2025-03-30', 218]]);
    assert.deepEqual(valid('C02').slice(0, 8), [['2025-02-09', 275], ['2025-02-16', 144], ['2025-02-23', 160], ['2025-03-02', 148], ['2025-03-09', 178], ['2025-03-16', 210], ['2025-03-23', 265], ['2025-03-30', 319]]);
    const st = Object.fromEntries(r.status.map((s) => [s.campaignId, s]));
    assert.deepEqual([st.C03.status, st.C03.firedOn, st.C03.unspentAfterFire], ['stopped', '2025-03-02', 34600]);
    assert.deepEqual([st.C02.status, st.C02.firedOn, st.C02.unspentAfterFire], ['stopped', '2025-03-30', 6600]);
    assert.deepEqual(r.status.filter((s) => s.firedOn !== null).map((s) => s.campaignId), ['C02', 'C03']);
    assert.equal(r.totalUnspentAfterFire, 41200);
    // blueprint section 5: Campus Ambassadors Rs 274 on 2 Feb, then Rs 152
    assert.deepEqual(valid('C01').slice(0, 2), [['2025-02-02', 274], ['2025-02-09', 152]]);
  });

  test('stop rule as of 15 March 2025: Creator Partners stopped; Paid Social last reading Rs 178 (9 March), today Rs 201', async () => {
    const r = await M.getStopRule({ workspace: 'original', asOf: '2025-03-15' });
    const st = Object.fromEntries(r.status.map((s) => [s.campaignId, s]));
    assert.deepEqual([st.C03.status, st.C03.firedOn], ['stopped', '2025-03-02']);
    assert.deepEqual([st.C02.status, st.C02.lastReadingDate, round(st.C02.lastReading), round(st.C02.todayValue)], ['change', '2025-03-09', 178, 201]);
    // three weekly readings in a row over the stop line by then (23 Feb, 2 Mar, 9 Mar)
    assert.deepEqual(r.readings.filter((x) => x.campaignId === 'C03' && x.overStopLine).map((x) => x.sunday), ['2025-02-23', '2025-03-02', '2025-03-09']);
  });

  test('release test: week 4 and week 6 readings, lines, pace; both released', async () => {
    const { checkpoints: [w4, w6] } = await M.getReleaseTest(FINAL);
    assert.deepEqual([w4.checkpointWeek, round(w4.prevReading, 1), round(w4.reading, 1), w4.prevLine, w4.line, w4.cumRegs, w4.regGoal, w4.status], [4, 115.4, 105.0, 135, 123, 625, 2800, 'released']);
    assert.deepEqual([w6.checkpointWeek, round(w6.prevReading, 1), round(w6.reading, 1), w6.prevLine, w6.line, w6.cumRegs, w6.regGoal, w6.status], [6, 96.6, 88.2, 113, 103, 1174, 2800, 'released']);
    assert.deepEqual([w4.checkpointSunday, w6.checkpointSunday], ['2025-02-16', '2025-03-02']);
    // pending before the Sunday closes, known on the day
    const early = await M.getReleaseTest({ workspace: 'original', asOf: '2025-02-15' });
    assert.deepEqual(early.checkpoints.map((c) => [c.status, c.reading, c.cumRegs]), [['pending', null, null], ['pending', null, null]]);
    const mid = await M.getReleaseTest({ workspace: 'original', asOf: '2025-02-16' });
    assert.deepEqual(mid.checkpoints.map((c) => c.status), ['released', 'pending']);
  });

  test('leak ledger at 20 April 2025: 875 = 515 + 60 + 183 + 88 + 29', async () => {
    const { total: t, rows } = await M.getLeakLedger(FINAL);
    assert.deepEqual([t.notAttended, t.confirmedNeverAtGate, t.confirmedAtGate, t.cancelled, t.waitlisted, t.interested, t.otherStatus], [875, 515, 60, 183, 88, 29, 0]);
    assert.deepEqual([t.confirmedNoShow, t.gateDenied, t.gatePendingUnverified], [575, 30, 30]);
    assert.equal(t.notAttended, t.confirmedNeverAtGate + t.confirmedAtGate + t.cancelled + t.waitlisted + t.interested + t.otherStatus);
    // corrections.md item 4: all 60 gate losses are Campus Ambassadors registrants
    assert.deepEqual(rows.filter((x) => x.confirmedAtGate > 0).map((x) => [x.campaignName, x.confirmedAtGate]), [['Campus Ambassadors', 60]]);
  });

  test('target ladder: base 2,470 on Rs 3,00,000; second tranche 2,470 + extra / 155', async () => {
    const base = await M.planTargets(FINAL, {});
    assert.deepEqual([base.budgetInr, base.rungs[0].attendees, base.rungs.length, base.extraInr], [300000, 2470, 2, 0]);
    const six = await M.planTargets(FINAL, { budgetInr: 600000 });
    assert.equal(Math.round(six.rungs[2].attendees), 4405);
    assert.deepEqual(six.secondTrancheRange.map((x) => [x.costPerAddedAttendee, Math.round(x.attendees / 10) * 10]), [[144, 4550], [155, 4410], [192, 4030], [250, 3670]]);
  });

  test('two cost-per-attendee definitions: Rs 134 per verified attendee, Rs 142 per campaign-attributed attendee', async () => {
    const { funnel: f } = await M.getFunnel(FINAL);
    assert.deepEqual([round(f.costPerVerifiedAttendee), round(f.costPerAttributedAttendee)], [134, 142]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('as-of rule: no later outcome is visible in an earlier snapshot', () => {
  test('the day before the event shows no attendance anywhere', async () => {
    const scope: Scope = { workspace: 'original', asOf: '2025-04-11' };
    const { funnel } = await M.getFunnel(scope);
    assert.deepEqual([funnel.verifiedAttendees, funnel.attendeesRegistered, funnel.attendeesWalkin, funnel.personDays], [0, 0, 0, 0]);
    assert.equal(funnel.costPerVerifiedAttendee, null);
    const cm = await M.getCampaignMetrics(scope);
    assert.ok(cm.campaigns.every((c) => c.attended === 0 && c.showRate === 0 && c.costPerAttendee === null));
    const wk = await M.getWeeklyChannel(scope);
    assert.ok(wk.rows.every((r) => r.attendedToDate === 0));
    const leak = await M.getLeakLedger(scope);
    assert.equal(leak.eventStarted, false);
    assert.deepEqual([leak.total.attended, leak.total.confirmedAtGate, leak.total.gateDenied], [0, 0, 0]);
    assert.equal((await M.queryMeasure(scope, { measure: 'gate_records' })).total.value, 0);
    assert.equal((await M.queryMeasure(scope, { measure: 'verified_attendees' })).total.value, 0);
  });

  test('day 1 of the event shows day-1 attendance only', async () => {
    const d1 = (await M.getFunnel({ workspace: 'original', asOf: '2025-04-12' })).funnel;
    const d2 = (await M.getFunnel({ workspace: 'original', asOf: '2025-04-13' })).funnel;
    assert.equal(d1.personDays, d1.verifiedAttendees, 'one day attended each on day 1');
    assert.ok(d1.verifiedAttendees > 0 && d1.verifiedAttendees < d2.verifiedAttendees);
  });

  test('targets, budget and statuses are those known on the day', async () => {
    const before15 = (await M.getFunnel({ workspace: 'original', asOf: '2025-03-14' })).funnel;
    const on15 = (await M.getFunnel({ workspace: 'original', asOf: '2025-03-15' })).funnel;
    assert.deepEqual([before15.goalRegs, before15.goalVisitors, before15.budget], [2800, 1800, 240000]);
    assert.deepEqual([on15.goalRegs, on15.goalVisitors, on15.budget], [3200, 2200, 300000]);
    // a registration cancelled later still counts as it stood on the earlier day
    const pool = getPool();
    const later = await pool.query(
      `select count(distinct h.registration_id)::int n from src.registration_history h
       where h.workspace_id = 'original' and h.status = 'cancelled' and h.effective_at >= timestamptz '2025-03-03 00:00+05:30'`,
    );
    const early = (await M.getFunnel({ workspace: 'original', asOf: '2025-03-02' })).funnel;
    const final = (await M.getFunnel({ workspace: 'original', asOf: '2025-04-20' })).funnel;
    assert.ok(later.rows[0].n > 0 && early.cancelled < final.cancelled);
  });

  test('before any data: zeros and nulls, never an error', async () => {
    const scope: Scope = { workspace: 'original', asOf: '2025-01-10' };
    const { funnel } = await M.getFunnel(scope);
    assert.deepEqual([funnel.identifiedPeople, funnel.registrations, funnel.spend, funnel.goalRegs, funnel.planShowRate, funnel.projectedAttendees], [0, 0, 0, null, null, null]);
    const stop = await M.getStopRule(scope);
    assert.equal(stop.readings.length, 0);
    assert.ok(stop.status.every((s) => s.status === 'no reading' && s.todayValue === null));
    assert.ok((await M.getReleaseTest(scope)).checkpoints.every((c) => c.status === 'pending'));
    assert.equal((await M.getTargetsAndPace(scope)).inForce, null);
    await M.getWeeklyChannel(scope); await M.getLeakLedger(scope); await M.getCampaignMetrics(scope); await M.getExclusions(scope);
    await M.simulateReallocation(scope, { from: 'C02', to: 'C04', amountInr: 1000 });
  });

  test('counts never fall as the date moves forward (people, registrations, check-ins)', async () => {
    let prev = { identifiedPeople: 0, registrations: 0, verifiedAttendees: 0 };
    for (const asOf of ['2025-01-20', '2025-02-01', ...DATES, '2025-05-30']) {
      const { funnel: f } = await M.getFunnel({ workspace: 'original', asOf });
      assert.ok(f.identifiedPeople >= prev.identifiedPeople && f.registrations >= prev.registrations && f.verifiedAttendees >= prev.verifiedAttendees, asOf);
      prev = f;
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('data traps', () => {
  const FINAL: Scope = { workspace: 'original', asOf: '2025-04-20' };

  test('exclusion counts', async () => {
    const r = await M.getExclusions(FINAL);
    assert.deepEqual(Object.fromEntries(r.rows.map((x) => [x.ruleKey, x.n])), {
      dup_daily_marketing: 2, dup_reg_history: 4, dup_checkins: 20, non_external_people: 60, non_external_registrations: 40,
      checkins_denied: 50, checkins_pending_unverified: 30, checkins_admitted_verified_non_external: 40,
    });
    assert.deepEqual([r.rawRows.campaignDaily, r.rawRows.registrationHistory, r.rawRows.checkins, r.rawRows.people, r.rawRows.registrations], [483, 5911, 3390, 3685, 2840]);
  });

  test('duplicates: raw sums differ from the metric by exactly the repeated rows', async () => {
    const pool = getPool();
    const raw = (await pool.query(`select sum(impressions)::int imp, count(*)::int n, count(distinct activity_id)::int d from src.campaign_daily where workspace_id = 'original'`)).rows[0];
    const dup = (await pool.query(
      `select coalesce(sum(impressions), 0)::int imp from (select impressions, row_number() over (partition by activity_id order by row_id) rn from src.campaign_daily where workspace_id = 'original') x where rn > 1`,
    )).rows[0];
    const { funnel, meta } = await M.getFunnel(FINAL);
    assert.ok(dup.imp > 0 && raw.n - raw.d === 2);
    assert.equal(funnel.impressions, raw.imp - dup.imp);
    assert.equal(meta.rowCounts.dailyRows, raw.d);
    // the same person admitted on both days, or scanned twice, is one attendee
    const adm = (await pool.query(
      `select count(*)::int rows_, count(distinct event_id)::int events, count(distinct person_id)::int people from src.checkins c
       where workspace_id = 'original' and result = 'admitted' and verification = 'verified'
         and exists (select 1 from src.people p where p.workspace_id = 'original' and p.person_id = c.person_id and p.person_type = 'external')`,
    )).rows[0];
    assert.ok(adm.rows_ > adm.events && adm.events > adm.people);
    assert.equal(funnel.verifiedAttendees, adm.people);
  });

  test('internal, staff and test people are in no count', async () => {
    const pool = getPool();
    const raw = (await pool.query(
      `select (select count(distinct person_id)::int from src.people where workspace_id = 'original') people,
              (select count(distinct registration_id)::int from src.registrations where workspace_id = 'original') regs,
              (select count(distinct person_id)::int from src.checkins where workspace_id = 'original' and result = 'admitted' and verification = 'verified') admitted`,
    )).rows[0];
    const { funnel } = await M.getFunnel(FINAL);
    assert.deepEqual([raw.people - funnel.identifiedPeople, raw.regs - funnel.registrations, raw.admitted - funnel.verifiedAttendees], [60, 40, 40]);
    const src = await M.queryMeasure(FINAL, { measure: 'identified_people', dimension: 'first_touch_source' });
    assert.deepEqual(src.rows.map((r) => [r.key, r.value]), [['campaign', 3500], ['walk_in', 125]]);
  });

  test('denied and unverified check-ins are not attendance', async () => {
    const gate = await M.queryMeasure(FINAL, { measure: 'gate_records', dimension: 'result' });
    const by = Object.fromEntries(gate.rows.map((r) => [r.key, r.value]));
    assert.deepEqual([by.denied, by.pending], [50, 30]);
    const pool = getPool();
    const lost = (await pool.query(
      `select count(distinct person_id)::int n from src.checkins c where workspace_id = 'original' and not (result = 'admitted' and verification = 'verified')
         and not exists (select 1 from src.checkins o where o.workspace_id = 'original' and o.person_id = c.person_id and o.result = 'admitted' and o.verification = 'verified')`,
    )).rows[0].n;
    const { funnel } = await M.getFunnel(FINAL);
    const everAtGate = (await pool.query(
      `select count(distinct c.person_id)::int n from src.checkins c join src.people p on p.workspace_id = c.workspace_id and p.person_id = c.person_id
       where c.workspace_id = 'original' and p.person_type = 'external'`,
    )).rows[0].n;
    assert.ok(lost > 0);
    assert.equal(funnel.verifiedAttendees, everAtGate - lost);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('argument validation', () => {
  const S: Scope = { workspace: 'original', asOf: '2025-04-20' };
  const rejects = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => e.name === 'ValidationError' && re.test(e.message));

  test('scope', async () => {
    await rejects(M.getFunnel({ workspace: 'sandbox' as Workspace, asOf: '2025-04-20' }), /Unknown data copy/);
    await rejects(M.getFunnel({ workspace: 'live', asOf: '2025-02-30' }), /not a date/);
    await rejects(M.getFunnel({ workspace: 'live', asOf: "2025-04-20'; drop table src.people; --" }), /not a date/);
  });
  test('queryMeasure whitelists', async () => {
    await rejects(M.queryMeasure(S, { measure: 'revenue' }), /Unknown measure/);
    await rejects(M.queryMeasure(S, { measure: 'spend', dimension: 'college' as M.Dimension }), /Unknown dimension/);
    await rejects(M.queryMeasure(S, { measure: 'spend', dimension: 'status' }), /cannot be split/);
    await rejects(M.queryMeasure(S, { measure: 'spend', filters: { status: 'confirmed' } }), /cannot be filtered/);
    await rejects(M.queryMeasure(S, { measure: 'registrations', filters: { status: 'maybe' } }), /not a known status/);
    await rejects(M.queryMeasure(S, { measure: 'registrations', filters: { campaignId: 'C99' } }), /Unknown campaign/);
    await rejects(M.queryMeasure(S, { measure: 'registrations', filters: { college: 'IITM' } as M.MeasureFilters }), /Unknown filter/);
    await rejects(M.queryMeasure(S, { measure: 'registrations', from: '2025-13-01' }), /not a date/);
    await rejects(M.queryMeasure(S, { measure: 'registrations', from: '2025-03-02', to: '2025-03-01' }), /after/);
    await rejects(M.compareCampaigns(S, [], 'spend'), /one or more/);
    await rejects(M.compareCampaigns(S, ['C01', 'C02'], 'cost_per_verified_attendee'), /cannot be compared/);
    await rejects(M.simulateReallocation(S, { from: 'C02', to: 'C02', amountInr: 100 }), /same campaign/);
    await rejects(M.simulateReallocation(S, { from: 'C02', to: 'C04', amountInr: -5 }), /amountInr/);
    await rejects(M.planTargets(S, { budgetInr: Number.NaN }), /budgetInr/);
    await rejects(M.getAuditLog(S, 0), /limit/);
    await rejects(M.getCampaignMetrics(S, 'Nope'), /Unknown campaign/);
  });
  test('METRIC_CATALOG describes every measure', () => {
    const keys = Object.keys(M.METRIC_CATALOG);
    assert.ok(keys.length >= 30);
    for (const m of Object.values(M.METRIC_CATALOG)) {
      assert.ok(m.key && m.label && m.formula && ['data', 'target', 'assumption'].includes(m.kind) && m.dimensions.includes('none'));
    }
    assert.deepEqual(keys.slice().sort(), Object.keys(oracle.snapshots[DATES[0]].queryMeasure.reduce((a: Record<string, true>, c: { args: { measure: string } }) => ({ ...a, [c.args.measure]: true }), {})).sort(), 'the oracle covers every measure in the catalog');
  });
});
