// PATCH /api/tasks/:id  { changes: { title?, owner?, dueDate?, campaignId?, status? } }
import { ValidationError, updateTask } from '@/lib/edits';
import type { TaskChanges } from '@/lib/edits';
import { fail, ok, onlyKeys, readBody, requireChanges } from '../../_lib/http';

export const dynamic = 'force-dynamic';

async function handle(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id: raw } = await ctx.params;
    if (!/^\d{1,9}$/.test(raw)) throw new ValidationError('The task id in the address must be a whole number.', 'id');
    const body = await readBody(req);
    onlyKeys(body, ['changes']);
    const changes = requireChanges(body, { title: 'text', owner: 'nullableText', dueDate: 'nullableText', campaignId: 'nullableText', status: 'text' });
    return ok(await updateTask({ id: Number(raw), changes: changes as TaskChanges }));
  } catch (err) {
    return fail(err);
  }
}

export const PATCH = handle;
export const POST = handle;
