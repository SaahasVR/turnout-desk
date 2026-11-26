// Database access for Turnout Desk. One pool per process; every metric read happens inside withScope().
import pg from 'pg';
import type { Pool, PoolClient } from 'pg';

export type Workspace = 'original' | 'live';
export const WORKSPACES: readonly Workspace[] = ['original', 'live'];

/** What every metric is computed for: which copy of the data, and "as of the end of which day (Asia/Kolkata)". */
export interface Scope {
  workspace: Workspace;
  /** YYYY-MM-DD; the end of that day in Asia/Kolkata. Nothing later is visible. */
  asOf: string;
}

/** The data runs from 15 January 2025 to 20 April 2025; the product opens on the Original at the final date. */
export const DATA_START = '2025-01-15';
export const DATA_END = '2025-04-20';
export const DEFAULT_SCOPE: Scope = { workspace: 'original', asOf: DATA_END };

export class ValidationError extends Error {
  readonly code = 'validation';
  field?: string;
  constructor(message: string, field?: string) {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
  }
}

// Plain JSON out of the driver: dates as 'YYYY-MM-DD' text, counts and amounts as numbers, timestamps as ISO text.
pg.types.setTypeParser(1082, (v: string) => v); // date
pg.types.setTypeParser(20, (v: string) => Number(v)); // bigint (counts, rupee sums; far below 2^53)
pg.types.setTypeParser(1700, (v: string) => Number(v)); // numeric
pg.types.setTypeParser(1184, (v: string) => new Date(v).toISOString()); // timestamptz
pg.types.setTypeParser(1114, (v: string) => v); // timestamp without time zone

const globalForPool = globalThis as unknown as { __turnoutPool?: Pool };

export function getPool(): Pool {
  if (!globalForPool.__turnoutPool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL is not set');
    const pool = new pg.Pool({ connectionString, max: Number(process.env.PG_POOL_MAX ?? 5), idleTimeoutMillis: 20_000, connectionTimeoutMillis: 10_000 });
    pool.on('error', () => {}); // an idle client dropping must not crash the process
    globalForPool.__turnoutPool = pool;
  }
  return globalForPool.__turnoutPool;
}

export async function closePool(): Promise<void> {
  const pool = globalForPool.__turnoutPool;
  globalForPool.__turnoutPool = undefined;
  if (pool) await pool.end();
}

export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Validates a scope coming from a URL, a form or the model; throws ValidationError with a plain message. */
export function normalizeScope(scope: Partial<Scope> | null | undefined): Scope {
  const workspace = (scope?.workspace ?? DEFAULT_SCOPE.workspace) as Workspace;
  const asOf = scope?.asOf ?? DEFAULT_SCOPE.asOf;
  if (!WORKSPACES.includes(workspace)) throw new ValidationError(`Unknown data copy "${String(workspace)}". Use "original" or "live".`, 'workspace');
  if (!isValidDate(asOf)) throw new ValidationError(`"${String(asOf)}" is not a date. Use YYYY-MM-DD.`, 'asOf');
  if (asOf < '2000-01-01' || asOf > '2100-12-31') throw new ValidationError('The as-of date is out of range.', 'asOf');
  return { workspace, asOf };
}

export interface ScopedClient {
  query: PoolClient['query'];
  scope: Scope;
  /** app.meta.data_version read in the same transaction as the numbers. */
  dataVersion: number;
}

export interface WithScopeOptions {
  /** Default true: metric reads cannot write. Edits pass false. */
  readOnly?: boolean;
}

/**
 * Runs fn inside ONE transaction after setting app.workspace_id and app.as_of for that transaction only
 * (SET LOCAL semantics, so it is safe on a pooled connection). The sem.* views read those two settings.
 */
export async function withScope<T>(scope: Scope, fn: (db: ScopedClient) => Promise<T>, options: WithScopeOptions = {}): Promise<T> {
  const s = normalizeScope(scope);
  const client = await getPool().connect();
  try {
    await client.query(options.readOnly === false ? 'begin' : 'begin read only');
    // jit off: the views are many small CTEs; JIT compilation costs seconds and saves nothing here
    const r = await client.query(
      `select set_config('app.workspace_id', $1, true), set_config('app.as_of', $2, true), set_config('jit', 'off', true),
              (select value::int from app.meta where key = 'data_version') as data_version`,
      [s.workspace, s.asOf],
    );
    const db: ScopedClient = { query: client.query.bind(client) as PoolClient['query'], scope: s, dataVersion: r.rows[0].data_version ?? 0 };
    const out = await fn(db);
    await client.query('commit');
    return out;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
