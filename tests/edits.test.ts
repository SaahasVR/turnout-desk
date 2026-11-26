// Edits: validated writes to the Working copy, audit log, data version, reset, reopen; plus the as-of rule and the
// data traps exercised by changing the Working copy.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { useTestDatabase } from './helpers.ts';
import { closePool, getPool } from '../lib/db.ts';
import type { Scope } from '../lib/db.ts';
import * as M from '../lib/metrics.ts';
import * as E from '../lib/edits.ts';
import { runSetup } from '../scripts/db-setup.mjs';

const FINAL = '2025-04-20';
const live = (asOf = FINAL): Scope => ({ workspace: 'live', asOf });
const orig = (asOf = FINAL): Scope => ({ workspace: 'original', asOf });
const rejects = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => e.name === 'ValidationError' && re.test(e.message));
/** Everything a function returned except the parts that are expected to differ between copies or over time. */
const strip = <T extends { meta: M.Meta }>(r: T) => ({ ...r, meta: { ...r.meta, workspace: null, dataVersion: null, filters: null } });

async function snapshot(scope: Scope) {
  return {
    funnel: strip(await M.getFunnel(scope)), targets: strip(await M.getTargetsAndPace(scope)), campaigns: strip(await M.getCampaignMetrics(scope)),
    weekly: strip(await M.getWeeklyChannel(scope)), stop: strip(await M.getStopRule(scope)), release: strip(await M.getReleaseTest(scope)),
    leak: strip(await M.getLeakLedger(scope)), exclusions: strip(await M.getExclusions(scope)), assumptions: strip(await M.getAssumptions(scope)),
    plan: strip(await M.planTargets(scope)), list: strip(await M.listCampaigns(scope)),
  };
}

let url = '';
before(async () => {
  url = await useTestDatabase();
  await E.resetLive({ actor: 'test' });
});
after(async () => {
  await E.resetLive({ actor: 'test' });
  await closePool();
});

describe('editing a spend row in the Working copy', () => {
  test('live numbers change, the Original does not, the version goes up by one and an audit row is written', async () => {
    const v0 = (await M.getDataVersion()).dataVersion;
    const before = await M.getFunnel(live());
    const stopBefore = await M.getStopRule(live(), 'C06');
    const r = await E.updateDailyRow({ activityId: 'AD-C06-0120', changes: { marketingSpendInr: 11400 }, actor: 'test' });
    assert.equal(r.dataVersion, v0 + 1);
    assert.deepEqual([r.before.marketingSpendInr, r.after.marketingSpendInr, r.entity, r.entityId], [1400, 11400, 'daily_row', 'AD-C06-0120']);

    const afterLive = await M.getFunnel(live());
    const afterOrig = await M.getFunnel(orig());
    assert.equal(afterLive.funnel.spend, before.funnel.spend + 10000);
    assert.equal(afterLive.funnel.spend, 284000);
    assert.equal(afterOrig.funnel.spend, 274000);
    assert.equal(afterLive.meta.dataVersion, v0 + 1);
    assert.equal(afterOrig.meta.dataVersion, v0 + 1, 'the version is one counter; the Original numbers do not move with it');
    assert.ok(afterLive.funnel.costPerRegistration! > afterOrig.funnel.costPerRegistration!);

    // the change reaches every function that uses spend
    const cm = await M.getCampaignMetrics(live(), 'C06');
    assert.equal(cm.campaigns[0].spend, 24000);
    assert.equal((await M.queryMeasure(live(), { measure: 'spend', filters: { campaignId: 'C06' } })).total.value, 24000);
    assert.equal((await M.getWeeklyChannel(live(), 'C06')).rows.find((w) => w.weekStart === '2025-01-20')!.spend, (await M.getWeeklyChannel(orig(), 'C06')).rows.find((w) => w.weekStart === '2025-01-20')!.spend + 10000);
    const stopAfter = await M.getStopRule(live(), 'C06');
    const first = (s: M.StopRuleResult) => s.readings.find((x) => x.sunday === '2025-01-26')!.spend;
    assert.equal(first(stopAfter), first(stopBefore) + 10000);
    // week-3 and week-4 pooled release readings include 20 January, so they rise in the Working copy only
    const relLive = (await M.getReleaseTest(live())).checkpoints[0];
    const relOrig = (await M.getReleaseTest(orig())).checkpoints[0];
    assert.ok(relLive.prevReading! > relOrig.prevReading! && relLive.reading! > relOrig.reading!);

    const log = await M.getAuditLog(live(), 1);
    const e = log.entries[0];
    assert.deepEqual([e.id, e.actor, e.action, e.entity, e.entityId, e.dataVersion], [r.auditId, 'test', 'update', 'daily_row', 'AD-C06-0120', v0 + 1]);
    assert.equal((e.before as E.DailyRow).marketingSpendInr, 1400);
    assert.equal((e.after as E.DailyRow).marketingSpendInr, 11400);
    const dv = await M.getDataVersion();
    assert.deepEqual([dv.dataVersion, dv.editsSinceReset], [v0 + 1, 1]);
    assert.ok(dv.lastEditAt !== null);

    // the raw Original row is untouched
    const raw = await getPool().query(`select workspace_id, marketing_spend_inr from src.campaign_daily where activity_id = 'AD-C06-0120' order by workspace_id`);
    assert.deepEqual(raw.rows, [{ workspace_id: 'live', marketing_spend_inr: 11400 }, { workspace_id: 'original', marketing_spend_inr: 1400 }]);
  });

  test('a repeated (import-retry) row stays an exact repeat after an edit', async () => {
    await E.updateDailyRow({ activityId: 'AD-C01-0228', changes: { impressions: 2000, clicks: 60 } });
    const rows = await getPool().query(`select impressions, clicks from src.campaign_daily where workspace_id = 'live' and activity_id = 'AD-C01-0228'`);
    assert.deepEqual(rows.rows, [{ impressions: 2000, clicks: 60 }, { impressions: 2000, clicks: 60 }]);
    assert.equal((await M.getFunnel(live())).funnel.impressions, (await M.getFunnel(orig())).funnel.impressions + 580);
  });

  test('invalid edits are refused and change nothing', async () => {
    const v = (await M.getDataVersion()).dataVersion;
    await rejects(E.updateDailyRow({ activityId: 'AD-NOPE', changes: { clicks: 1 } }), /No daily marketing row/);
    await rejects(E.updateDailyRow({ activityId: 'AD-C06-0120', changes: { clicks: 1.5 } }), /whole number/);
    await rejects(E.updateDailyRow({ activityId: 'AD-C06-0120', changes: { impressions: -1 } }), /between/);
    await rejects(E.updateDailyRow({ activityId: 'AD-C06-0120', changes: {} }), /Nothing to change/);
    await rejects(E.updateDailyRow({ activityId: 'AD-C06-0120', changes: { campaignId: 'C01' } as unknown as Partial<E.DailyRowValues> }), /cannot be edited/);
    await rejects(E.updateDailyRow({ activityId: 'AD-C06-0120', changes: { clicks: 999999 } }), /clicks cannot be more than impressions/);
    await rejects(E.updateDailyRow({ activityId: 'AD-C06-0120', changes: { marketingSpendInr: '5000' as unknown as number } }), /whole number/);
    await rejects(E.updateTarget({ targetVersion: 'Nope', changes: { registrationGoal: 10 } }), /No targets version/);
    await rejects(E.updateTarget({ targetVersion: 'Attendee launch plan', changes: { registrationGoal: 0 } }), /between/);
    await rejects(E.updateCampaignMeta({ campaignId: 'C01', changes: { status: 'gone' as never } }), /must be one of/);
    await rejects(E.updateCampaignMeta({ campaignId: 'C77', changes: { notes: 'x' } }), /Unknown campaign/);
    await rejects(E.updateAssumption({ key: 'nope', value: 1 }), /Unknown assumption/);
    await rejects(E.updateAssumption({ key: 'stop_line', value: 100 }), /above the scale line/);
    await rejects(E.updateAssumption({ key: 'pace_wk4', value: 22 }), /share/);
    await rejects(E.updateAssumption({ key: 'season_start', valueText: 'spring' }), /date/);
    await rejects(E.updateAssumption({ key: 'release_excluded_campaigns', valueText: 'C02,C99' }), /not a campaign id/);
    await rejects(E.createTask({ title: '   ' }), /title is needed/);
    await rejects(E.createTask({ title: 'x', dueDate: 'tomorrow' }), /date/);
    await rejects(E.updateTask({ id: 999999, changes: { status: 'done' } }), /No task/);
    assert.equal((await M.getDataVersion()).dataVersion, v, 'no version bump for refused edits');
  });

  test('the Original is locked at the database level too', async () => {
    const pool = getPool();
    await assert.rejects(pool.query(`update src.campaign_daily set marketing_spend_inr = 0 where workspace_id = 'original' and activity_id = 'AD-C06-0120'`), /locked/);
    await assert.rejects(pool.query(`delete from src.people where workspace_id = 'original' and person_id = 'E0001'`), /locked/);
    await assert.rejects(pool.query(`insert into src.targets (workspace_id, target_version) values ('original', 'x')`), /locked/);
    await assert.rejects(pool.query(`update src.targets set workspace_id = 'original' where workspace_id = 'live'`), /locked/);
  });
});

describe('targets, campaign fields, assumptions', () => {
  test('updateTarget changes goals, pace and the planned show-up rate in the Working copy only', async () => {
    await E.resetLive();
    const r = await E.updateTarget({ targetVersion: 'Attendee revised plan', changes: { uniqueExternalVisitorsGoal: 2600, marketingBudgetInr: 320000 } });
    assert.deepEqual([r.before.uniqueExternalVisitorsGoal, r.after.uniqueExternalVisitorsGoal, r.after.marketingBudgetInr], [2200, 2600, 320000]);
    const l = await M.getTargetsAndPace(live());
    const o = await M.getTargetsAndPace(orig());
    assert.deepEqual([l.inForce!.goalVisitors, l.inForce!.planShowRate, l.budget.budgetInr, l.budget.remainingInr], [2600, 2600 / 3200, 320000, 320000 - l.budget.spendInr]);
    assert.deepEqual([o.inForce!.goalVisitors, o.inForce!.planShowRate, o.budget.budgetInr], [2200, 0.6875, 300000]);
    assert.equal(l.projection.projectedAttendees, 2800 * (2600 / 3200));
    // earlier snapshots keep the earlier version; the release test (per registration) does not move with the show rate
    assert.equal((await M.getTargetsAndPace(live('2025-03-14'))).inForce!.goalVisitors, 1800);
    assert.deepEqual((await M.getReleaseTest(live())).checkpoints.map((c) => c.status), ['released', 'released']);
    // raising the launch registration goal makes the pace condition fail (625 < 22% of 3,600 = 792)
    await E.updateTarget({ targetVersion: 'Attendee launch plan', changes: { registrationGoal: 3600 } });
    const w4 = (await M.getReleaseTest(live())).checkpoints[0];
    assert.deepEqual([w4.cumRegs, w4.regGoal, w4.paceNeededRegs, w4.paceOk, w4.costOk, w4.status], [625, 3600, 792, false, true, 'not released']);
    assert.equal((await M.getReleaseTest(orig())).checkpoints[0].status, 'released');
  });

  test('updateCampaignMeta', async () => {
    const r = await E.updateCampaignMeta({ campaignId: 'Creator Partners', changes: { status: 'paused', decisionTag: 'stop', plannedBudgetInr: 15000, owner: 'Asha', notes: 'Stopped on 2 March' } });
    assert.deepEqual([r.entityId, r.before!.status, r.before!.owner, r.after.status, r.after.plannedBudgetInr], ['C03', 'active', 'Nisha Rao', 'paused', 15000]);
    const l = (await M.listCampaigns(live())).campaigns.find((c) => c.campaignId === 'C03')!;
    const o = (await M.listCampaigns(orig())).campaigns.find((c) => c.campaignId === 'C03')!;
    assert.deepEqual([l.status, l.decisionTag, l.plannedBudgetInr, l.owner, l.notes, l.sourceOwner], ['paused', 'stop', 15000, 'Asha', 'Stopped on 2 March', 'Nisha Rao']);
    assert.deepEqual([o.status, o.decisionTag, o.plannedBudgetInr, o.owner, o.notes], ['active', 'none', null, 'Nisha Rao', null]);
    assert.equal((await M.getCampaignMetrics(live(), 'C03')).campaigns[0].decisionTag, 'stop');
  });

  test('updateAssumption moves the stop rule, the release test and the plan in the Working copy only', async () => {
    const r = await E.updateAssumption({ key: 'stop_line', value: 300 });
    assert.deepEqual([r.before.value, r.after.value], [250, 300]);
    const l = await M.getStopRule(live());
    const o = await M.getStopRule(orig());
    const fired = (s: M.StopRuleResult) => Object.fromEntries(s.status.filter((x) => x.firedOn).map((x) => [x.campaignId, x.firedOn]));
    assert.deepEqual(fired(o), { C02: '2025-03-30', C03: '2025-03-02' });
    assert.deepEqual(fired(l), { C03: '2025-03-02' }, 'Paid Social has only one reading over Rs 300');
    assert.deepEqual([l.lines.stopLine, o.lines.stopLine], [300, 250]);
    const a = (await M.getAssumptions(live())).assumptions.find((x) => x.key === 'stop_line')!;
    assert.deepEqual([a.value, a.defaultValue, a.isEdited], [300, 250, true]);
    assert.equal((await M.getAssumptions(orig())).assumptions.find((x) => x.key === 'stop_line')!.isEdited, false);

    await E.updateAssumption({ key: 'release_line_wk4', value: 100 });
    assert.deepEqual((await M.getReleaseTest(live())).checkpoints.map((c) => c.costOk), [false, true]);
    await E.updateAssumption({ key: 'plan_budget_inr', value: 600000 });
    assert.equal(Math.round((await M.planTargets(live())).rungs[2].attendees), 4405);
    assert.equal((await M.planTargets(orig())).rungs.length, 2);
    await E.updateAssumption({ key: 'release_excluded_campaigns', valueText: 'C02' });
    assert.deepEqual((await M.getReleaseTest(live())).excludedChannels.map((c) => c.campaignId), ['C02']);
    await E.updateAssumption({ key: 'min_window_regs', value: 150 });
    assert.equal((await M.getStopRule(live(), 'C03')).readings.filter((x) => x.isValid).every((x) => x.regs >= 150), true);
  });
});

describe('tasks', () => {
  test('create, update, list, filter; each write is audited and versioned', async () => {
    const v0 = (await M.getDataVersion()).dataVersion;
    const evidence = { tool: 'getStopRule', asOf: '2025-03-15', dataVersion: v0, facts: { status: 'stopped', firedOn: '2025-03-02' } };
    const a = await E.createTask({ title: 'Pause Creator Partners spend', owner: 'Nisha Rao', dueDate: '2025-03-17', campaignId: 'C03', source: 'usher', evidence, actor: 'usher-confirmed' });
    const b = await E.createTask({ title: 'Call college clubs' });
    assert.deepEqual([a.dataVersion, b.dataVersion], [v0 + 1, v0 + 2]);
    assert.deepEqual([a.after.status, a.after.source, a.after.campaignName, a.after.dueDate, b.after.status, b.after.source, b.after.owner], ['todo', 'usher', 'Creator Partners', '2025-03-17', 'todo', 'manual', null]);
    assert.deepEqual(a.after.evidence, evidence);
    const u = await E.updateTask({ id: b.after.id, changes: { status: 'doing', owner: 'Meera Iyer', campaignId: 'college partnerships', dueDate: '2025-03-20' } });
    assert.deepEqual([u.before.status, u.after.status, u.after.owner, u.after.campaignId], ['todo', 'doing', 'Meera Iyer', 'C04']);
    const all = await M.listTasks(live());
    assert.ok(all.tasks.length >= 2);
    const mine = await M.listTasks(live(), { campaignId: 'C03', source: 'usher' });
    assert.ok(mine.tasks.some((t) => t.id === a.after.id) && mine.tasks.every((t) => t.campaignId === 'C03' && t.source === 'usher'));
    assert.equal((await M.listTasks(orig(), { status: ['doing'], owner: 'meera iyer' })).tasks.some((t) => t.id === b.after.id), true);
    assert.equal((await M.listTasks(live(), { dueBy: '2025-03-17' })).tasks.some((t) => t.id === b.after.id), false);
    const log = await M.getAuditLog(live(), 3);
    assert.deepEqual(log.entries.map((e) => [e.action, e.entity, e.actor]), [['update', 'task', 'visitor'], ['create', 'task', 'visitor'], ['create', 'task', 'usher-confirmed']]);
  });
});

describe('reopening a stopped channel', () => {
  test('reopenChannel un-latches the channel from that date on; earlier snapshots and the Original stay stopped', async () => {
    await E.resetLive();
    const st = async (scope: Scope) => (await M.getStopRule(scope, 'C03')).status[0];
    const b = await st(live('2025-03-15'));
    assert.deepEqual([b.status, b.latched, b.firedOn], ['stopped', true, '2025-03-02']);
    await rejects(E.reopenChannel({ campaignId: 'C04', asOf: '2025-03-15' }), /not stopped/);
    await rejects(E.reopenChannel({ campaignId: 'C03', asOf: '2025-02-20' }), /not stopped/);

    const v0 = (await M.getDataVersion()).dataVersion;
    const r = await E.reopenChannel({ campaignId: 'C03', asOf: '2025-03-15', reason: 'New creative from 16 March', actor: 'test' });
    assert.equal(r.dataVersion, v0 + 1);
    assert.deepEqual([r.before.status, r.before.latched, r.after.latched, r.after.reopenedOn, r.after.firedOn], ['stopped', true, false, '2025-03-15', null]);

    const a = await st(live('2025-03-15'));
    assert.deepEqual([a.status, a.latched, a.firedOn, a.firstFiredOn, a.reopenedOn, a.lastReadingDate], ['stop', false, null, '2025-03-02', '2025-03-15', '2025-03-09']);
    assert.equal(a.unspentAfterFire, null);
    // one reading over the line after reopening is not enough; two in a row (16 and 23 March) stop it again
    assert.deepEqual([(await st(live('2025-03-16'))).status, (await st(live('2025-03-22'))).latched], ['stop', false]);
    const again = await st(live('2025-03-30'));
    assert.deepEqual([again.status, again.firedOn, again.firstFiredOn], ['stopped', '2025-03-23', '2025-03-02']);
    // a snapshot before the reopening date still shows the stop; so does the Original at any date
    assert.deepEqual([(await st(live('2025-03-10'))).status, (await st(orig('2025-03-15'))).status, (await st(orig())).firedOn], ['stopped', 'stopped', '2025-03-02']);
    const e = (await M.getAuditLog(live(), 1)).entries[0];
    assert.deepEqual([e.action, e.entity, e.entityId], ['reopen', 'channel_reopen', 'C03']);

    // reopen again after the second stop: nothing later is over the line twice, so it stays open with the band of the last reading
    await E.reopenChannel({ campaignId: 'C03', asOf: '2025-03-30' });
    const end = await st(live());
    assert.deepEqual([end.status, end.latched, end.reopenedOn], ['scale', false, '2025-03-30']);
  });
});

describe('as-of rule under edits', () => {
  test('changing rows dated after a snapshot does not change that snapshot', async () => {
    const asOf = '2025-03-02';
    const b = await snapshot(live(asOf));
    const pool = getPool();
    await E.updateDailyRow({ activityId: 'AD-C06-0320', changes: { marketingSpendInr: 90000, impressions: 50000, landingPageSessions: 900, registrationStarts: 500 } });
    await E.updateTarget({ targetVersion: 'Attendee revised plan', changes: { registrationGoal: 9000, identifiedExternalPeopleGoal: 9999 } }); // effective 15 March
    // later outcomes written straight into the Working copy: a cancellation, a registration, a check-in, a person, an interaction
    await pool.query(`insert into src.registration_history (workspace_id, effective_at, status, history_id, registration_id, person_id, campaign_id) values ('live', '2025-03-03T00:00:00+05:30', 'cancelled', 'RH-TEST-1', 'R0003', 'E0003', 'C01')`);
    await pool.query(`insert into src.people (workspace_id, person_type, first_seen_at, first_touch_source, person_id, first_campaign_id) values ('live', 'external', '2025-03-03T00:00:00+05:30', 'campaign', 'E-TEST-1', 'C04')`);
    await pool.query(`insert into src.registrations (workspace_id, registered_at, registration_id, person_id, campaign_id) values ('live', '2025-03-03T00:00:00+05:30', 'R-TEST-1', 'E-TEST-1', 'C04')`);
    await pool.query(`insert into src.checkins (workspace_id, occurred_at, result, verification, source, event_id, person_id, registration_id, campaign_id) values ('live', '2025-03-03T00:00:00+05:30', 'admitted', 'verified', 'manual', 'CHK-TEST-1', 'E0003', 'R0003', 'C01')`);
    await pool.query(`insert into src.interactions (workspace_id, occurred_at, event_type, interaction_id, person_id, campaign_id) values ('live', '2025-03-03T00:00:00+05:30', 'brochure_download', 'LI-TEST-1', 'E0001', 'C01')`);
    const a = await snapshot(live(asOf));
    // exclusions.rawRows is the size of the raw tables (all dates, by definition), so it is the one part left out here
    const asOfOnly = (x: typeof b) => ({ ...x, exclusions: { ...x.exclusions, rawRows: null } });
    assert.deepEqual(asOfOnly(a), asOfOnly(b), 'the 2 March snapshot is identical');
    assert.notDeepEqual(a.exclusions.rawRows, b.exclusions.rawRows);
    // ...and they are visible from the first moment of 3 March (the end-of-day boundary is Asia/Kolkata midnight)
    const next = await M.getFunnel(live('2025-03-03'));
    const nextOrig = await M.getFunnel(orig('2025-03-03'));
    assert.deepEqual(
      [next.funnel.identifiedPeople - nextOrig.funnel.identifiedPeople, next.funnel.registrations - nextOrig.funnel.registrations, next.funnel.verifiedAttendees - nextOrig.funnel.verifiedAttendees, next.funnel.cancelled - nextOrig.funnel.cancelled],
      [1, 1, 1, 1],
    );
    await pool.query(`delete from src.registration_history where workspace_id = 'live' and history_id = 'RH-TEST-1'`);
    await pool.query(`delete from src.people where workspace_id = 'live' and person_id = 'E-TEST-1'`);
    await pool.query(`delete from src.registrations where workspace_id = 'live' and registration_id = 'R-TEST-1'`);
    await pool.query(`delete from src.checkins where workspace_id = 'live' and event_id = 'CHK-TEST-1'`);
    await pool.query(`delete from src.interactions where workspace_id = 'live' and interaction_id = 'LI-TEST-1'`);
  });

  test('the one hindsight field is labelled: "unspent after the stop" counts spend dated after the as-of date', async () => {
    await E.resetLive();
    const b = (await M.getStopRule(live('2025-03-15'), 'C03')).status[0];
    const later = (await getPool().query(`select activity_id from src.campaign_daily where workspace_id = 'live' and campaign_id = 'C03' and activity_date > '2025-03-15' and marketing_spend_inr > 0 order by activity_date limit 1`)).rows[0];
    await E.updateDailyRow({ activityId: later.activity_id, changes: { marketingSpendInr: 0 } });
    const a = (await M.getStopRule(live('2025-03-15'), 'C03')).status[0];
    const o = (await M.getStopRule(orig('2025-03-15'), 'C03')).status[0];
    assert.ok(a.unspentAfterFire! < b.unspentAfterFire!, 'the hindsight figure moves with later rows');
    assert.equal(a.spentAfterFireToAsOf, b.spentAfterFireToAsOf, 'the as-of figure does not');
    assert.equal(o.unspentAfterFire, 34600);
    assert.ok(o.spentAfterFireToAsOf! < o.unspentAfterFire!);
    assert.deepEqual({ ...a, unspentAfterFire: null }, { ...b, unspentAfterFire: null });
  });
});

describe('data traps injected into the Working copy', () => {
  test('repeated rows, non-external people, denied and unverified check-ins change no metric', async () => {
    await E.resetLive();
    const b = await snapshot(live());
    const pool = getPool();
    // import retry: repeat every February ledger row, 200 registrations with their history, and every day-1 check-in
    await pool.query(`insert into src.campaign_daily (workspace_id, campaign_name, owner_name, activity_date, impressions, clicks, reported_reach, landing_page_sessions, registration_starts, marketing_spend_inr, platform, activity_id, campaign_id, owner_id)
      select 'live', campaign_name, owner_name, activity_date, impressions, clicks, reported_reach, landing_page_sessions, registration_starts, marketing_spend_inr, platform, activity_id, campaign_id, owner_id
      from src.campaign_daily where workspace_id = 'original' and activity_date between '2025-02-01' and '2025-02-28'`);
    await pool.query(`insert into src.registrations (workspace_id, person_name, campaign_name, owner_name, registered_at, registration_id, person_id, campaign_id, owner_id)
      select 'live', person_name, campaign_name, owner_name, registered_at, registration_id, person_id, campaign_id, owner_id from src.registrations where workspace_id = 'original' order by row_id limit 200`);
    await pool.query(`insert into src.registration_history (workspace_id, person_name, campaign_name, owner_name, effective_at, status, history_id, registration_id, person_id, campaign_id, owner_id)
      select 'live', person_name, campaign_name, owner_name, effective_at, status, history_id, registration_id, person_id, campaign_id, owner_id from src.registration_history where workspace_id = 'original' order by row_id limit 500`);
    await pool.query(`insert into src.checkins (workspace_id, person_name, campaign_name, owner_name, occurred_at, result, verification, source, event_id, person_id, registration_id, campaign_id, owner_id)
      select 'live', person_name, campaign_name, owner_name, occurred_at, result, verification, source, event_id, person_id, registration_id, campaign_id, owner_id from src.checkins where workspace_id = 'original' and occurred_at < '2025-04-13T00:00:00+05:30'`);
    await pool.query(`insert into src.people (workspace_id, person_name, person_type, first_seen_at, first_touch_source, first_campaign_name, owner_name, person_id, first_campaign_id, owner_id)
      select 'live', person_name, person_type, first_seen_at, first_touch_source, first_campaign_name, owner_name, person_id, first_campaign_id, owner_id from src.people where workspace_id = 'original' order by row_id limit 300`);
    await pool.query(`insert into src.interactions (workspace_id, person_name, campaign_name, owner_name, occurred_at, event_type, detail, interaction_id, person_id, campaign_id, owner_id)
      select 'live', person_name, campaign_name, owner_name, occurred_at, event_type, detail, interaction_id, person_id, campaign_id, owner_id from src.interactions where workspace_id = 'original' and event_type = 'brochure_download'`);
    // staff, test and internal people who register and are admitted
    for (const [i, type] of ['staff', 'test', 'internal'].entries()) {
      await pool.query(`insert into src.people (workspace_id, person_type, first_seen_at, first_touch_source, person_id, first_campaign_id) values ('live', $1, '2025-02-01T09:00:00+05:30', 'campaign', $2, 'C02')`, [type, `X-TRAP-${i}`]);
      await pool.query(`insert into src.registrations (workspace_id, registered_at, registration_id, person_id, campaign_id) values ('live', '2025-02-02T10:00:00+05:30', $1, $2, 'C02')`, [`R-TRAP-${i}`, `X-TRAP-${i}`]);
      await pool.query(`insert into src.registration_history (workspace_id, effective_at, status, history_id, registration_id, person_id, campaign_id) values ('live', '2025-02-02T10:00:00+05:30', 'confirmed', $1, $2, $3, 'C02')`, [`RH-TRAP-${i}`, `R-TRAP-${i}`, `X-TRAP-${i}`]);
      await pool.query(`insert into src.checkins (workspace_id, occurred_at, result, verification, source, event_id, person_id, registration_id, campaign_id) values ('live', '2025-04-12T11:00:00+05:30', 'admitted', 'verified', 'scanner', $1, $2, $3, 'C02')`, [`CHK-TRAP-${i}`, `X-TRAP-${i}`, `R-TRAP-${i}`]);
    }
    const a = await snapshot(live());
    // the exclusions report (what the rules removed) is the one thing that should differ
    assert.notDeepEqual(a.exclusions.rows, b.exclusions.rows);
    assert.deepEqual({ ...a, exclusions: null }, { ...b, exclusions: null });
    const ex = Object.fromEntries(a.exclusions.rows.map((x) => [x.ruleKey, x.n]));
    assert.equal(ex.non_external_people, 63);
    assert.equal(ex.non_external_registrations, 43);
    assert.equal(ex.checkins_admitted_verified_non_external, 43);
    assert.ok(ex.dup_daily_marketing > 2 && ex.dup_reg_history > 4 && ex.dup_checkins > 20);

    // an external registrant who is only ever denied or left unverified at the gate is not an attendee
    const person = (await pool.query(
      `select r.person_id, r.registration_id, r.campaign_id from src.registrations r
       join src.people p on p.workspace_id = r.workspace_id and p.person_id = r.person_id and p.person_type = 'external'
       where r.workspace_id = 'live' and r.campaign_id = 'C04'
         and not exists (select 1 from src.checkins c where c.workspace_id = 'live' and c.person_id = r.person_id)
         and (select status from src.registration_history h where h.workspace_id = 'live' and h.registration_id = r.registration_id order by effective_at desc limit 1) = 'confirmed'
       order by r.registration_id limit 2`,
    )).rows;
    assert.equal(person.length, 2);
    await pool.query(`insert into src.checkins (workspace_id, occurred_at, result, verification, source, event_id, person_id, registration_id, campaign_id) values ('live', '2025-04-12T12:00:00+05:30', 'denied', 'verified', 'scanner', 'CHK-TRAP-D', $1, $2, 'C04')`, [person[0].person_id, person[0].registration_id]);
    await pool.query(`insert into src.checkins (workspace_id, occurred_at, result, verification, source, event_id, person_id, registration_id, campaign_id) values ('live', '2025-04-12T12:00:00+05:30', 'admitted', 'unverified', 'manual', 'CHK-TRAP-U', $1, $2, 'C04')`, [person[1].person_id, person[1].registration_id]);
    const c = await snapshot(live());
    assert.deepEqual(c.funnel.funnel, b.funnel.funnel, 'no change to any funnel number');
    assert.deepEqual(c.campaigns.campaigns, b.campaigns.campaigns);
    const row = (s: typeof b) => s.leak.rows.find((x) => x.campaignId === 'C04')!;
    assert.deepEqual(
      [row(c).confirmedAtGate - row(b).confirmedAtGate, row(c).gateDenied - row(b).gateDenied, row(c).gatePendingUnverified - row(b).gatePendingUnverified, row(c).confirmedNeverAtGate - row(b).confirmedNeverAtGate, row(c).notAttended - row(b).notAttended],
      [2, 1, 1, -2, 0],
    );
  });
});

describe('reset and setup', () => {
  test('running db-setup again keeps Working-copy edits, tasks and the audit log, and rebuilds the views', async () => {
    await E.updateDailyRow({ activityId: 'AD-C06-0121', changes: { marketingSpendInr: 777 } });
    const pool = getPool();
    const b = (await pool.query(`select (select count(*)::int from app.tasks) tasks, (select count(*)::int from app.audit_log) audit, (select value::int from app.meta where key = 'data_version') v, (select count(*)::int from src.checkins) checkins`)).rows[0];
    const s = await runSetup({ connectionString: url, log: () => {} });
    assert.equal(s.reseeded, false);
    const a = (await pool.query(`select (select count(*)::int from app.tasks) tasks, (select count(*)::int from app.audit_log) audit, (select value::int from app.meta where key = 'data_version') v, (select count(*)::int from src.checkins) checkins`)).rows[0];
    assert.deepEqual(a, b);
    assert.equal((await M.queryMeasure(live('2025-01-21'), { measure: 'spend', filters: { campaignId: 'C06' }, from: '2025-01-21' })).total.value, 777);
  });

  test('resetLive restores the Working copy to the Original; tasks and the audit log survive', async () => {
    await E.updateAssumption({ key: 'scale_line', value: 99 });
    await E.updateCampaignMeta({ campaignId: 'C02', changes: { decisionTag: 'change' } });
    const pool = getPool();
    const b = (await pool.query(`select (select count(*)::int from app.tasks) tasks, (select count(*)::int from app.audit_log) audit, (select count(*)::int from app.channel_reopen) reopen`)).rows[0];
    const dv = await M.getDataVersion();
    assert.ok(dv.editsSinceReset >= 3 && b.tasks >= 2);
    assert.notDeepEqual(await snapshot(live()), await snapshot(orig()));

    const r = await E.resetLive({ actor: 'test' });
    assert.equal(r.dataVersion, dv.dataVersion + 1);
    assert.deepEqual([r.action, r.entity, r.after.rowsCopied, r.after.editsDiscarded], ['reset', 'workspace', 27969, dv.editsSinceReset]);

    for (const asOf of ['2025-03-15', FINAL]) assert.deepEqual(await snapshot(live(asOf)), await snapshot(orig(asOf)), `Working copy equals Original as of ${asOf}`);
    const a = (await pool.query(`select (select count(*)::int from app.tasks) tasks, (select count(*)::int from app.audit_log) audit, (select count(*)::int from app.channel_reopen) reopen`)).rows[0];
    assert.deepEqual([a.tasks, a.audit, a.reopen], [b.tasks, b.audit + 1, 0]);
    const after = await M.getDataVersion();
    assert.deepEqual([after.editsSinceReset, after.lastEditAt], [0, null]);
    assert.ok(after.lastResetAt! > dv.lastResetAt!);
    assert.equal((await M.getAuditLog(live(), 1)).entries[0].action, 'reset');
    // raw rows identical, row for row
    const diff = await pool.query(
      `select count(*)::int n from (
         (select activity_id, marketing_spend_inr, impressions, clicks from src.campaign_daily where workspace_id = 'live'
          except all select activity_id, marketing_spend_inr, impressions, clicks from src.campaign_daily where workspace_id = 'original')
         union all
         (select activity_id, marketing_spend_inr, impressions, clicks from src.campaign_daily where workspace_id = 'original'
          except all select activity_id, marketing_spend_inr, impressions, clicks from src.campaign_daily where workspace_id = 'live')) x`,
    );
    assert.equal(diff.rows[0].n, 0);
    const counts = await pool.query(`select workspace_id, count(*)::int n from src.checkins group by 1 order by 1`);
    assert.deepEqual(counts.rows, [{ workspace_id: 'live', n: 3390 }, { workspace_id: 'original', n: 3390 }]);
  });

  test('the daily write limit refuses further edits but still allows a reset', async () => {
    const pool = getPool();
    const n = (await pool.query(`select count(*)::int n from app.audit_log where at > now() - interval '24 hours' and actor <> 'setup' and action <> 'reset'`)).rows[0].n;
    const keep = process.env.EDIT_DAILY_LIMIT;
    process.env.EDIT_DAILY_LIMIT = String(n);
    try {
      await assert.rejects(E.createTask({ title: 'one too many' }), (e: Error) => e.name === 'EditLimitError');
      await E.resetLive();
    } finally {
      process.env.EDIT_DAILY_LIMIT = keep;
    }
  });
});
