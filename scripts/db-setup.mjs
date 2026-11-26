// Turnout Desk database setup. Idempotent: safe to run on every build against a fresh or an already-seeded database.
//
//   node scripts/db-setup.mjs                  set up the database in DATABASE_URL (fails if it is not set)
//   node scripts/db-setup.mjs --if-configured  same, but skip with a log line when DATABASE_URL is not set (used by `npm run build`)
//   node scripts/db-setup.mjs --force-reseed   reload the seed even if the seed version has not changed (drops Working-copy edits)
//
// What it does, in ONE transaction (so a failed run leaves the database as it was):
//   1. db/schema.sql      tables, indexes, the lock on the Original, seeded assumptions (create-if-missing)
//   2. seed               only when app.meta.seed_version differs from the hash of db/seed/manifest.json:
//                         load db/seed/*.csv verbatim into workspace 'original', copy it to 'live', reset campaign notes
//                         and re-open rows. Tasks and the audit log are never dropped.
//   3. db/views.sql       drop and re-create the whole sem schema (the metric layer) every time
//   4. app.meta           schema_version, seed_version, seeded_at
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SCHEMA_VERSION = '1';
// load order; also the list of raw tables
export const SEED_TABLES = ['event', 'targets', 'campaigns', 'campaign_daily', 'people', 'interactions', 'registrations', 'registration_history', 'checkins'];
const CHUNK = 4000;

function loadEnvLocal() {
  if (process.env.DATABASE_URL) return;
  for (const name of ['.env.local', '.env']) {
    const file = path.join(ROOT, name);
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

export function parseCsv(text) {
  const rows = []; let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

export function seedVersion() {
  const manifest = fs.readFileSync(path.join(ROOT, 'db/seed/manifest.json'));
  return createHash('sha256').update(manifest).digest('hex').slice(0, 16);
}

async function loadSeed(client, log) {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'db/seed/manifest.json'), 'utf8'));
  await client.query(`truncate ${SEED_TABLES.map((t) => 'src.' + t).join(', ')} restart identity`);
  const counts = {};
  for (const table of SEED_TABLES) {
    const raw = fs.readFileSync(path.join(ROOT, 'db/seed', `${table}.csv`));
    const sha = createHash('sha256').update(raw).digest('hex');
    if (manifest[table] && manifest[table].sha256 !== sha) throw new Error(`db/seed/${table}.csv does not match db/seed/manifest.json; re-run scripts/export_seed.py`);
    const [head, ...rows] = parseCsv(raw.toString('utf8'));
    if (manifest[table] && manifest[table].rows !== rows.length) throw new Error(`db/seed/${table}.csv: expected ${manifest[table].rows} rows, read ${rows.length}`);
    const cols = head.map((c) => '"' + c.replace(/"/g, '') + '"').join(', ');
    // bulk load: one statement per chunk; Postgres casts each field to the column type (empty text = null)
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK).map((r) => Object.fromEntries(head.map((h, j) => [h, r[j] === '' || r[j] === undefined ? null : r[j]])));
      await client.query(
        `insert into src.${table} (workspace_id, ${cols}) select 'original', ${cols} from json_populate_recordset(null::src.${table}, $1::json) with ordinality as t order by t.ordinality`,
        [JSON.stringify(chunk)],
      );
    }
    counts[table] = rows.length;
  }
  const copied = (await client.query('select app.copy_original_to_live() as n')).rows[0].n;
  await client.query('select app.reset_campaign_meta()');
  await client.query('delete from app.channel_reopen');
  await client.query('update app.assumptions set value = default_value, value_text = default_value_text, updated_at = now()');
  log(`[db-setup] seed loaded: ${Object.entries(counts).map(([t, n]) => `${t} ${n}`).join(', ')}; copied ${copied} rows to the Working copy`);
  return counts;
}

/**
 * @param {{ connectionString?: string, forceReseed?: boolean, log?: (...args: any[]) => void }} [options]
 * @returns {Promise<{ reseeded: boolean, seedVersion: string }>}
 */
export async function runSetup({ connectionString, forceReseed = false, log = console.log } = {}) {
  const started = Date.now();
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(7241001)'); // one setup at a time (works through a pooled connection)
    await client.query(`select set_config('app.seeding', 'on', true)`);
    await client.query(fs.readFileSync(path.join(ROOT, 'db/schema.sql'), 'utf8'));
    const meta = Object.fromEntries((await client.query('select key, value from app.meta')).rows.map((r) => [r.key, r.value]));
    const wanted = seedVersion();
    const reseed = forceReseed || meta.seed_version !== wanted;
    if (reseed) {
      log(meta.seed_version ? `[db-setup] seed version ${meta.seed_version} -> ${wanted}${forceReseed ? ' (forced)' : ''}: reloading` : `[db-setup] empty database: loading seed ${wanted}`);
      await loadSeed(client, log);
      const v = (await client.query(`update app.meta set value = (value::int + 1)::text where key = 'data_version' returning value::int as v`)).rows[0].v;
      await client.query(
        `insert into app.audit_log (actor, action, entity, entity_id, before, after, data_version) values ('setup', 'seed', 'workspace', 'live', $1, $2, $3)`,
        [JSON.stringify({ seed_version: meta.seed_version ?? null }), JSON.stringify({ seed_version: wanted }), v],
      );
      await client.query(`insert into app.meta (key, value) values ('seeded_at', now()::text), ('last_reset_at', now()::text) on conflict (key) do update set value = excluded.value`);
    } else {
      log(`[db-setup] seed ${wanted} already loaded: Working copy, tasks and audit log left as they are`);
    }
    await client.query(fs.readFileSync(path.join(ROOT, 'db/views.sql'), 'utf8'));
    await client.query(
      `insert into app.meta (key, value) values ('schema_version', $1), ('seed_version', $2), ('views_built_at', now()::text) on conflict (key) do update set value = excluded.value`,
      [SCHEMA_VERSION, wanted],
    );
    if (reseed) await client.query('analyze');
    await client.query('commit');
    log(`[db-setup] done in ${Date.now() - started} ms (schema ${SCHEMA_VERSION}, seed ${wanted}, views re-created)`);
    return { reseeded: reseed, seedVersion: wanted };
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = new Set(process.argv.slice(2));
  loadEnvLocal();
  if (process.env.SKIP_DB_SETUP === '1') {
    console.log('[db-setup] SKIP_DB_SETUP=1: skipping database setup');
  } else if (!process.env.DATABASE_URL) {
    if (args.has('--if-configured')) console.log('[db-setup] DATABASE_URL is not set: skipping database setup (the app needs it at run time)');
    else { console.error('[db-setup] DATABASE_URL is not set'); process.exit(1); }
  } else {
    runSetup({ connectionString: process.env.DATABASE_URL, forceReseed: args.has('--force-reseed') }).catch((err) => {
      console.error('[db-setup] failed:', err.message);
      process.exit(1);
    });
  }
}
