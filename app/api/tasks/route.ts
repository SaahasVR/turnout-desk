// GET  /api/tasks?status=&campaignId=&owner=&source=&dueBy=      -> { ok, tasks, byStatus, dataVersion }
// POST /api/tasks  { title, owner?, dueDate?, campaignId?, status?, source?, evidence? }  -> 201, the edit result (after = the task)
import { createTask } from '@/lib/edits';
import { TASK_SOURCES, TASK_STATUSES, ValidationError, listTasks } from '@/lib/metrics';
import type { TaskFilter, TaskSource, TaskStatus } from '@/lib/metrics';
import { DEFAULT_VIEW } from '@/lib/scope';
import { editRoute, fail, onlyKeys, optionalString, requireDay, requireString } from '../_lib/http';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const q = new URL(req.url).searchParams;
    const filter: TaskFilter = {};
    const status = q.get('status');
    if (status) {
      if (!TASK_STATUSES.includes(status as TaskStatus)) throw new ValidationError(`status must be one of: ${TASK_STATUSES.join(', ')}.`, 'status');
      filter.status = status as TaskStatus;
    }
    const source = q.get('source');
    if (source) {
      if (!TASK_SOURCES.includes(source as TaskSource)) throw new ValidationError(`source must be one of: ${TASK_SOURCES.join(', ')}.`, 'source');
      filter.source = source as TaskSource;
    }
    if (q.get('campaignId')) filter.campaignId = q.get('campaignId')!.slice(0, 80);
    if (q.get('owner')) filter.owner = q.get('owner')!.slice(0, 80);
    if (q.get('dueBy')) filter.dueBy = requireDay({ dueBy: q.get('dueBy') }, 'dueBy');
    const r = await listTasks({ workspace: 'live', asOf: DEFAULT_VIEW.asOf }, filter);
    return Response.json({ ok: true, tasks: r.tasks, byStatus: r.byStatus, dataVersion: r.meta.dataVersion }, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return fail(err);
  }
}

export const POST = editRoute(async (body) => {
  onlyKeys(body, ['title', 'owner', 'dueDate', 'campaignId', 'status', 'source', 'evidence']);
  const title = requireString(body, 'title', 200);
  const owner = optionalString(body, 'owner', 80);
  const campaignId = optionalString(body, 'campaignId', 80);
  const dueDate = body.dueDate == null || body.dueDate === '' ? null : requireDay(body, 'dueDate');
  if (body.status != null && !TASK_STATUSES.includes(body.status as TaskStatus)) throw new ValidationError(`status must be one of: ${TASK_STATUSES.join(', ')}.`, 'status');
  if (body.source != null && !TASK_SOURCES.includes(body.source as TaskSource)) throw new ValidationError(`source must be one of: ${TASK_SOURCES.join(', ')}.`, 'source');
  return createTask({
    title,
    owner: owner ?? null,
    dueDate,
    campaignId: campaignId ? campaignId : null,
    status: (body.status as TaskStatus | undefined) ?? undefined,
    source: (body.source as TaskSource | undefined) ?? undefined,
    evidence: body.evidence,
  });
}, 201);
