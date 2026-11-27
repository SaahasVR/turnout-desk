'use client';

// Runs the instant-answer evaluation from the browser, one category per request so no request runs long.
import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function EvalRunner({ categories }: { categories: string[] }) {
  const router = useRouter();
  const [state, setState] = useState<'idle' | 'running' | 'done' | 'failed'>('idle');
  const [progress, setProgress] = useState<string[]>([]);

  const run = async () => {
    setState('running');
    setProgress([]);
    let failed = false;
    for (const category of categories) {
      try {
        const res = await fetch('/api/usher/eval', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ category }) });
        const body = (await res.json()) as { total?: { n: number; passed: number; skipped: number }; error?: string };
        if (!res.ok || !body.total) { failed = true; setProgress((p) => [...p, `${category}: could not run (${body.error ?? res.status})`]); }
        else { const t = body.total; setProgress((p) => [...p, `${category}: ${t.passed} of ${t.n - t.skipped} passed${t.skipped ? `, ${t.skipped} skipped` : ''}`]); }
      } catch {
        failed = true;
        setProgress((p) => [...p, `${category}: could not reach the server`]);
      }
    }
    setState(failed ? 'failed' : 'done');
    router.refresh();
  };

  return (
    <div style={{ margin: '16px 0' }}>
      <button type="button" onClick={run} disabled={state === 'running'} style={{ border: '1px solid #000000', background: '#000000', color: '#fff', borderRadius: 6, padding: '8px 14px', font: 'inherit', fontWeight: 600, cursor: state === 'running' ? 'wait' : 'pointer' }}>
        {state === 'running' ? 'Running…' : 'Run the instant-answer evaluation now'}
      </button>
      {progress.length > 0 && (
        <ul style={{ margin: '10px 0 0', paddingLeft: 18 }} aria-live="polite">
          {progress.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
      {state === 'done' && <p style={{ margin: '8px 0 0' }}>Finished. The table below shows this run.</p>}
      {state === 'failed' && <p style={{ margin: '8px 0 0', color: '#a12a2a' }}>Some categories could not run; the table shows what completed.</p>}
    </div>
  );
}
