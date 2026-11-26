'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { FIRST_DAY, LAST_DAY, QUICK_DATES, href, isDay } from '@/lib/scope';
import type { View } from '@/lib/scope';

/** Date picker (any day of the season) plus quick buttons. Changing the date keeps the copy of the data and the page. */
export default function DateControl({ view, path, extra }: { view: View; path: string; extra: Record<string, string> }) {
  const router = useRouter();
  const [value, setValue] = useState(view.asOf);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setValue(view.asOf);
    setError(null);
  }, [view.asOf]);

  function go(day: string) {
    if (!isDay(day) || day < FIRST_DAY || day > LAST_DAY) {
      setError('Pick a day from 20 January 2025 to 20 April 2025.');
      return;
    }
    setError(null);
    router.push(href(path, { ...view, asOf: day }, extra));
  }

  return (
    <form
      className="date-control"
      method="get"
      action={path}
      onSubmit={(e) => {
        e.preventDefault();
        go(value);
      }}
    >
      <input type="hidden" name="ws" value={view.workspace} />
      {view.ai === 'off' ? <input type="hidden" name="ai" value="off" /> : null}
      {Object.entries(extra).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <label htmlFor="asof-input">Change date</label>
      <input
        id="asof-input"
        type="date"
        name="asof"
        min={FIRST_DAY}
        max={LAST_DAY}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'asof-error' : undefined}
        onChange={(e) => {
          setValue(e.target.value);
          if (isDay(e.target.value) && e.target.value >= FIRST_DAY && e.target.value <= LAST_DAY) go(e.target.value);
        }}
      />
      <button type="submit" className="btn small">
        Go
      </button>
      <span className="quick" role="group" aria-label="Jump to a date">
        {QUICK_DATES.map((q) => (
          <Link key={q.day} href={href(path, { ...view, asOf: q.day }, extra)} className={`btn small${q.day === view.asOf ? ' on' : ''}`} aria-current={q.day === view.asOf ? 'true' : undefined}>
            {q.label}
          </Link>
        ))}
      </span>
      {error ? (
        <span id="asof-error" className="field-error" role="alert">
          {error}
        </span>
      ) : null}
    </form>
  );
}
