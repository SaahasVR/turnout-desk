// Data: which copy is on screen, the edit log, the deck numbers checked against the live computation, and how
// each number is computed.
import Link from 'next/link';
import { METRIC_CATALOG, MEASURE_KEYS, getAuditLog, getDataVersion } from '@/lib/metrics';
import type { AuditEntry } from '@/lib/metrics';
import { dateTime, day, dayLong, inr, num, pct, plainValue } from '@/lib/format';
import { href, parseView, toScope } from '@/lib/scope';
import type { RawParams } from '@/lib/scope';
import ActionButton from '@/components/ActionButton';
import { loadDeckComparison } from '@/components/deck';
import type { DeckRow } from '@/components/deck';
import Frame, { Kind, ProblemBox } from '@/components/Frame';
import { safely } from '@/components/server';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Data' };

const ENTITY_WORDS: Record<string, string> = {
  daily_row: 'Daily row',
  target: 'Goals',
  campaign_meta: 'Channel fields',
  assumption: 'Setting',
  task: 'Task',
  channel_reopen: 'Stopped channel',
  workspace: 'Working copy',
};
const ACTION_WORDS: Record<string, string> = { update: 'changed', create: 'added', reopen: 'reopened', reset: 'reset to Original', seed: 'loaded' };
const UNIT_WORDS: Record<string, string> = { count: 'count', inr: 'rupees', share: 'percentage', inr_per_unit: 'rupees per unit' };

function words(key: string): string {
  return key.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The fields that differ between before and after, as "field: before -> after". */
function Changes({ e }: { e: AuditEntry }) {
  const before = isObj(e.before) ? e.before : null;
  const after = isObj(e.after) ? e.after : null;
  if (before && after) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]) && k !== 'updatedAt');
    if (!keys.length) return <span className="muted">no field changed</span>;
    return (
      <span className="diff">
        {keys.map((k, i) => (
          <span key={k}>
            {i ? '; ' : ''}
            {words(k)}: <del>{plainValue(before[k])}</del> <span className="arrow">to</span> <ins>{plainValue(after[k])}</ins>
          </span>
        ))}
      </span>
    );
  }
  if (after) {
    const keys = Object.keys(after).filter((k) => after[k] != null && !['evidence', 'createdAt', 'updatedAt', 'id'].includes(k));
    return (
      <span className="diff">
        <span className="muted">before: n/a; after: </span>
        {keys.map((k, i) => (
          <span key={k}>
            {i ? '; ' : ''}
            {words(k)}: <ins>{plainValue(after[k])}</ins>
          </span>
        ))}
      </span>
    );
  }
  return <span className="muted">n/a</span>;
}

function show(v: unknown, unit: string): string {
  if (v === undefined) return 'not in the file';
  if (v === null) return 'none';
  if (typeof v === 'number') {
    if (unit === 'ratio') return pct(v, 2);
    if (unit.startsWith('Rs')) return inr(v, Number.isInteger(v) ? 0 : 2);
    return num(v, Number.isInteger(v) ? 0 : 2);
  }
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return day(v);
  return String(v);
}

function DeckTable({ rows, grouped }: { rows: DeckRow[]; grouped: boolean }) {
  let lastGroup = '';
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">Figure</th>
          <th scope="col">Key in the deck file</th>
          <th scope="col" className="num">Deck value</th>
          <th scope="col" className="num">Computed now</th>
          <th scope="col">Check</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => {
          const head = grouped && r.group !== lastGroup;
          lastGroup = r.group;
          return [
            head ? (
              <tr key={`g-${r.group}`}>
                <th scope="colgroup" colSpan={5} style={{ background: 'var(--wash)' }}>
                  {r.group}
                </th>
              </tr>
            ) : null,
            <tr key={`${r.key}-${i}`} data-deck-key={r.key} data-match={r.match === null ? 'missing' : r.match ? 'yes' : 'no'}>
              <td className="wrap">
                {r.what}
                {r.unit && !['text', 'date', 'flag'].includes(r.unit) ? <span className="muted"> ({r.unit})</span> : null}
              </td>
              <td>
                <code>{r.key}</code>
              </td>
              <td className="num">{show(r.deck, r.unit)}</td>
              <td className="num">{show(r.live, r.unit)}</td>
              <td>{r.match === null ? <span className="muted">not in the deck file</span> : r.match ? <span className="match">match</span> : <span className="mismatch">MISMATCH</span>}</td>
            </tr>,
          ];
        })}
      </tbody>
    </table>
  );
}

export default async function DataPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const view = parseView(await searchParams);
  const scope = toScope(view);
  const live = view.workspace === 'live';
  const loaded = await safely(async () => {
    const [version, log, deck] = await Promise.all([getDataVersion(scope), getAuditLog(scope, 200), loadDeckComparison()]);
    return { version, log, deck };
  });
  const title = 'Data';
  const intro = 'Two copies of the data: the Original, which is locked, and one Working copy that anyone can edit. Every edit is logged here with its before and after values.';
  if (!loaded.ok) {
    return (
      <Frame view={view} path="/data" title={title} intro={intro}>
        <ProblemBox problem={loaded.problem} />
      </Frame>
    );
  }
  const { version, log, deck } = loaded.data;

  return (
    <Frame view={view} path="/data" title={title} intro={intro}>
      <div className="grid two">
        <section className="card" aria-labelledby="copy-h">
          <h2 id="copy-h">Which copy of the data</h2>
          <table>
            <tbody>
              <tr>
                <th scope="row">Original data</th>
                <td className="wrap">Exactly as supplied. Locked: nothing can change it.</td>
                <td>{live ? <Link className="btn small" href={href('/data', { ...view, workspace: 'original' })}>View the Original data</Link> : <span className="chip ok">Viewing</span>}</td>
              </tr>
              <tr>
                <th scope="row">Working copy</th>
                <td className="wrap">
                  Starts as a copy of the Original. Edits stay until someone resets it. {num(version.editsSinceReset)} {version.editsSinceReset === 1 ? 'edit' : 'edits'} since Original
                  {version.lastEditAt ? `; last edit ${dateTime(version.lastEditAt)}` : ''}.
                </td>
                <td>{live ? <span className="chip ok">Viewing</span> : <Link className="btn small" href={href('/data', { ...view, workspace: 'live' })}>View the Working copy</Link>}</td>
              </tr>
            </tbody>
          </table>
          {live ? (
            <p>
              <ActionButton
                endpoint="/api/edits/reset"
                payload={{ confirm: true }}
                label="Reset to Original"
                busyLabel="Resetting"
                doneText="Reset to Original"
                confirmText="Reset the Working copy to the Original? Every edit to the data, goals, assumptions and campaign fields is discarded, and stopped channels that were reopened are stopped again. Tasks and the edit log are kept."
                className="btn small danger"
              />
            </p>
          ) : null}
        </section>
        <section className="card" aria-labelledby="ver-h">
          <h2 id="ver-h">Data version</h2>
          <table>
            <tbody>
              <tr><th scope="row">Data version</th><td className="num">{num(version.dataVersion)}</td><td className="wrap muted">Goes up by 1 with every saved change (edits, tasks, reopening, reset). The analyst quotes it with every answer.</td></tr>
              <tr><th scope="row">Edits since Original</th><td className="num">{num(version.editsSinceReset)}</td><td className="wrap muted">Saved changes to the Working copy since the last reset.</td></tr>
              <tr><th scope="row">Last edit</th><td className="num">{dateTime(version.lastEditAt)}</td><td></td></tr>
              <tr><th scope="row">Last reset</th><td className="num">{dateTime(version.lastResetAt)}</td><td></td></tr>
              <tr><th scope="row">Source data stamp</th><td className="num"><code>{version.seedVersion ?? 'n/a'}</code></td><td className="wrap muted">Identifies the exported source files the Original was loaded from.</td></tr>
            </tbody>
          </table>
        </section>
      </div>

      <section className="card" id="log" aria-labelledby="log-h">
        <h2 id="log-h">Edit log <span className="muted">(latest {num(log.entries.length)})</span></h2>
        <p className="sub">Every saved change, newest first, with the value before and after. The log is kept when the Working copy is reset.</p>
        <table>
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Who</th>
              <th scope="col">What</th>
              <th scope="col">Before and after</th>
              <th scope="col" className="num">Data version</th>
            </tr>
          </thead>
          <tbody>
            {log.entries.map((e) => (
              <tr key={e.id} data-audit={e.id}>
                <td>{dateTime(e.at)}</td>
                <td>{e.actor}</td>
                <td>
                  {ENTITY_WORDS[e.entity] ?? words(e.entity)} {e.entityId ? <code>{e.entityId}</code> : null} {ACTION_WORDS[e.action] ?? e.action}
                </td>
                <td className="wrap">
                  <Changes e={e} />
                </td>
                <td className="num">{num(e.dataVersion)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card" id="deck" aria-labelledby="deck-h">
        <h2 id="deck-h">Deck numbers</h2>
        {deck.fileError ? (
          <p className="field-error" role="alert">{deck.fileError}</p>
        ) : (
          <>
            <p className="sub">
              The figures the slides use, as stored in <code>deck/deck_numbers.json</code>{deck.fileNote ? ` (${deck.fileNote})` : ''}, beside the same figure computed just now from the Original data as of {dayLong(deck.baselineDay)}
              {deck.raiseDay ? ` (and as of ${dayLong(deck.raiseDay)} for the figures about the day the budget was raised)` : ''}. This table always reads the Original, whatever copy is on screen.
            </p>
            <p data-testid="deck-summary">
              <strong className={deck.mismatched ? 'mismatch' : 'match'}>
                {num(deck.matched)} of {num(deck.matched + deck.mismatched)} figures match
              </strong>
              {deck.mismatched ? `; ${num(deck.mismatched)} do not` : ''}
              {deck.missing ? `; ${num(deck.missing)} are not in the deck file` : ''}.
            </p>
            <DeckTable rows={deck.rows} grouped />
            <details style={{ marginTop: 10 }}>
              <summary>Every weekly stop-rule reading in the deck file ({num(deck.readingRows.length)} figures, {num(deck.readingRows.filter((r) => r.match === false).length)} mismatches)</summary>
              <DeckTable rows={deck.readingRows} grouped={false} />
            </details>
          </>
        )}
      </section>

      <section className="card" id="how" aria-labelledby="how-h">
        <h2 id="how-h">How these numbers are computed</h2>
        <ul className="plain">
          <li>Only external people are counted; internal, staff and test accounts are left out.</li>
          <li>A row repeated by an import retry is counted once.</li>
          <li>An attendee is a person with a check-in that was admitted and verified; each person counts once, however many days they came.</li>
          <li>Spend is net of credits and counted on the day of the activity. Registrations are counted on the day they were made (India time).</li>
          <li>&ldquo;Data as of&rdquo; a date means nothing dated later is counted, so an earlier date shows what was knowable then.</li>
          <li>Each figure is labelled data (counted from records), target (uses a goal) or assumption (uses a setting someone chose).</li>
        </ul>
        <table>
          <thead>
            <tr>
              <th scope="col">Measure</th>
              <th scope="col">How it is computed</th>
              <th scope="col">Label</th>
              <th scope="col">Shown as</th>
              <th scope="col">Better when</th>
            </tr>
          </thead>
          <tbody>
            {MEASURE_KEYS.map((k) => {
              const m = METRIC_CATALOG[k];
              return (
                <tr key={k}>
                  <th scope="row">{m.label}</th>
                  <td className="wrap">{m.formula}</td>
                  <td><Kind kind={m.kind} /></td>
                  <td>{UNIT_WORDS[m.unit] ?? m.unit}</td>
                  <td>{m.better ?? ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="note">
          The lines and plan figures behind the stop rule, the release test and the target ladder are listed, with their labels, under <Link href={href('/campaigns#assumptions', view)}>Campaigns, Settings</Link>.
        </p>
      </section>
    </Frame>
  );
}
