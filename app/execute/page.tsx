// Execute: the task list. Who does what by when, for which channel, and the evidence a task was created on.
import Link from 'next/link';
import { TASK_STATUSES, listCampaigns, listTasks } from '@/lib/metrics';
import type { TaskFilter, TaskStatus } from '@/lib/metrics';
import { dateTime, day, dayLong, num } from '@/lib/format';
import { href, param, parseView, toScope } from '@/lib/scope';
import type { RawParams } from '@/lib/scope';
import Frame, { ProblemBox } from '@/components/Frame';
import RowEditor from '@/components/RowEditor';
import { safely } from '@/components/server';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Execute' };

const STATUS_WORDS: Record<TaskStatus, string> = { todo: 'To do', doing: 'Doing', done: 'Done', dropped: 'Dropped' };

export default async function ExecutePage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const params = await searchParams;
  const view = parseView(params);
  const scope = toScope(view);
  const statusRaw = param(params, 'status');
  const status = TASK_STATUSES.includes(statusRaw as TaskStatus) ? (statusRaw as TaskStatus) : null;
  const channelRaw = (param(params, 'channel') ?? '').slice(0, 80);

  const loaded = await safely(async () => {
    const campaigns = (await listCampaigns(scope)).campaigns;
    const channel = campaigns.find((c) => c.campaignId === channelRaw) ?? null;
    const filter: TaskFilter = {};
    if (status) filter.status = status;
    if (channel) filter.campaignId = channel.campaignId;
    const [tasks, all] = await Promise.all([listTasks(scope, filter), listTasks(scope)]);
    return { campaigns, channel, tasks, all };
  });
  const title = 'Execute';
  const intro = 'Tasks with an owner, a due date and a channel. A task proposed by the analyst keeps the numbers it was based on. Tasks are kept when the Working copy is reset.';
  const extra: Record<string, string> = {};
  if (status) extra.status = status;
  if (channelRaw) extra.channel = channelRaw;
  if (!loaded.ok) {
    return (
      <Frame view={view} path="/execute" extra={extra} title={title} intro={intro}>
        <ProblemBox problem={loaded.problem} />
      </Frame>
    );
  }
  const { campaigns, channel, tasks, all } = loaded.data;
  const channelOptions = [{ value: '', label: 'No channel' }, ...campaigns.map((c) => ({ value: c.campaignId, label: c.campaignName }))];
  const statusOptions = TASK_STATUSES.map((s) => ({ value: s, label: STATUS_WORDS[s] }));
  const open = (s: TaskStatus) => s === 'todo' || s === 'doing';
  const overdue = tasks.tasks.filter((t) => t.dueDate && t.dueDate < view.asOf && open(t.status));
  const link = (s: TaskStatus | null, c: string | null) => href('/execute', view, { status: s, channel: c });

  return (
    <Frame view={view} path="/execute" extra={extra} title={title} intro={intro}>
      <section className="card" aria-labelledby="new-h">
        <h2 id="new-h">Add a task</h2>
        <RowEditor
          endpoint="/api/tasks"
          wrap={null}
          mode="create"
          layout="form"
          rowLabel="New task"
          saveLabel="Add task"
          fields={[
            { name: 'title', label: 'Task', type: 'text', value: '', required: true, width: 44, placeholder: 'What needs doing' },
            { name: 'owner', label: 'Owner', type: 'text', value: '', width: 16 },
            { name: 'dueDate', label: 'Due date', type: 'date', value: '' },
            { name: 'campaignId', label: 'Channel', type: 'select', value: channel?.campaignId ?? '', options: channelOptions },
            { name: 'status', label: 'Status', type: 'select', value: 'todo', options: statusOptions },
          ]}
        />
      </section>

      <section className="card" aria-labelledby="tasks-h">
        <h2 id="tasks-h">
          Tasks <span className="muted">({num(tasks.tasks.length)} shown of {num(all.tasks.length)})</span>
        </h2>
        <div className="filters">
          <div className="group" role="group" aria-label="Filter by status">
            <span className="muted">Status:</span>
            <Link className={`btn small${status == null ? ' on' : ''}`} href={link(null, channel?.campaignId ?? null)} aria-current={status == null ? 'true' : undefined}>
              All ({num(all.tasks.length)})
            </Link>
            {TASK_STATUSES.map((s) => (
              <Link key={s} className={`btn small${status === s ? ' on' : ''}`} href={link(s, channel?.campaignId ?? null)} aria-current={status === s ? 'true' : undefined}>
                {STATUS_WORDS[s]} ({num(all.byStatus[s] ?? 0)})
              </Link>
            ))}
          </div>
          <div className="group" role="group" aria-label="Filter by channel">
            <span className="muted">Channel:</span>
            <Link className={`btn small${channel == null ? ' on' : ''}`} href={link(status, null)} aria-current={channel == null ? 'true' : undefined}>
              All
            </Link>
            {campaigns.map((c) => (
              <Link key={c.campaignId} className={`btn small${channel?.campaignId === c.campaignId ? ' on' : ''}`} href={link(status, c.campaignId)} aria-current={channel?.campaignId === c.campaignId ? 'true' : undefined}>
                {c.campaignName}
              </Link>
            ))}
          </div>
        </div>
        <p className="sub">
          A task is overdue when it is still open and its due date is before {dayLong(view.asOf)}, the date being viewed.{' '}
          {overdue.length ? <strong>{num(overdue.length)} overdue, highlighted.</strong> : 'None is overdue.'}
        </p>
        {tasks.tasks.length ? (
          <table>
            <thead>
              <tr>
                <th scope="col">No.</th>
                <th scope="col">Task</th>
                <th scope="col">Owner</th>
                <th scope="col">Due date</th>
                <th scope="col">Channel</th>
                <th scope="col">Status</th>
                <th scope="col"><span className="muted">Save</span></th>
                <th scope="col">Source</th>
                <th scope="col">Evidence when created</th>
              </tr>
            </thead>
            <tbody>
              {tasks.tasks.map((t) => {
                const late = Boolean(t.dueDate && t.dueDate < view.asOf && open(t.status));
                return (
                  <tr key={t.id} className={late ? 'overdue' : undefined} data-task={t.id} data-overdue={late ? 'yes' : 'no'}>
                    <th scope="row">
                      {t.id}
                      {late ? <span className="chip stop" style={{ marginLeft: 6 }}>Overdue</span> : null}
                    </th>
                    <RowEditor
                      endpoint={`/api/tasks/${t.id}`}
                      method="PATCH"
                      layout="cells"
                      rowLabel={`task ${t.id}`}
                      fields={[
                        { name: 'title', label: 'Task', type: 'textarea', value: t.title, required: true, width: 30 },
                        { name: 'owner', label: 'Owner', type: 'text', value: t.owner, width: 12 },
                        { name: 'dueDate', label: 'Due date', type: 'date', value: t.dueDate },
                        { name: 'campaignId', label: 'Channel', type: 'select', value: t.campaignId ?? '', options: channelOptions },
                        { name: 'status', label: 'Status', type: 'select', value: t.status, options: statusOptions },
                      ]}
                    />
                    <td>
                      {t.source === 'usher' ? <span className="chip change">Usher</span> : <span className="chip none">Manual</span>}
                      <div className="muted" style={{ fontSize: 11.5 }}>
                        added {dateTime(t.createdAt)}
                        {t.dueDate ? <>; due {day(t.dueDate)}</> : null}
                      </div>
                    </td>
                    <td className="wrap">
                      {t.evidence == null ? (
                        <span className="muted">{t.source === 'usher' ? 'none recorded' : 'n/a'}</span>
                      ) : (
                        <details>
                          <summary>Evidence snapshot</summary>
                          <pre>{typeof t.evidence === 'string' ? t.evidence : JSON.stringify(t.evidence, null, 2)}</pre>
                        </details>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="note">
            {all.tasks.length ? 'No task matches these filters.' : 'No tasks yet. Add one above, or ask the analyst to propose one.'}
          </p>
        )}
      </section>
    </Frame>
  );
}
