'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { href } from '@/lib/scope';
import type { View } from '@/lib/scope';

/** Recomputes the target ladder for another plan budget. Nothing is saved: the budget travels in the URL. */
export default function BudgetInput({ view, path, budget, extra }: { view: View; path: string; budget: number; extra: Record<string, string> }) {
  const router = useRouter();
  const [value, setValue] = useState(String(budget));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setValue(String(budget)), [budget]);

  function submit() {
    const cleaned = value.replace(/[,\s]/g, '').replace(/^rs\.?/i, '');
    if (!/^\d+$/.test(cleaned)) {
      setError('Type the budget as a whole number of rupees, for example 600000.');
      return;
    }
    const n = Number(cleaned);
    if (n > 100_000_000) {
      setError('The budget cannot be over Rs 10,00,00,000.');
      return;
    }
    setError(null);
    router.push(href(`${path}#ladder`, view, { ...extra, budget: n }), { scroll: false });
  }

  return (
    <form
      className="inline-form"
      method="get"
      action={path}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <input type="hidden" name="ws" value={view.workspace} />
      <input type="hidden" name="asof" value={view.asOf} />
      {view.ai === 'off' ? <input type="hidden" name="ai" value="off" /> : null}
      <div className="field">
        <label htmlFor="plan-budget">Plan budget for the next season (Rs)</label>
        <input id="plan-budget" name="budget" className="numeric" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={error ? true : undefined} aria-describedby={error ? 'plan-budget-error' : undefined} style={{ width: '14ch' }} />
      </div>
      <div className="field action-field">
        <button type="submit" className="btn small primary">
          Recompute the ladder
        </button>
        {error ? (
          <span id="plan-budget-error" className="field-error" role="alert">
            {error}
          </span>
        ) : null}
      </div>
    </form>
  );
}
