// Server-side helpers shared by the pages.

export interface Problem {
  title: string;
  detail: string;
}

export type Loaded<T> = { ok: true; data: T } | { ok: false; problem: Problem };

export function describeProblem(err: unknown): Problem {
  const message = err instanceof Error ? err.message : String(err);
  if (!process.env.DATABASE_URL) {
    return {
      title: 'Database not configured',
      detail: 'DATABASE_URL is not set, so there are no numbers to show. Set it (see STATUS.md), run "npm run db:setup" and reload this page.',
    };
  }
  return {
    title: 'The database could not be read',
    detail: `The database is not reachable or not set up yet (${message}). Check DATABASE_URL, run "npm run db:setup" and reload this page.`,
  };
}

/** Runs a data load and turns any failure into a message the page can show instead of crashing. */
export async function safely<T>(fn: () => Promise<T>): Promise<Loaded<T>> {
  try {
    if (!process.env.DATABASE_URL) return { ok: false, problem: describeProblem(new Error('DATABASE_URL is not set')) };
    return { ok: true, data: await fn() };
  } catch (err) {
    return { ok: false, problem: describeProblem(err) };
  }
}
