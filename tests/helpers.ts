// Shared test setup: a separate, freshly set-up test database on the same local Postgres as DATABASE_URL,
// so tests never touch the development database.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { runSetup } from '../scripts/db-setup.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnvLocal(): void {
  for (const name of ['.env.local', '.env']) {
    const file = path.join(ROOT, name);
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

/**
 * Points DATABASE_URL at the test database (TEST_DATABASE_URL, or "<DATABASE_URL database>_test", created if missing)
 * and runs scripts/db-setup.mjs against it. Call before anything touches lib/db.ts.
 */
export async function useTestDatabase(options: { forceReseed?: boolean } = {}): Promise<string> {
  loadEnvLocal();
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    const base = process.env.DATABASE_URL;
    if (!base) throw new Error('Set DATABASE_URL (or TEST_DATABASE_URL) to a local Postgres before running the tests; see STATUS.md');
    const u = new URL(base);
    if (!/^(localhost|127\.0\.0\.1|::1|\[::1\])$/.test(u.hostname)) throw new Error('Refusing to create a test database on a non-local server; set TEST_DATABASE_URL explicitly');
    const name = decodeURIComponent(u.pathname.slice(1)) + '_test';
    const admin = new pg.Client({ connectionString: base });
    await admin.connect();
    try {
      const exists = await admin.query('select 1 from pg_database where datname = $1', [name]);
      if (!exists.rowCount) await admin.query(`create database "${name.replace(/"/g, '')}"`);
    } finally {
      await admin.end();
    }
    u.pathname = '/' + encodeURIComponent(name);
    url = u.toString();
  }
  process.env.DATABASE_URL = url;
  process.env.EDIT_DAILY_LIMIT = '100000';
  await runSetup({ connectionString: url, forceReseed: options.forceReseed ?? false, log: () => {} });
  return url;
}

export interface Mismatch {
  path: string;
  expected: unknown;
  actual: unknown;
}

/** Counts every leaf compared; numbers match within 1e-9 relative. Every key in `expected` must be present and equal in `actual`. */
export class Comparer {
  compared = 0;
  mismatches: Mismatch[] = [];

  check(expected: unknown, actual: unknown, at: string): void {
    if (expected === null || typeof expected !== 'object') {
      this.compared += 1;
      if (typeof expected === 'number' && typeof actual === 'number') {
        const tol = 1e-9 * Math.max(1, Math.abs(expected), Math.abs(actual));
        if (Math.abs(expected - actual) > tol) this.mismatches.push({ path: at, expected, actual });
      } else if (expected !== actual) {
        this.mismatches.push({ path: at, expected, actual });
      }
      return;
    }
    if (Array.isArray(expected)) {
      if (!Array.isArray(actual) || actual.length !== expected.length) {
        this.compared += 1;
        this.mismatches.push({ path: at + '.length', expected: expected.length, actual: Array.isArray(actual) ? actual.length : actual });
        return;
      }
      expected.forEach((e, i) => this.check(e, actual[i], `${at}[${i}]`));
      return;
    }
    if (actual === null || typeof actual !== 'object') {
      this.compared += 1;
      this.mismatches.push({ path: at, expected: '(object)', actual });
      return;
    }
    for (const [k, v] of Object.entries(expected as Record<string, unknown>)) {
      const a = (actual as Record<string, unknown>)[k];
      if (a === undefined) {
        this.compared += 1;
        this.mismatches.push({ path: `${at}.${k}`, expected: v, actual: '(missing)' });
      } else this.check(v, a, `${at}.${k}`);
    }
  }

  report(limit = 15): string {
    return this.mismatches.slice(0, limit).map((m) => `${m.path}: expected ${JSON.stringify(m.expected)}, got ${JSON.stringify(m.actual)}`).join('\n') + (this.mismatches.length > limit ? `\n... and ${this.mismatches.length - limit} more` : '');
  }
}
