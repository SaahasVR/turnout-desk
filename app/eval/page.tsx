// /eval : results of the Usher evaluation set. Shows the offline run stored in the repository and the latest
// run made from this page, plus the latest AI-wording run against this deployment (stored per question).
import storedFile from '@/eval/results.instant.json';
import { getPool } from '@/lib/db';
import { CATEGORY_ORDER } from '@/lib/usher/eval';
import type { EvalReport, EvalResult } from '@/lib/usher/eval';
import EvalRunner from '@/components/usher/EvalRunner';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Usher evaluation · Turnout Desk' };

const offline = storedFile as unknown as EvalReport & { commit?: string };

async function inApp(): Promise<Record<string, EvalReport>> {
  try {
    const r = await getPool().query('select value from app.meta where key = $1', ['usher_eval_inapp']);
    return r.rows.length ? ((JSON.parse(r.rows[0].value) as { byCategory: Record<string, EvalReport> }).byCategory ?? {}) : {};
  } catch {
    return {};
  }
}

async function aiRun(): Promise<Record<string, EvalResult>> {
  try {
    const r = await getPool().query('select value from app.meta where key = $1', ['usher_eval_inapp_ai']);
    return r.rows.length ? (JSON.parse(r.rows[0].value) as Record<string, EvalResult>) : {};
  } catch {
    return {};
  }
}

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST';
const cell = { padding: '6px 10px', borderBottom: '1px solid #cccccc', textAlign: 'left' as const, verticalAlign: 'top' as const };

function Row({ r }: { r: EvalResult }) {
  return (
    <tr>
      <td style={cell}>{r.id}</td>
      <td style={cell}>{r.skipped ? 'skipped' : r.passed ? 'pass' : 'FAIL'}</td>
      <td style={cell}>
        <details>
          <summary>{r.question}</summary>
          <p style={{ whiteSpace: 'pre-wrap', margin: '6px 0' }}>{r.skipped ? r.skipReason : r.answer}</p>
          {r.failures.map((f, i) => <p key={i} style={{ color: '#a12a2a', margin: '2px 0' }}>Rule {f.rule}: {f.detail}</p>)}
          {r.trapsMatched.length > 0 && <p style={{ margin: '2px 0' }}>Trap matched: {r.trapsMatched.join('; ')}</p>}
          <p style={{ color: '#5c5c5c', margin: '2px 0', fontSize: 12 }}>Data up to {r.asOf} · {r.workspace === 'live' ? 'Working copy' : 'Original data'} · data version {r.dataVersion ?? 'n/a'} · {r.evidenceCard.tools.join(', ') || 'no data read'}</p>
        </details>
      </td>
    </tr>
  );
}

export default async function EvalPage() {
  const live = await inApp();
  const ai = Object.values(await aiRun());
  const aiCell = (rs: EvalResult[]) => (rs.length ? `${rs.filter((r) => r.passed).length} of ${rs.filter((r) => !r.skipped).length}` : 'not run');
  const liveCats = Object.keys(live);
  const liveResults = CATEGORY_ORDER.flatMap((c) => live[c]?.results ?? []);
  const shown = liveResults.length ? liveResults : offline.results;
  const failures = shown.filter((r) => !r.passed && !r.skipped);
  return (
    <main style={{ maxWidth: 980, margin: '32px auto', padding: '0 20px 80px' }}>
      <h1 style={{ marginBottom: 4 }}>Usher evaluation</h1>
      <p style={{ color: '#5c5c5c', marginTop: 0 }}>
        45 questions with expected answers computed from the original workbook by separate code. A question passes only if every scoring rule passes: the figures within tolerance, the required words, no forbidden figure, a refusal that names the missing field, and a task proposal that writes nothing before it is confirmed.
      </p>
      <EvalRunner categories={CATEGORY_ORDER} />
      <p style={{ color: '#5c5c5c', fontSize: 13 }}>
        The run asks every question with AI wording off. Task questions create a task after the confirming reply and then delete it (the change log keeps the entries). The five changed-data questions edit the Working copy and reset it afterwards; they run only when the Working copy has no saved edits, and are otherwise skipped so that nobody&apos;s edits are lost. A run takes about a minute.
      </p>
      <table style={{ borderCollapse: 'collapse', width: '100%', background: '#fff', border: '1px solid #cccccc' }}>
        <thead>
          <tr>
            <th style={cell}>Category</th><th style={cell}>Questions</th>
            <th style={cell}>Instant answers, offline run{offline.runAt ? ` (${when(offline.runAt)}${offline.commit ? `, commit ${offline.commit}` : ''})` : ''}</th>
            <th style={cell}>Instant answers, latest run from this page</th>
            <th style={cell}>AI wording on</th>
          </tr>
        </thead>
        <tbody>
          {CATEGORY_ORDER.map((c) => {
            const o = offline.byCategory.find((x) => x.category === c);
            const l = live[c]?.byCategory.find((x) => x.category === c);
            return (
              <tr key={c}>
                <td style={cell}>{c}</td>
                <td style={cell}>{o?.n ?? l?.n ?? ''}</td>
                <td style={cell}>{o ? `${o.passed} of ${o.n - o.skipped}` : 'not run'}</td>
                <td style={cell}>{l ? `${l.passed} of ${l.n - l.skipped}${l.skipped ? ` (${l.skipped} skipped)` : ''} · ${when(live[c].runAt)}` : 'not run yet'}{live[c]?.note ? <><br /><span style={{ color: '#8a5a00', fontSize: 12 }}>{live[c].note}</span></> : null}</td>
                <td style={cell}>{aiCell(ai.filter((r) => r.category === c))}</td>
              </tr>
            );
          })}
          <tr>
            <td style={{ ...cell, fontWeight: 600 }}>Total</td>
            <td style={cell}>{offline.total.n}</td>
            <td style={{ ...cell, fontWeight: 600 }}>{offline.total.passed} of {offline.total.n - offline.total.skipped}</td>
            <td style={{ ...cell, fontWeight: 600 }}>{liveCats.length ? `${liveResults.filter((r) => r.passed).length} of ${liveResults.filter((r) => !r.skipped).length}${liveCats.length < CATEGORY_ORDER.length ? ` (${liveCats.length} of ${CATEGORY_ORDER.length} categories run)` : ''}` : 'not run yet'}</td>
            <td style={{ ...cell, fontWeight: 600 }}>{aiCell(ai)}</td>
          </tr>
        </tbody>
      </table>
      <p style={{ color: '#5c5c5c', fontSize: 13 }}>
        The AI-wording column is the latest result for each question, run against this deployment with the live model (27 November 2026); model output varies between runs. The first full run scored 42 of 45; the README explains the three failures. With AI wording on, every number in an answer is still checked against the same figures, and an answer that fails the check is replaced by the instant answer.
      </p>
      <h2>Failures ({liveResults.length ? 'latest run from this page' : 'offline run'})</h2>
      {failures.length === 0 ? <p>None.</p> : (
        <table style={{ borderCollapse: 'collapse', width: '100%', background: '#fff', border: '1px solid #cccccc' }}><tbody>{failures.map((r) => <Row key={r.id} r={r} />)}</tbody></table>
      )}
      <h2>Every question ({liveResults.length ? 'latest run from this page' : 'offline run'})</h2>
      <table style={{ borderCollapse: 'collapse', width: '100%', background: '#fff', border: '1px solid #cccccc' }}>
        <thead><tr><th style={cell}>Id</th><th style={cell}>Result</th><th style={cell}>Question (open for the answer)</th></tr></thead>
        <tbody>{shown.map((r) => <Row key={r.id} r={r} />)}</tbody>
      </table>
    </main>
  );
}
