// UI test: builds the app, serves it, fetches every screen at three views and exercises every edit route.
// No browser: it reads the server-rendered HTML. It uses its own database ("<DATABASE_URL database>_uitest" on the
// same local Postgres), so the development database and its Working copy are never touched.
//
//   npm run test:ui                 build, serve, test
//   npm run test:ui -- --skip-build reuse the last build in .next-uitest
//   UI_BASE_URL=http://host npm run test:ui   test a server that is already running (its database WILL be edited and reset)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { runSetup } from './db-setup.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NEXT_BIN = path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
const DIST = '.next-uitest';
const args = new Set(process.argv.slice(2));

// ------------------------------------------------------------------------------------------------ tiny test harness
let passed = 0;
const failures = [];
function check(name, condition, detail = '') {
  if (condition) passed += 1;
  else {
    failures.push(`${name}${detail ? `: ${detail}` : ''}`);
    console.log(`  FAIL ${name}${detail ? `: ${detail}` : ''}`);
  }
}
function section(title) {
  console.log(`\n${title}`);
}

// ------------------------------------------------------------------------------------------------ helpers
function loadEnvLocal() {
  for (const name of ['.env.local', '.env']) {
    const file = path.join(ROOT, name);
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

async function testDatabaseUrl() {
  if (process.env.UI_TEST_DATABASE_URL) return process.env.UI_TEST_DATABASE_URL;
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error('Set DATABASE_URL to a local Postgres before running the UI test; see STATUS.md');
  const u = new URL(base);
  if (!/^(localhost|127\.0\.0\.1|::1|\[::1\])$/.test(u.hostname)) throw new Error('Refusing to create a test database on a non-local server; set UI_TEST_DATABASE_URL explicitly');
  const name = decodeURIComponent(u.pathname.slice(1)) + '_uitest';
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  try {
    const exists = await admin.query('select 1 from pg_database where datname = $1', [name]);
    if (!exists.rowCount) await admin.query(`create database "${name.replace(/"/g, '')}"`);
  } finally {
    await admin.end();
  }
  u.pathname = '/' + encodeURIComponent(name);
  return u.toString();
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function run(cmd, argv, env) {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(cmd, argv, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
}

async function startServer(env) {
  const port = await freePort();
  let log = '';
  const child = spawn(process.execPath, [NEXT_BIN, 'start', '-p', String(port), '-H', '127.0.0.1'], { cwd: ROOT, env: { ...env, NEXT_DIST_DIR: DIST }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    if (child.exitCode != null) throw new Error(`The server stopped while starting:\n${log}`);
    try {
      await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) });
      return { base, stop: () => new Promise((r) => (child.once('close', r), child.kill('SIGTERM'))), log: () => log };
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  child.kill('SIGKILL');
  throw new Error(`The server did not start:\n${log}`);
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'", '&#39;': "'", '&nbsp;': ' ' };
/** Visible text of a page: scripts, styles, comments and tags removed, white space collapsed. */
function textOf(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<title>[\s\S]*?<\/title>/g, ' ')
    .replace(/<\/(td|th|tr|li|p|div|h1|h2|h3|section|option|label|figcaption|summary)>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&[a-z#0-9]+;/gi, (m) => ENTITIES[m] ?? m)
    .replace(/\s+/g, ' ');
}

let BASE = '';
async function page(pathAndQuery) {
  const res = await fetch(BASE + pathAndQuery, { redirect: 'manual', headers: { accept: 'text/html' } });
  const html = await res.text();
  return { status: res.status, html, text: textOf(html) };
}
async function send(method, pathname, body, raw = false) {
  const res = await fetch(BASE + pathname, { method, headers: { 'content-type': 'application/json' }, body: raw ? body : JSON.stringify(body) });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* not JSON */
  }
  return { status: res.status, json };
}
const post = (p, b) => send('POST', p, b);

function inr(n) {
  const s = String(Math.abs(Math.round(n)));
  const grouped = s.length <= 3 ? s : `${s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${s.slice(-3)}`;
  return `${n < 0 ? '-' : ''}Rs ${grouped}`;
}
function testId(html, id) {
  const m = new RegExp(`data-testid="${id}"[^>]*>([\\s\\S]*?)<`).exec(html);
  return m ? m[1].replace(/<!--[\s\S]*?-->/g, '').trim() : null;
}
function sectionHtml(html, labelledBy) {
  const start = html.indexOf(`aria-labelledby="${labelledBy}"`);
  if (start < 0) return '';
  const end = html.indexOf('</section>', start);
  return html.slice(start, end);
}

const ORIG_END = 'ws=original&asof=2025-04-20';
const ORIG_MAR = 'ws=original&asof=2025-03-15';
const LIVE_END = 'ws=live&asof=2025-04-20';
const SCREENS = ['/', '/campaigns', '/campaigns/C03', '/diagnose', '/execute', '/data'];
const VIEWS = [
  { q: ORIG_END, copy: 'Original data', date: '20 April 2025' },
  { q: ORIG_MAR, copy: 'Original data', date: '15 March 2025' },
  { q: LIVE_END, copy: 'Working copy', date: '20 April 2025' },
];

// ------------------------------------------------------------------------------------------------ the tests
async function testWithoutDatabase() {
  section('Without a database (DATABASE_URL unset): pages explain instead of crashing');
  for (const s of SCREENS) {
    const p = await page(`${s}?${ORIG_END}`);
    check(`${s} answers 200 with no database`, p.status === 200, `HTTP ${p.status}`);
    check(`${s} says the database is not configured`, /database not configured/i.test(p.text));
    check(`${s} still shows what is being viewed`, p.text.includes('Viewing:') && p.text.includes('Data as of 20 April 2025'));
  }
  const r = await post('/api/edits/reset', { confirm: true });
  check('an edit route answers 503 with a plain message when there is no database', r.status === 503 && r.json?.ok === false && /not configured/.test(r.json?.error?.message ?? ''), `HTTP ${r.status}`);
}

async function testScreens() {
  section('Every screen at three views');
  for (const v of VIEWS) {
    for (const s of SCREENS) {
      const p = await page(`${s}?${v.q}`);
      check(`${s}?${v.q} answers 200`, p.status === 200, `HTTP ${p.status}`);
      check(`${s}?${v.q} header says what is viewed`, p.text.includes(`Viewing: ${v.copy}`) && p.text.includes(`Data as of ${v.date}`));
      check(`${s}?${v.q} has no error box`, !/class="card problem"/.test(p.html));
      check(`${s}?${v.q} docks the analyst`, /class="usher-dock"/.test(p.html));
      check(`${s}?${v.q} internal links keep the view`, p.html.includes(`href="/campaigns?${v.q.replace('&', '&amp;')}"`));
    }
  }

  section('Key figures, Original data as of 20 April 2025');
  let p = await page(`/?${ORIG_END}`);
  check('Overview: 2,050 verified attendees', testId(p.html, 'verified-attendees') === '2,050', String(testId(p.html, 'verified-attendees')));
  check('Overview: spend Rs 2,74,000', testId(p.html, 'spend') === 'Rs 2,74,000');
  check('Overview: funnel counts', ['6,66,297', '24,645', '5,548', '3,625', '2,800', '2,500', '1,925', '+125'].every((x) => p.text.includes(x)));
  check('Overview: goals and budget', p.text.includes('Rs 3,00,000') && p.text.includes('93.2%') && p.text.includes('91.3%'));
  check('Overview: projection is labelled', /Projected attendees\s+projection/.test(p.text) && p.text.includes('A projection, not a count'));
  check('Overview: target ladder base and second tranche', p.text.includes('2,470') && p.text.includes('4,405') && p.text.includes('Rs 6,00,000'));
  check('Overview: exclusions listed', p.text.includes('What was left out of the numbers, and why') && p.text.includes('People who are not external'));
  check('Overview: "Replay 15 March 2025" deep link', p.html.includes('href="/diagnose?ws=original&amp;asof=2025-03-15&amp;q=The+budget+just+went+up+Rs+60%2C000%3B+where+should+it+go%3F"'));
  check('Overview: "Change a number" deep link', p.html.includes('href="/campaigns?ws=live&amp;asof=2025-04-20"'));
  check('Overview: "AI wording off" deep link', p.html.includes('href="/?ws=original&amp;asof=2025-04-20&amp;ai=off"'));
  check('Overview: date control with quick buttons', p.html.includes('type="date"') && p.html.includes('min="2025-01-20"') && p.html.includes('max="2025-04-20"') && ['15 March', '30 March', '20 April'].every((x) => p.text.includes(x)));
  p = await page(`/?${ORIG_END}&budget=600000`);
  check('Overview: ladder recomputes for a budget of Rs 6,00,000', p.text.includes('Ladder at a plan budget of Rs 6,00,000') && p.text.includes('With the second tranche, if released'));
  p = await page(`/?${ORIG_END}&ai=off`);
  check('Overview: ai=off is shown and carried on links', p.text.includes('off (instant answers)') && p.html.includes('href="/diagnose?ws=original&amp;asof=2025-04-20&amp;ai=off"'));
  p = await page('/?ws=bogus&asof=tomorrow');
  check('A bad view in the address falls back to the default with a notice', p.status === 200 && p.text.includes('Viewing: Original data') && p.text.includes('Data as of 20 April 2025') && p.text.includes('is not a date'));

  p = await page(`/campaigns?${ORIG_END}`);
  const kpi = textOf(sectionHtml(p.html, 'kpi-h'));
  check('Campaigns: seven channels with spend, registrations and attended', ['Paid Social Rs 93,000 680 340 50.0%', 'Creator Partners Rs 59,000 350 175 50.0%', 'College Partnerships Rs 31,000 450 385', 'Campus Ambassadors Rs 42,000 520 390', 'Student Referrals Rs 19,000 350 275', 'Organic Search Rs 14,000 250 195', 'Community Groups Rs 16,000 200 165'].every((x) => kpi.includes(x)), kpi.slice(0, 300));
  check('Campaigns: stop-rule status in the table', /Creator Partners[^|]*Stopped since 2 Mar/.test(kpi) && /Paid Social[^|]*Stopped since 30 Mar/.test(kpi));
  check('Campaigns: Original shows the switch link instead of inputs', p.text.includes('Switch to the Working copy to edit') && !p.html.includes('aria-label="Owner, Paid Social"'));
  check('Campaigns: settings list the lines with their labels', p.text.includes('Stop line') && p.text.includes('Scale line') && p.text.includes('Release line, week 4') && p.html.includes('kind-assumption'));

  p = await page(`/campaigns/C03?${ORIG_END}`);
  check('Channel detail: readings, weekly chart and daily rows', p.text.includes('Creator Partners') && p.text.includes('Rs 336') && p.text.includes('the stop rule fired') && p.html.includes('<svg') && p.text.includes('Daily rows'));

  p = await page(`/diagnose?${ORIG_END}`);
  check('Diagnose: Creator Partners stopped on 2 March', p.text.includes('Creator Partners stopped on 2 March 2025; stays stopped until someone reopens it'));
  check('Diagnose: Paid Social stopped on 30 March', p.text.includes('Paid Social stopped on 30 March 2025; stays stopped until someone reopens it'));
  check('Diagnose: unspent amounts', p.text.includes('Rs 34,600') && p.text.includes('Rs 6,600') && p.text.includes('Rs 41,200'));
  check('Diagnose: the definition is printed', p.text.includes('cost per expected attendee = spend in the last 4 weeks / (registrations in the last 4 weeks x planned show-up rate)'));
  check('Diagnose: chart with both lines', p.html.includes('<svg') && p.text.includes('Stop line Rs 250') && p.text.includes('Scale line Rs 130'));
  check('Diagnose: where registrants were lost', /All campaigns 2,800 1,925 875 515 30 30 183 88 29/.test(p.text), (/All campaigns[^A-Z]{0,80}/.exec(p.text) ?? [''])[0]);
  check('Diagnose: release test readings and result', ['Rs 115.4', 'Rs 105.0', 'Rs 96.6', 'Rs 88.2', '625 / 2,800', '1,174 / 2,800'].every((x) => p.text.includes(x)) && (p.text.match(/Released/g) ?? []).length >= 2);
  check('Diagnose: release test disclosure', p.text.includes('2025 passes the cost condition by construction'));
  check('Diagnose: week-on-week table', p.text.includes('Week-on-week change by channel') && p.text.includes('Registrations by week'));

  section('Key figures, Original data as of 15 March 2025');
  p = await page(`/diagnose?${ORIG_MAR}`);
  check('15 March: Creator Partners already stopped on 2 March', p.text.includes('Creator Partners stopped on 2 March 2025; stays stopped until someone reopens it'));
  check('15 March: Paid Social last reading Rs 178 (9 March), not stopped', /Paid Social between the two lines on the latest weekly reading \(Rs 178 on 9 Mar\)/.test(p.text) && !p.text.includes('Paid Social stopped'));
  check('15 March: Paid Social last 4 weeks to the day Rs 201', p.text.includes('Last weekly reading: Rs 178 on 9 Mar. Last 4 weeks to 15 Mar: Rs 201 (Rs 43,200 over 312 registrations'));
  check('15 March: nothing after that day leaks in', !p.text.includes('30 March 2025') && !p.text.includes('Rs 319'));
  p = await page(`/?${ORIG_MAR}`);
  check('15 March: Overview shows the goals raised that day and no attendees yet', testId(p.html, 'verified-attendees') === '0' && p.text.includes('Rs 1,89,575') && p.text.includes('Attendee revised plan'));

  section('Deck numbers');
  p = await page(`/data?${ORIG_END}`);
  const rows = (p.html.match(/data-deck-key=/g) ?? []).length;
  const bad = (p.html.match(/data-match="no"/g) ?? []).length;
  const missing = (p.html.match(/data-match="missing"/g) ?? []).length;
  check('Data: deck numbers table has the key figures', rows >= 120, `${rows} rows`);
  check('Data: every deck figure matches the live computation', bad === 0 && missing === 0, `${bad} mismatches, ${missing} missing`);
  check('Data: deck keys present', ['f25.att', 'ch.ps.regs', 'ch.cr.spend', 'cost.per_verified', 'cost.per_campaign', 'stop.cr.fired', 'stop.ps.unspent', 'm15.ps_last', 'rel_test.wk4.cpr25', 'leak.total'].every((k) => p.html.includes(`data-deck-key="${k}"`)));
  check('Data: how the numbers are computed', p.text.includes('How these numbers are computed') && p.text.includes('Cost per expected attendee'));
  check('Data: edit log present', p.text.includes('Edit log'));
}

async function testEdits() {
  section('Editing the Working copy');
  let p = await page(`/campaigns/C02?${LIVE_END}`);
  const activityId = /data-activity="([^"]+)"/.exec(p.html)?.[1];
  check('Channel detail (Working copy): daily rows are editable', Boolean(activityId) && p.html.includes('aria-label="Spend, '));
  const v0 = Number(testId((await page(`/?${LIVE_END}`)).html, 'data-version')?.replace(/,/g, ''));

  // validation first: nothing below may change the data
  const bads = [
    ['a spend that is not a number', '/api/edits/daily-row', { activityId, changes: { marketingSpendInr: 'lots' } }, 'marketingSpendInr'],
    ['an unknown field', '/api/edits/daily-row', { activityId, changes: { colour: 3 } }, 'colour'],
    ['no changes', '/api/edits/daily-row', { activityId, changes: {} }, 'changes'],
    ['an unknown row', '/api/edits/daily-row', { activityId: 'no-such-row', changes: { clicks: 1 } }, 'activityId'],
    ['more clicks than impressions', '/api/edits/daily-row', { activityId, changes: { clicks: 99_000_000 } }, 'clicks'],
    ['a negative goal', '/api/edits/target', { targetVersion: 'Attendee revised plan', changes: { registrationGoal: -5 } }, 'registrationGoal'],
    ['an unknown goals version', '/api/edits/target', { targetVersion: 'No such plan', changes: { registrationGoal: 5 } }, 'targetVersion'],
    ['an unknown channel', '/api/edits/campaign', { campaignId: 'C99', changes: { owner: 'A' } }, 'campaignId'],
    ['a status that does not exist', '/api/edits/campaign', { campaignId: 'C02', changes: { status: 'flying' } }, 'status'],
    ['a stop line under the scale line', '/api/edits/assumption', { key: 'stop_line', value: 100 }, 'value'],
    ['an unknown setting', '/api/edits/assumption', { key: 'no_such_key', value: 1 }, 'key'],
    ['a setting sent as text', '/api/edits/assumption', { key: 'stop_line', value: '300' }, 'value'],
    ['reopening with a bad date', '/api/edits/reopen', { campaignId: 'C03', asOf: '15 March' }, 'asOf'],
    ['reopening a channel that is not stopped', '/api/edits/reopen', { campaignId: 'C01', asOf: '2025-04-20' }, 'campaignId'],
    ['a reset without confirmation', '/api/edits/reset', {}, 'confirm'],
    ['a task without a title', '/api/tasks', { owner: 'Asha' }, 'title'],
    ['a task with a bad due date', '/api/tasks', { title: 'x', dueDate: 'soon' }, 'dueDate'],
    ['a task with an unknown status', '/api/tasks', { title: 'x', status: 'later' }, 'status'],
  ];
  for (const [name, route, body, field] of bads) {
    const r = await post(route, body);
    check(`validation: ${name} is refused with a message`, r.status === 400 && r.json?.ok === false && r.json?.error?.code === 'validation' && typeof r.json?.error?.message === 'string' && String(r.json?.error?.field ?? '').endsWith(field), `HTTP ${r.status} ${JSON.stringify(r.json)}`);
  }
  const notJson = await send('POST', '/api/edits/daily-row', 'spend=1', true);
  check('validation: a body that is not JSON is refused', notJson.status === 400 && notJson.json?.error?.code === 'validation');
  const v1 = Number(testId((await page(`/?${LIVE_END}`)).html, 'data-version')?.replace(/,/g, ''));
  check('refused edits do not change the data version', v1 === v0, `${v0} -> ${v1}`);

  // 1. a spend row
  const edit = await post('/api/edits/daily-row', { activityId, changes: { marketingSpendInr: 54321 } });
  check('daily row: edit saved', edit.status === 200 && edit.json?.ok === true && edit.json?.after?.marketingSpendInr === 54321 && edit.json?.dataVersion === v0 + 1, JSON.stringify(edit.json));
  const before = edit.json?.before?.marketingSpendInr ?? 0;
  const newTotal = 274000 - before + 54321;
  const newChannel = 93000 - before + 54321;
  p = await page(`/?${LIVE_END}`);
  check('daily row: Overview (Working copy) shows the new spend', testId(p.html, 'spend') === inr(newTotal), `${testId(p.html, 'spend')} expected ${inr(newTotal)}`);
  check('daily row: the header shows the new data version and one edit', testId(p.html, 'data-version') === String(v0 + 1) && testId(p.html, 'edits-since') === '1' && p.text.includes('edit since Original; last edit'));
  p = await page(`/campaigns?${LIVE_END}`);
  check('daily row: Campaigns (Working copy) shows the new channel and total spend', textOf(sectionHtml(p.html, 'kpi-h')).includes(`Paid Social ${inr(newChannel)} 680 340`) && p.text.includes(inr(newTotal)));
  check('Campaigns (Working copy): management fields are inputs', p.html.includes('aria-label="Owner, Paid Social"') && p.html.includes('aria-label="Planned budget, Paid Social"') && !p.text.includes('Switch to the Working copy to edit'));
  p = await page(`/?${ORIG_END}`);
  check('daily row: the Original is unchanged', testId(p.html, 'spend') === 'Rs 2,74,000' && !p.text.includes(inr(newTotal)));
  p = await page(`/campaigns?${ORIG_END}`);
  check('daily row: Campaigns (Original) is unchanged', textOf(sectionHtml(p.html, 'kpi-h')).includes('Paid Social Rs 93,000 680 340'));

  // 2. goals
  const target = await post('/api/edits/target', { targetVersion: 'Attendee revised plan', changes: { marketingBudgetInr: 350000, uniqueExternalVisitorsGoal: 2400 } });
  check('goals: edit saved', target.status === 200 && target.json?.after?.marketingBudgetInr === 350000, JSON.stringify(target.json));
  p = await page(`/?${LIVE_END}`);
  check('goals: Overview (Working copy) uses the new budget and visitor goal', p.text.includes('Rs 3,50,000') && p.text.includes('goal 2,400'));
  p = await page(`/?${ORIG_END}`);
  check('goals: the Original keeps its budget', p.text.includes('Rs 3,00,000 budget') && !p.text.includes('Rs 3,50,000'));

  // 3. campaign fields
  const meta = await post('/api/edits/campaign', { campaignId: 'C02', changes: { owner: 'Asha Verma', decisionTag: 'change', plannedBudgetInr: 55000, notes: 'Cap at early spend', status: 'paused' } });
  check('campaign fields: edit saved', meta.status === 200 && meta.json?.after?.owner === 'Asha Verma', JSON.stringify(meta.json));
  p = await page(`/campaigns?${LIVE_END}`);
  check('campaign fields: shown on Campaigns (Working copy)', p.html.includes('value="Asha Verma"') && p.html.includes('value="Cap at early spend"') && p.html.includes('value="55000"'));
  p = await page(`/campaigns?${ORIG_END}`);
  check('campaign fields: not on the Original', !p.html.includes('Asha Verma'));

  // 4. an assumption: raise the stop line so far that no channel stops
  const assume = await post('/api/edits/assumption', { key: 'stop_line', value: 100000 });
  check('assumption: edit saved', assume.status === 200 && assume.json?.ok === true, JSON.stringify(assume.json));
  p = await page(`/diagnose?${LIVE_END}`);
  check('assumption: Diagnose (Working copy) uses the new stop line', p.text.includes('Stop line Rs 1,00,000') && !/stopped on \d/.test(p.text) && p.text.includes('No channel is stopped on this date'));
  p = await page(`/diagnose?${ORIG_END}`);
  check('assumption: the Original keeps Rs 250 and both stops', p.text.includes('Stop line Rs 250') && p.text.includes('Paid Social stopped on 30 March 2025') && p.text.includes('Creator Partners stopped on 2 March 2025'));
  const back = await post('/api/edits/assumption', { key: 'stop_line', value: 250 });
  check('assumption: set back', back.status === 200);

  // 5. reopen a stopped channel
  p = await page(`/diagnose?${LIVE_END}`);
  check('reopen: the Working copy offers Reopen for a stopped channel', /data-campaign="C03" data-status="stopped"/.test(p.html) && p.text.includes('Reopen'));
  const reopen = await post('/api/edits/reopen', { campaignId: 'C03', asOf: '2025-04-20', reason: 'New creative from 21 April' });
  check('reopen: saved', reopen.status === 200 && reopen.json?.after?.latched === false, JSON.stringify(reopen.json));
  p = await page(`/diagnose?${LIVE_END}`);
  check('reopen: Creator Partners is no longer stopped in the Working copy', !/data-campaign="C03" data-status="stopped"/.test(p.html) && p.text.includes('Reopened on 20 April 2025'));
  p = await page(`/diagnose?${ORIG_END}`);
  check('reopen: the Original still shows it stopped', /data-campaign="C03" data-status="stopped"/.test(p.html));
  p = await page('/diagnose?ws=live&asof=2025-03-15');
  check('reopen: an earlier date in the Working copy still shows it stopped', /data-campaign="C03" data-status="stopped"/.test(p.html));
  const again = await post('/api/edits/reopen', { campaignId: 'C03', asOf: '2025-04-20' });
  check('reopen: a second reopening is refused', again.status === 400);

  // 6. tasks
  section('Tasks');
  const title = `Move Rs 60,000 to referral channels (${Date.now()})`;
  const created = await post('/api/tasks', { title, owner: 'Ravi', dueDate: '2025-03-20', campaignId: 'C05', source: 'usher', evidence: { tool: 'getStopRule', asOf: '2025-03-15', dataVersion: 7, reading: 178 } });
  const taskId = created.json?.after?.id;
  check('task: created', created.status === 201 && Number.isInteger(taskId) && created.json?.after?.status === 'todo' && created.json?.after?.campaignName === 'Student Referrals', JSON.stringify(created.json));
  p = await page(`/execute?${ORIG_END}`);
  const rowOf = (html) => new RegExp(`<tr[^>]*data-task="${taskId}"[^>]*>`).exec(html)?.[0] ?? '';
  check('task: listed on Execute with owner, source and evidence', p.html.includes(title.replace(/&/g, '&amp;')) && p.html.includes('value="Ravi"') && p.text.includes('Usher') && p.text.includes('Evidence snapshot') && p.html.includes('getStopRule'));
  check('task: overdue on 20 April (due 20 March, still open)', rowOf(p.html).includes('data-overdue="yes"') && p.text.includes('Overdue'));
  p = await page('/execute?ws=original&asof=2025-03-15');
  check('task: not overdue when viewed as of 15 March', rowOf(p.html).includes('data-overdue="no"'));
  p = await page(`/execute?${ORIG_END}&status=done`);
  check('task: filter by status hides it', rowOf(p.html) === '');
  p = await page(`/execute?${ORIG_END}&status=todo&channel=C05`);
  check('task: filter by status and channel shows it', rowOf(p.html) !== '');
  p = await page(`/execute?${ORIG_END}&channel=C02`);
  check('task: filter by another channel hides it', rowOf(p.html) === '');
  const badTask = await send('PATCH', `/api/tasks/${taskId}`, { changes: { status: 'finished' } });
  check('task: a bad status is refused', badTask.status === 400 && String(badTask.json?.error?.field).endsWith('status'));
  const noTask = await send('PATCH', '/api/tasks/99999999', { changes: { status: 'done' } });
  check('task: an unknown task is refused', noTask.status === 400);
  const upd = await send('PATCH', `/api/tasks/${taskId}`, { changes: { status: 'done', owner: 'Meera', dueDate: '2025-03-25' } });
  check('task: updated', upd.status === 200 && upd.json?.after?.status === 'done' && upd.json?.after?.owner === 'Meera' && upd.json?.before?.status === 'todo', JSON.stringify(upd.json));
  p = await page(`/execute?${ORIG_END}&status=done`);
  check('task: shows as done, with the new owner, and no longer overdue', rowOf(p.html).includes('data-overdue="no"') && p.html.includes('value="Meera"'));
  const list = await fetch(`${BASE}/api/tasks?status=done`).then((r) => r.json());
  check('task: GET /api/tasks lists it', list.ok === true && list.tasks.some((t) => t.id === taskId));

  // 7. the edit log
  p = await page(`/data?${LIVE_END}`);
  check('edit log: shows before and after for the spend edit', p.text.includes(`marketing spend inr: ${new Intl.NumberFormat('en-IN').format(before)} to 54,321`), (/marketing spend inr[^;]{0,60}/.exec(p.text) ?? [''])[0]);
  check('edit log: shows the reopening and the task', p.text.includes('Stopped channel C03 reopened') && p.text.includes(`Task ${taskId} added`));
  check('Data (Working copy): deck numbers still read the Original and match', (p.html.match(/data-match="no"/g) ?? []).length === 0 && (p.html.match(/data-deck-key=/g) ?? []).length >= 120);

  // 8. reset
  section('Reset to Original');
  const vBefore = Number(testId((await page(`/?${LIVE_END}`)).html, 'data-version')?.replace(/,/g, ''));
  const reset = await post('/api/edits/reset', { confirm: true });
  check('reset: done', reset.status === 200 && reset.json?.ok === true && reset.json?.dataVersion === vBefore + 1, JSON.stringify(reset.json));
  const [lo, oo] = [await page(`/?${LIVE_END}`), await page(`/?${ORIG_END}`)];
  check('reset: Overview figures match the Original again', testId(lo.html, 'spend') === 'Rs 2,74,000' && testId(lo.html, 'verified-attendees') === '2,050' && testId(lo.html, 'edits-since') === '0');
  const mainOf = (pg2) => textOf(pg2.html.slice(pg2.html.indexOf('<main'), pg2.html.indexOf('</main>'))).replace(/Working copy|Original data/g, 'COPY');
  check('reset: the whole Overview reads the same on both copies', mainOf(lo) === mainOf(oo));
  const [lc, oc] = [await page(`/campaigns?${LIVE_END}`), await page(`/campaigns?${ORIG_END}`)];
  check('reset: Campaigns results match the Original again', textOf(sectionHtml(lc.html, 'kpi-h')) === textOf(sectionHtml(oc.html, 'kpi-h')) && !lc.html.includes('Asha Verma'));
  const [ld, od] = [await page(`/diagnose?${LIVE_END}`), await page(`/diagnose?${ORIG_END}`)];
  const strip = (pg2) => mainOf(pg2).replace(/Switch to the COPY to reopen|Reopen/g, '');
  check('reset: Diagnose matches the Original again (reopening cleared)', /data-campaign="C03" data-status="stopped"/.test(ld.html) && strip(ld) === strip(od));
  p = await page(`/execute?${LIVE_END}`);
  check('reset: tasks are kept', rowOf(p.html) !== '');
  p = await page(`/data?${LIVE_END}`);
  check('reset: the edit log is kept and records the reset', p.text.includes('Working copy live reset to Original') && p.text.includes('54,321'));
}

// ------------------------------------------------------------------------------------------------ main
async function main() {
  loadEnvLocal();
  const started = Date.now();
  if (process.env.UI_BASE_URL) {
    BASE = process.env.UI_BASE_URL.replace(/\/$/, '');
    console.log(`Testing the server at ${BASE} (its Working copy will be edited and reset)`);
    await testScreens();
    await testEdits();
  } else {
    const dbUrl = await testDatabaseUrl();
    await runSetup({ connectionString: dbUrl, forceReseed: true, log: () => {} });
    const reset = new pg.Client({ connectionString: dbUrl });
    await reset.connect();
    // a clean slate for the test database only: no tasks or log entries from earlier runs
    await reset.query(`delete from app.tasks`);
    await reset.end();
    const env = { ...process.env, NEXT_DIST_DIR: DIST, NEXT_TELEMETRY_DISABLED: '1', EDIT_DAILY_LIMIT: '100000', GEMINI_API_KEY: '' };
    if (!args.has('--skip-build')) {
      section('Build with DATABASE_URL unset');
      // Next adds the build directory to tsconfig.json; put the file back so a test run leaves no change behind
      const tsconfigPath = path.join(ROOT, 'tsconfig.json');
      const tsconfig = fs.readFileSync(tsconfigPath, 'utf8');
      const b = await run(process.execPath, [NEXT_BIN, 'build'], { ...env, DATABASE_URL: '' });
      if (fs.readFileSync(tsconfigPath, 'utf8') !== tsconfig) fs.writeFileSync(tsconfigPath, tsconfig);
      check('next build succeeds without a database', b.code === 0, b.out.split('\n').slice(-25).join('\n'));
      if (b.code !== 0) throw new Error('The build failed; nothing else can be tested.');
    }
    let server = await startServer({ ...env, DATABASE_URL: '' });
    BASE = server.base;
    try {
      await testWithoutDatabase();
    } finally {
      await server.stop();
    }
    server = await startServer({ ...env, DATABASE_URL: dbUrl });
    BASE = server.base;
    try {
      await testScreens();
      await testEdits();
    } finally {
      await server.stop();
    }
  }
  console.log(`\n${passed} checks passed, ${failures.length} failed, in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  if (failures.length) {
    console.log('\nFailed:');
    for (const f of failures) console.log(`  - ${f}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
