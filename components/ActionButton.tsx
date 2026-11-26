'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

interface Props {
  endpoint: string;
  method?: 'POST' | 'PATCH';
  payload: Record<string, unknown>;
  label: string;
  busyLabel?: string;
  /** Ask before doing it. */
  confirmText?: string;
  /** Optional free-text reason collected with a prompt and sent under this key. */
  reasonKey?: string;
  reasonPrompt?: string;
  doneText?: string;
  /** Go here afterwards instead of refreshing in place. */
  goTo?: string;
  className?: string;
}

/** A button that posts one change, shows the new data version or the error beside it, and refreshes the page's numbers. */
export default function ActionButton({ endpoint, method = 'POST', payload, label, busyLabel, confirmText, reasonKey, reasonPrompt, doneText, goTo, className }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function run() {
    if (confirmText && !window.confirm(confirmText)) return;
    const body: Record<string, unknown> = { ...payload };
    if (reasonKey) {
      const reason = window.prompt(reasonPrompt ?? 'Reason (optional)', '');
      if (reason === null) return;
      if (reason.trim()) body[reasonKey] = reason.trim();
    }
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await fetch(endpoint, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        setError(json?.error?.message ?? `Could not save (HTTP ${res.status}).`);
      } else {
        setDone(`${doneText ?? 'Saved'}. Data version ${json.dataVersion}.`);
        if (goTo) router.push(goTo);
        router.refresh();
      }
    } catch {
      setError('Could not reach the server. Nothing was saved.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="action">
      <button type="button" className={className ?? 'btn small'} onClick={run} disabled={busy}>
        {busy ? (busyLabel ?? 'Saving') : label}
      </button>
      {error ? (
        <span className="field-error" role="alert">
          {error}
        </span>
      ) : null}
      {done ? (
        <span className="saved" role="status">
          {done}
        </span>
      ) : null}
    </span>
  );
}
