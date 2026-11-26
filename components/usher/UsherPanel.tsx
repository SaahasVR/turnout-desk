'use client';

// Usher, the analyst panel. Docked on the right; opened with the "Ask Usher" button.
// It sends each question to POST /api/usher together with the context of the previous turn (the server keeps no
// session), shows the answer with its evidence, and writes nothing until the visitor confirms a proposal.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import type { Fact, Proposal, UsherContext, UsherResponse } from '@/lib/usher/types';
import styles from './UsherPanel.module.css';

export interface UsherPanelProps {
  workspace?: 'original' | 'live';
  asOf?: string;
  /** Start opened (default: closed, unless the address carries a question in "q" or "usher=open"). */
  defaultOpen?: boolean;
}

type Message =
  | { id: number; role: 'user'; text: string }
  | { id: number; role: 'usher'; text: string; response?: UsherResponse; proposalState?: 'open' | 'confirmed' | 'declined' | 'working' | 'failed'; isError?: boolean }
  | { id: number; role: 'note'; text: string };

const STARTERS = ['How many people actually attended the festival?', 'Which channels are stopped today?', 'What should we scale, change or stop?'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const plainDate = (iso: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : iso;
};
const copyName = (w: string): string => (w === 'live' ? 'Working copy' : 'Original data');
const KIND_WORDS: Record<string, string> = { data: 'data', target: 'target', assumption: 'assumption', derived: 'calculated', user: 'you typed' };
const TOOL_WORDS: Record<string, string> = {
  get_funnel: 'funnel totals', get_targets_and_pace: 'goals and budget', get_campaign_metrics: 'channel figures', compare_campaigns: 'channel comparison',
  get_weekly_channel: 'weekly channel figures', get_stop_rule: 'stop-rule readings', get_release_test: 'release test', get_leak_ledger: 'where registrants were lost',
  get_exclusions: 'data-quality counts', get_assumptions: 'assumptions table', query_measure: 'measure query', calculate: 'arithmetic on the figures above',
  simulate_reallocation: 'what-if estimate', plan_targets: 'target ladder', list_tasks: 'task list', describe_data: 'data dictionary and known gaps',
  propose_task: 'task proposal', propose_change: 'change proposal',
};

function showValue(f: Fact): string {
  const v = f.value;
  if (v === null || v === undefined) return 'no value';
  if (typeof v === 'string') return f.unit === 'date' ? plainDate(v) : v;
  const d = f.decimals ?? (f.unit === 'share' ? 1 : f.unit === 'ratio' ? 2 : Number.isInteger(v) || Math.abs(v) >= 100 ? 0 : 1);
  const grouped = (n: number, dec: number) => {
    const [w, fr] = Math.abs(n).toFixed(dec).split('.');
    const whole = w.length <= 3 ? w : w.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + w.slice(-3);
    return (n < 0 ? '-' : '') + whole + (fr ? '.' + fr : '');
  };
  if (f.unit === 'inr' || f.unit === 'inr_per_unit') return 'Rs ' + grouped(v, d);
  if (f.unit === 'share') return (v * 100).toFixed(d) + '%';
  if (f.unit === 'ratio') return v.toFixed(d) + ' times';
  return grouped(v, d);
}

function AnswerText({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (bullets.length) blocks.push(<ul key={`u${blocks.length}`}>{bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>);
    bullets = [];
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (/^[-*•]\s+/.test(line)) bullets.push(line.replace(/^[-*•]\s+/, '').replace(/\*\*/g, ''));
    else { flush(); blocks.push(<p key={`p${blocks.length}`}>{line.replace(/\*\*/g, '')}</p>); }
  }
  flush();
  return <>{blocks}</>;
}

function Evidence({ r }: { r: UsherResponse }) {
  const e = r.evidence;
  const tools = [...new Set(e.tools.map((t) => TOOL_WORDS[t.tool] ?? t.tool))];
  const rows = Object.entries(e.rowCounts);
  return (
    <details className={styles.evidence}>
      <summary>
        Evidence: {tools.length ? tools.join(', ') : 'no data read'} · data up to {plainDate(e.asOf)} · {copyName(e.workspace)} · data version {e.dataVersion} · {r.mode === 'ai' ? 'AI wording' : 'Instant answer'}
      </summary>
      <div className={styles.evBody}>
        <p>{r.modeNote}</p>
        {e.facts.length > 0 && (
          <>
            <h4>Figures used</h4>
            <table className={styles.facts}>
              <tbody>
                {e.facts.map((f) => (
                  <tr key={f.id}>
                    <td>{f.label}{f.formula ? <><br /><span className={styles.sub}>{f.formula}</span></> : null}</td>
                    <td>{showValue(f)}</td>
                    <td><span className={`${styles.tag} ${styles[`tag_${f.kind}`] ?? ''}`}>{KIND_WORDS[f.kind] ?? f.kind}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {r.assumptions.length > 0 && (<><h4>Assumptions</h4><ul>{r.assumptions.map((a, i) => <li key={i}>{a}</li>)}</ul></>)}
        {r.caveats.length > 0 && (<><h4>Caveats</h4><ul>{r.caveats.map((a, i) => <li key={i}>{a}</li>)}</ul></>)}
        {e.filters.length > 0 && (<><h4>How the data was filtered</h4><ul>{e.filters.map((a, i) => <li key={i}>{a}</li>)}</ul></>)}
        {rows.length > 0 && (<><h4>Rows read</h4><p>{rows.map(([k, v]) => `${k}: ${v.toLocaleString('en-IN')}`).join(' · ')}</p></>)}
        {e.tools.length > 0 && (<><h4>Calculations run</h4><ul>{e.tools.map((t, i) => <li key={i}>{TOOL_WORDS[t.tool] ?? t.tool}{Object.keys(t.args).length ? ` (${JSON.stringify(t.args)})` : ''}</li>)}</ul></>)}
      </div>
    </details>
  );
}

function ProposalCard({ proposal, state, onDecide }: { proposal: Proposal; state: string; onDecide: (d: 'confirm' | 'decline') => void }) {
  const busy = state === 'working';
  const p = proposal.payload as Record<string, unknown>;
  return (
    <div className={styles.proposal}>
      <h4>{proposal.type === 'task' ? 'Proposed task' : 'Proposed change to the Working copy'} (not saved yet)</h4>
      {proposal.type === 'task' ? (
        <dl>
          <dt>Title</dt><dd>{String(p.title)}</dd>
          <dt>Owner</dt><dd>{p.owner ? String(p.owner) : 'not set'}</dd>
          <dt>Due</dt><dd>{p.dueDate ? plainDate(String(p.dueDate)) : 'not set'}</dd>
          <dt>Campaign</dt><dd>{p.campaignName ? String(p.campaignName) : p.campaignId ? String(p.campaignId) : 'none'}</dd>
        </dl>
      ) : (
        <p>{proposal.summary}</p>
      )}
      {proposal.evidenceSnapshot.facts.length > 0 && (
        <details className={styles.evidence}>
          <summary>Evidence saved with it ({proposal.evidenceSnapshot.facts.length} figures, data up to {plainDate(proposal.evidenceSnapshot.asOf)}, data version {proposal.evidenceSnapshot.dataVersion})</summary>
          <div className={styles.evBody}>
            <table className={styles.facts}><tbody>
              {proposal.evidenceSnapshot.facts.map((f) => (
                <tr key={f.id}><td>{f.label}</td><td>{f.shown}</td><td><span className={`${styles.tag} ${styles[`tag_${f.kind}`] ?? ''}`}>{KIND_WORDS[f.kind] ?? f.kind}</span></td></tr>
              ))}
            </tbody></table>
          </div>
        </details>
      )}
      {state === 'open' || state === 'working' || state === 'failed' ? (
        <div className={styles.actions} style={{ marginTop: 8 }}>
          <button type="button" className={styles.confirm} disabled={busy} onClick={() => onDecide('confirm')}>{busy ? 'Saving…' : 'Confirm'}</button>
          <button type="button" className={styles.decline} disabled={busy} onClick={() => onDecide('decline')}>Decline</button>
        </div>
      ) : (
        <p className={styles.sub}>{state === 'confirmed' ? 'Confirmed and saved.' : 'Declined. Nothing was saved.'}</p>
      )}
    </div>
  );
}

export default function UsherPanel({ workspace = 'original', asOf = '2025-04-20', defaultOpen = false }: UsherPanelProps) {
  const router = useRouter();
  const [open, setOpen] = useState(defaultOpen);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [aiOn, setAiOn] = useState(true);
  const [aiConfigured, setAiConfigured] = useState<boolean | null>(null);
  const [aiAvailable, setAiAvailable] = useState(false);
  const contextRef = useRef<UsherContext | null>(null);
  const idRef = useRef(1);
  const scopeRef = useRef({ workspace, asOf });
  const sentFromAddress = useRef(false);
  const logRef = useRef<HTMLDivElement>(null);
  const nextId = () => idRef.current++;
  const aiOnRef = useRef(aiOn);
  useEffect(() => { aiOnRef.current = aiOn; }, [aiOn]);

  const ask = useCallback(async (question: string, opts: { ai?: boolean } = {}) => {
    const q = question.trim();
    if (!q) return;
    const scope = scopeRef.current;
    setBusy(true);
    setMessages((m) => [...m, { id: nextId(), role: 'user', text: q }]);
    try {
      const res = await fetch('/api/usher', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: q, workspace: scope.workspace, asOf: scope.asOf, context: contextRef.current, ai: opts.ai ?? aiOnRef.current }),
      });
      const body = (await res.json()) as UsherResponse & { error?: string };
      if (!res.ok || body.error) {
        setMessages((m) => [...m, { id: nextId(), role: 'usher', text: body.error ?? 'Usher could not answer just now. Nothing was guessed.', isError: true }]);
      } else {
        contextRef.current = body.context;
        setMessages((m) => [
          // a proposal that was still open is settled by the next turn (yes, no, or a new question)
          ...m.map((x) => (x.role === 'usher' && x.proposalState === 'open' ? { ...x, proposalState: body.outcome === 'confirmed' ? ('confirmed' as const) : ('declined' as const) } : x)),
          { id: nextId(), role: 'usher', text: body.answer, response: body, proposalState: body.proposal ? 'open' : undefined },
        ]);
        if (body.written) { router.refresh(); window.dispatchEvent(new CustomEvent('turnout:data-changed', { detail: body.written })); }
      }
    } catch {
      setMessages((m) => [...m, { id: nextId(), role: 'usher', text: 'Usher could not be reached. Check the connection and ask again.', isError: true }]);
    } finally {
      setBusy(false);
    }
  }, [router]);

  // the data copy or the date changed on the dashboard: later questions use the new view
  useEffect(() => {
    const prev = scopeRef.current;
    if (prev.workspace !== workspace || prev.asOf !== asOf) {
      scopeRef.current = { workspace, asOf };
      setMessages((m) => (m.length ? [...m, { id: nextId(), role: 'note', text: `Now viewing ${copyName(workspace)}, data up to ${plainDate(asOf)}. Ask again to see the answer for this view.` }] : m));
    }
  }, [workspace, asOf]);

  // read the address once: ai=off switches AI wording off, q is sent as the first question
  useEffect(() => {
    if (sentFromAddress.current) return;
    sentFromAddress.current = true;
    const params = new URLSearchParams(window.location.search);
    const off = params.get('ai') === 'off';
    if (off) { setAiOn(false); aiOnRef.current = false; }
    if (params.get('usher') === 'open') setOpen(true);
    fetch('/api/usher').then((r) => r.json()).then((s: { aiConfigured?: boolean; aiAvailable?: boolean }) => { setAiConfigured(!!s.aiConfigured); setAiAvailable(!!s.aiAvailable); }).catch(() => setAiConfigured(false));
    const q = params.get('q');
    if (q && q.trim()) { setOpen(true); void ask(q, { ai: !off }); }
  }, [ask]);

  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [messages, busy]);

  const decide = async (messageId: number, proposal: Proposal, decision: 'confirm' | 'decline') => {
    setMessages((m) => m.map((x) => (x.id === messageId && x.role === 'usher' ? { ...x, proposalState: 'working' } : x)));
    try {
      const res = await fetch('/api/usher/confirm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ proposal, decision, workspace: scopeRef.current.workspace }) });
      const body = (await res.json()) as { written?: boolean; message?: string; error?: string; dataVersion?: number };
      const ok = res.ok && !body.error;
      if (contextRef.current) contextRef.current = { ...contextRef.current, pendingProposal: ok ? null : contextRef.current.pendingProposal };
      setMessages((m) => [
        ...m.map((x) => (x.id === messageId && x.role === 'usher' ? { ...x, proposalState: ok ? (decision === 'confirm' ? ('confirmed' as const) : ('declined' as const)) : ('failed' as const) } : x)),
        { id: nextId(), role: 'usher', text: ok ? `${body.message ?? 'Done.'}${body.written && body.dataVersion != null ? ` Data version is now ${body.dataVersion}.` : ''}` : `Nothing was saved: ${body.error ?? 'the change could not be written.'}`, isError: !ok },
      ]);
      if (ok && body.written) { router.refresh(); window.dispatchEvent(new CustomEvent('turnout:data-changed', { detail: body })); }
    } catch {
      setMessages((m) => m.map((x) => (x.id === messageId && x.role === 'usher' ? { ...x, proposalState: 'failed' } : x)));
    }
  };

  const onSubmit = (e: FormEvent) => { e.preventDefault(); if (!busy && input.trim()) { const q = input; setInput(''); void ask(q); } };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!busy && input.trim()) { const q = input; setInput(''); void ask(q); } } };

  const lastResponse = [...messages].reverse().find((m) => m.role === 'usher' && m.response) as Extract<Message, { role: 'usher' }> | undefined;
  const chips = lastResponse?.response?.suggestions?.length ? lastResponse.response.suggestions : STARTERS;
  const modeLabel = aiConfigured === false ? 'Instant answers (no AI key is configured)' : !aiOn ? 'Instant answers' : aiAvailable ? 'AI wording on' : 'Instant answers (daily AI limit reached)';

  if (!open) {
    return <button type="button" className={styles.launcher} onClick={() => setOpen(true)} aria-label="Open Usher, the analyst">Ask Usher</button>;
  }
  return (
    <aside className={styles.panel} aria-label="Usher, the analyst">
      <div className={styles.head}>
        <div>
          <h2 className={styles.title}>Usher</h2>
          <p className={styles.sub}>Answers from this desk's data only. Viewing {copyName(workspace)}, data up to {plainDate(asOf)}.</p>
        </div>
        <button type="button" className={styles.close} onClick={() => setOpen(false)} aria-label="Close Usher">Close</button>
      </div>
      <div className={styles.modeRow}>
        <span>{modeLabel}</span>
        <button type="button" className={styles.toggle} role="switch" aria-checked={aiOn && aiConfigured !== false} disabled={aiConfigured === false} onClick={() => setAiOn((v) => !v)} title={aiConfigured === false ? 'No AI key is configured, so Usher gives instant answers.' : 'Instant answers are computed without any AI model. AI wording only rephrases; every number is still checked against the data.'}>
          <span className={`${styles.dot} ${aiOn && aiConfigured !== false ? styles.dotOn : ''}`} aria-hidden="true" />
          AI wording {aiOn && aiConfigured !== false ? 'on' : 'off'}
        </button>
      </div>
      <div className={styles.log} ref={logRef} aria-live="polite">
        {messages.length === 0 && (
          <p className={styles.empty}>Ask about registrations, attendance, spend, goals, the stop rule, or ask me to create a task. Every number comes from the same calculations as the dashboard, and each answer shows its evidence.</p>
        )}
        {messages.map((m) => {
          if (m.role === 'user') return <div key={m.id} className={styles.user}>{m.text}</div>;
          if (m.role === 'note') return <div key={m.id} className={styles.note}>{m.text}</div>;
          const r = m.response;
          return (
            <div key={m.id} className={styles.bot}>
              <div className={`${styles.answer} ${r?.outcome === 'cannot_answer' ? styles.refusal : ''} ${m.isError ? styles.error : ''}`}>
                <AnswerText text={m.text} />
              </div>
              {r?.proposal && <ProposalCard proposal={r.proposal} state={m.proposalState ?? 'open'} onDecide={(d) => void decide(m.id, r.proposal as Proposal, d)} />}
              {r && <Evidence r={r} />}
            </div>
          );
        })}
        {busy && <div className={styles.note}>Working it out…</div>}
      </div>
      <div className={styles.chips}>
        {chips.slice(0, 3).map((c) => (
          <button key={c} type="button" className={styles.chip} disabled={busy} onClick={() => void ask(c)}>{c}</button>
        ))}
      </div>
      <form className={styles.form} onSubmit={onSubmit}>
        <textarea className={styles.input} rows={1} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKey} placeholder="Ask a question about the campaign data" aria-label="Your question" maxLength={600} />
        <button type="submit" className={styles.send} disabled={busy || !input.trim()}>Ask</button>
      </form>
    </aside>
  );
}

export { UsherPanel };
