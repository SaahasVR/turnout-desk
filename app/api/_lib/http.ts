// Shared by the edit routes: read and check the request body, and turn results and errors into one JSON shape.
//   success: { ok: true, dataVersion, auditId, action, entity, entityId, before, after }
//   failure: { ok: false, error: { code, message, field? } }   (400 validation, 429 daily limit, 503 database, 500 other)
import { ValidationError } from '@/lib/edits';
import type { EditResult } from '@/lib/edits';

const NO_STORE = { 'cache-control': 'no-store' };

export type Body = Record<string, unknown>;

export function isObject(v: unknown): v is Body {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Parses the JSON body; throws ValidationError unless it is a JSON object of reasonable size. */
export async function readBody(req: Request): Promise<Body> {
  let textBody: string;
  try {
    textBody = await req.text();
  } catch {
    throw new ValidationError('The request body could not be read.');
  }
  if (textBody.length > 60_000) throw new ValidationError('The request is too large.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(textBody);
  } catch {
    throw new ValidationError('Send the change as JSON, for example {"campaignId":"C03","changes":{"owner":"Asha"}}.');
  }
  if (!isObject(parsed)) throw new ValidationError('Send the change as a JSON object.');
  return parsed;
}

/** Rejects keys the route does not know, so a misspelt field is reported instead of silently ignored. */
export function onlyKeys(body: Body, allowed: readonly string[], where = 'the request'): void {
  for (const k of Object.keys(body)) {
    if (!allowed.includes(k)) throw new ValidationError(`"${k}" is not expected in ${where}. Allowed: ${allowed.join(', ')}.`, k);
  }
}

export function requireString(body: Body, key: string, max = 200): string {
  const v = body[key];
  if (typeof v !== 'string' || !v.trim()) throw new ValidationError(`${key} is needed.`, key);
  if (v.length > max) throw new ValidationError(`${key} is too long (at most ${max} characters).`, key);
  return v.trim();
}

export function optionalString(body: Body, key: string, max = 2000): string | null | undefined {
  const v = body[key];
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'string') throw new ValidationError(`${key} must be text.`, key);
  if (v.length > max) throw new ValidationError(`${key} is too long (at most ${max} characters).`, key);
  return v;
}

export function requireDay(body: Body, key: string): string {
  const v = body[key];
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(new Date(v + 'T00:00:00Z').getTime()) || new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) !== v) {
    throw new ValidationError(`${key} must be a date (YYYY-MM-DD).`, key);
  }
  return v;
}

/** The `changes` object: present, an object, not empty, known fields only, each of the stated type. */
export function requireChanges(body: Body, spec: Record<string, 'int' | 'number' | 'text' | 'nullableInt' | 'nullableText'>): Body {
  const changes = body.changes;
  if (!isObject(changes)) throw new ValidationError('changes must be an object of fields to set.', 'changes');
  const keys = Object.keys(changes);
  if (!keys.length) throw new ValidationError(`Nothing to change. Editable fields: ${Object.keys(spec).join(', ')}.`, 'changes');
  for (const k of keys) {
    const kind = spec[k];
    if (!kind) throw new ValidationError(`"${k}" cannot be edited. Editable fields: ${Object.keys(spec).join(', ')}.`, `changes.${k}`);
    checkValue(changes[k], kind, `changes.${k}`, k);
  }
  return changes;
}

export function checkValue(v: unknown, kind: 'int' | 'number' | 'text' | 'nullableInt' | 'nullableText', field: string, name: string): void {
  if (kind === 'nullableInt' || kind === 'nullableText') {
    if (v === null) return;
    kind = kind === 'nullableInt' ? 'int' : 'text';
  }
  if (kind === 'int') {
    if (typeof v !== 'number' || !Number.isInteger(v)) throw new ValidationError(`${name} must be a whole number.`, field);
  } else if (kind === 'number') {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new ValidationError(`${name} must be a number.`, field);
  } else if (typeof v !== 'string') {
    throw new ValidationError(`${name} must be text.`, field);
  }
}

export function ok(result: EditResult<unknown, unknown>, status = 200): Response {
  return Response.json({ ok: true, ...result }, { status, headers: NO_STORE });
}

export function fail(err: unknown): Response {
  const e = err as { name?: string; code?: string; message?: string; field?: string; limit?: number };
  if (e?.name === 'ValidationError' || e?.code === 'validation') {
    return Response.json({ ok: false, error: { code: 'validation', message: e.message ?? 'That input is not valid.', ...(e.field ? { field: e.field } : {}) } }, { status: 400, headers: NO_STORE });
  }
  if (e?.name === 'EditLimitError' || e?.code === 'edit_limit') {
    return Response.json({ ok: false, error: { code: 'edit_limit', message: e.message ?? 'The daily limit on saved changes has been reached.' } }, { status: 429, headers: NO_STORE });
  }
  if (!process.env.DATABASE_URL) {
    return Response.json({ ok: false, error: { code: 'database', message: 'The database is not configured (DATABASE_URL is not set). Nothing was saved.' } }, { status: 503, headers: NO_STORE });
  }
  console.error('[edit route]', err);
  const dbDown = /ECONNREFUSED|ENOTFOUND|timeout|terminat|does not exist/i.test(e?.message ?? '');
  return Response.json(
    { ok: false, error: { code: dbDown ? 'database' : 'server', message: dbDown ? 'The database could not be reached. Nothing was saved.' : 'Something went wrong on the server. Nothing was saved.' } },
    { status: dbDown ? 503 : 500, headers: NO_STORE },
  );
}

/** Wraps a handler so every edit route answers in the same shape. */
export function editRoute(handler: (body: Body, req: Request) => Promise<EditResult<unknown, unknown>>, status = 200) {
  return async (req: Request): Promise<Response> => {
    try {
      const body = await readBody(req);
      return ok(await handler(body, req), status);
    } catch (err) {
      return fail(err);
    }
  };
}
