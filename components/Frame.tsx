// The page frame: brand, navigation, and the bar that always says which copy of the data and which date is on screen.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { getDataVersion } from '@/lib/metrics';
import { dateTime, dayLong, num } from '@/lib/format';
import { href, workspaceLabel } from '@/lib/scope';
import type { View } from '@/lib/scope';
import ActionButton from '@/components/ActionButton';
import DateControl from '@/components/DateControl';
import { safely } from '@/components/server';
import type { Problem } from '@/components/server';

const NAV: { path: string; label: string }[] = [
  { path: '/', label: 'Overview' },
  { path: '/campaigns', label: 'Campaigns' },
  { path: '/diagnose', label: 'Diagnose' },
  { path: '/execute', label: 'Execute' },
  { path: '/data', label: 'Data' },
];

interface FrameProps {
  view: View;
  /** Path of the current page, used by the date control and the copy switch. */
  path: string;
  /** Page state to keep when the date or the copy changes (filters, selected channel). */
  extra?: Record<string, string>;
  title: string;
  intro?: ReactNode;
  children: ReactNode;
}

export default async function Frame({ view, path, extra = {}, title, intro, children }: FrameProps) {
  const version = await safely(() => getDataVersion({ workspace: view.workspace, asOf: view.asOf }));
  const v = version.ok ? version.data : null;
  const live = view.workspace === 'live';
  const section = '/' + (path.split('/')[1] ?? '');
  const other = live ? 'original' : 'live';

  return (
    <div className="frame">
      <header className="top">
        <div className="brand-row">
          <Link href={href('/', view)} className="brand">
            Turnout Desk
          </Link>
          <nav aria-label="Screens">
            <ul>
              {NAV.map((n) => (
                <li key={n.path}>
                  <Link href={href(n.path, view)} aria-current={section === n.path ? 'page' : undefined}>
                    {n.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </div>
        <div className={`scope-bar ${live ? 'live' : 'original'}`} role="region" aria-label="What you are viewing">
          <div className="scope-item">
            <span className="scope-label">Viewing:</span> <strong>{workspaceLabel(view.workspace)}</strong>
            <span className="scope-hint">{live ? '(editable)' : '(locked)'}</span>
            <Link className="btn small" href={href(path, { ...view, workspace: other }, extra)}>
              Switch to the {other === 'live' ? 'Working copy' : 'Original data'}
            </Link>
          </div>
          <div className="scope-item">
            <span className="scope-label">Data as of</span> <strong>{dayLong(view.asOf)}</strong>
            <DateControl view={view} path={path} extra={extra} />
          </div>
          <div className="scope-item">
            <span className="scope-label">Data version</span> <strong data-testid="data-version">{v ? num(v.dataVersion) : 'n/a'}</strong>
          </div>
          <div className="scope-item">
            <span className="scope-label">AI wording</span> <strong>{view.ai === 'off' ? 'off (instant answers)' : 'on'}</strong>
            <Link className="btn small" href={href(path, { ...view, ai: view.ai === 'off' ? 'on' : 'off' }, extra)}>
              Switch {view.ai === 'off' ? 'on' : 'off'}
            </Link>
          </div>
        </div>
        {live ? (
          <div className="banner live-banner" role="status">
            <span>
              <strong>Working copy.</strong>{' '}
              {v ? (
                <>
                  <span data-testid="edits-since">{num(v.editsSinceReset)}</span> {v.editsSinceReset === 1 ? 'edit' : 'edits'} since Original
                  {v.lastEditAt ? <>; last edit {dateTime(v.lastEditAt)}</> : <>; no edits yet</>}. Edits stay until someone resets them. Tasks and the edit log are kept on reset.
                </>
              ) : (
                'The number of edits could not be read.'
              )}
            </span>
            <ActionButton
              endpoint="/api/edits/reset"
              payload={{ confirm: true }}
              label="Reset to Original"
              busyLabel="Resetting"
              doneText="Reset to Original"
              confirmText="Reset the Working copy to the Original? Every edit to the data, goals, assumptions and campaign fields is discarded, and stopped channels that were reopened are stopped again. Tasks and the edit log are kept."
              className="btn small danger"
            />
          </div>
        ) : null}
        {view.notice ? (
          <div className="banner notice" role="status">
            {view.notice}
          </div>
        ) : null}
      </header>
      <main id="main" tabIndex={-1}>
        <div className="page-head">
          <h1>{title}</h1>
          {intro ? <p className="intro">{intro}</p> : null}
        </div>
        {children}
      </main>
      <footer className="foot">
        Every number on this page is computed when the page is opened, from the {workspaceLabel(view.workspace)} as of {dayLong(view.asOf)}. Nothing later than that day is counted unless a line says so.
      </footer>
    </div>
  );
}

export function ProblemBox({ problem }: { problem: Problem }) {
  return (
    <section className="card problem" role="alert">
      <h2>{problem.title}</h2>
      <p>{problem.detail}</p>
    </section>
  );
}

/** "Switch to the Working copy to edit", keeping the date and the page. */
export function EditLock({ view, path, extra, what }: { view: View; path: string; extra?: Record<string, string>; what?: string }) {
  return (
    <p className="edit-lock">
      The Original is locked. <Link href={href(path, { ...view, workspace: 'live' }, extra)}>Switch to the Working copy to edit</Link>
      {what ? ` ${what}` : ''}.
    </p>
  );
}

export function Kind({ kind }: { kind: string }) {
  return <span className={`kind kind-${kind}`}>{kind}</span>;
}
