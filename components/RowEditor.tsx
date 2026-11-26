'use client';

// One generic editor used for every editable row (campaign fields, daily rows, goals, assumptions, tasks).
// It checks the input, posts only what changed to an edit route, shows the route's validation error beside the
// field, and after a save shows the new data version and re-renders the page so every number on it is recomputed.
import { useRouter } from 'next/navigation';
import { useEffect, useId, useMemo, useState } from 'react';

export interface EditorField {
  name: string;
  label: string;
  type: 'int' | 'number' | 'text' | 'select' | 'date' | 'textarea';
  value: string | number | null;
  options?: { value: string; label: string }[];
  required?: boolean;
  min?: number;
  max?: number;
  /** Width of the input in characters. */
  width?: number;
  placeholder?: string;
}

interface Props {
  endpoint: string;
  method?: 'POST' | 'PATCH';
  /** Sent with every request (ids, the date being viewed, ...). */
  ids?: Record<string, string | number>;
  /** Put the edited fields under this key ("changes"); null sends them at the top level. */
  wrap?: string | null;
  fields: EditorField[];
  /** cells: one table cell per field plus an action cell (use inside a <tr>). form: a labelled inline form. */
  layout: 'cells' | 'form';
  /** update sends only changed fields; create sends every filled field and clears the form afterwards. */
  mode?: 'update' | 'create';
  /** What is being edited, for screen readers: "Paid Social", "1 Feb 2025". */
  rowLabel: string;
  saveLabel?: string;
}

function asText(v: string | number | null): string {
  return v == null ? '' : String(v);
}

export default function RowEditor({ endpoint, method = 'POST', ids, wrap = 'changes', fields, layout, mode = 'update', rowLabel, saveLabel }: Props) {
  const router = useRouter();
  const uid = useId();
  const initialKey = useMemo(() => JSON.stringify(fields.map((f) => [f.name, asText(f.value)])), [fields]);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.name, asText(f.value)])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // when the server sends new values (after a save, a reset or a change of date), start from them
  useEffect(() => {
    setValues(Object.fromEntries((JSON.parse(initialKey) as [string, string][]).map(([k, v]) => [k, v])));
    setError(null);
  }, [initialKey]);

  const dirty = fields.filter((f) => values[f.name] !== asText(f.value));
  const canSave = mode === 'create' ? fields.some((f) => (values[f.name] ?? '').trim() !== '') : dirty.length > 0;

  function parse(f: EditorField): { ok: true; value: unknown } | { ok: false; message: string } {
    const raw = (values[f.name] ?? '').trim();
    if (raw === '') {
      if (f.required) return { ok: false, message: `${f.label} is needed.` };
      return { ok: true, value: null };
    }
    if (f.type === 'int' || f.type === 'number') {
      const cleaned = raw.replace(/,/g, '');
      if (f.type === 'int' ? !/^-?\d+$/.test(cleaned) : !/^-?\d+(\.\d+)?$/.test(cleaned)) {
        return { ok: false, message: `${f.label} must be a ${f.type === 'int' ? 'whole number' : 'number'}.` };
      }
      const n = Number(cleaned);
      if (f.min != null && n < f.min) return { ok: false, message: `${f.label} cannot be under ${f.min}.` };
      if (f.max != null && n > f.max) return { ok: false, message: `${f.label} cannot be over ${f.max}.` };
      return { ok: true, value: n };
    }
    if (f.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { ok: false, message: `${f.label} must be a date.` };
    return { ok: true, value: raw };
  }

  async function save() {
    if (busy || !canSave) return;
    setDone(null);
    const changed: Record<string, unknown> = {};
    for (const f of mode === 'create' ? fields : dirty) {
      const p = parse(f);
      if (!p.ok) {
        setError({ message: p.message, field: f.name });
        return;
      }
      if (mode === 'create' && p.value === null) continue;
      changed[f.name] = p.value;
    }
    for (const f of fields) {
      if (mode === 'create' && f.required && !(f.name in changed)) {
        setError({ message: `${f.label} is needed.`, field: f.name });
        return;
      }
    }
    const body = wrap ? { ...ids, [wrap]: changed } : { ...ids, ...changed };
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(endpoint, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        const field = typeof json?.error?.field === 'string' ? String(json.error.field).split('.').pop() : undefined;
        setError({ message: json?.error?.message ?? `Could not save (HTTP ${res.status}).`, field });
      } else {
        setDone(`Saved. Data version ${json.dataVersion}.`);
        if (mode === 'create') setValues(Object.fromEntries(fields.map((f) => [f.name, asText(f.value)])));
        router.refresh();
      }
    } catch {
      setError({ message: 'Could not reach the server. Nothing was saved.' });
    } finally {
      setBusy(false);
    }
  }

  function control(f: EditorField) {
    const id = `${uid}-${f.name}`;
    const invalid = error?.field === f.name;
    const common = {
      id,
      name: f.name,
      value: values[f.name] ?? '',
      disabled: busy,
      'aria-invalid': invalid ? true : undefined,
      'aria-describedby': invalid ? `${uid}-msg` : undefined,
      className: values[f.name] !== asText(f.value) && mode === 'update' ? 'changed' : undefined,
    } as const;
    const onChange = (v: string) => {
      setValues((old) => ({ ...old, [f.name]: v }));
      setDone(null);
    };
    const aria = layout === 'cells' ? { 'aria-label': `${f.label}, ${rowLabel}` } : {};
    if (f.type === 'select') {
      return (
        <select {...common} {...aria} onChange={(e) => onChange(e.target.value)}>
          {(f.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
    }
    if (f.type === 'textarea') {
      return <textarea {...common} {...aria} rows={2} placeholder={f.placeholder} style={f.width ? { width: `${f.width}ch` } : undefined} onChange={(e) => onChange(e.target.value)} />;
    }
    const numeric = f.type === 'int' || f.type === 'number';
    return (
      <input
        {...common}
        {...aria}
        type={f.type === 'date' ? 'date' : 'text'}
        inputMode={numeric ? (f.type === 'int' ? 'numeric' : 'decimal') : undefined}
        className={[common.className, numeric ? 'numeric' : null].filter(Boolean).join(' ') || undefined}
        placeholder={f.placeholder}
        required={f.required}
        style={f.width ? { width: `${f.width}ch` } : undefined}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void save();
          }
        }}
      />
    );
  }

  const messages = (
    <>
      {error ? (
        <span id={`${uid}-msg`} className="field-error" role="alert">
          {error.message}
        </span>
      ) : null}
      {done ? (
        <span className="saved" role="status">
          {done}
        </span>
      ) : null}
    </>
  );
  const button = (
    <button type="button" className="btn small primary" onClick={() => void save()} disabled={busy || !canSave} aria-label={`${saveLabel ?? 'Save'} ${rowLabel}`}>
      {busy ? 'Saving' : (saveLabel ?? 'Save')}
    </button>
  );

  if (layout === 'cells') {
    return (
      <>
        {fields.map((f) => (
          <td key={f.name} className={f.type === 'int' || f.type === 'number' ? 'num edit' : 'edit'}>
            {control(f)}
          </td>
        ))}
        <td className="edit-action">
          {button}
          {messages}
        </td>
      </>
    );
  }
  return (
    <div className="inline-form" role="group" aria-label={rowLabel}>
      {fields.map((f) => (
        <div key={f.name} className="field">
          <label htmlFor={`${uid}-${f.name}`}>
            {f.label}
            {f.required ? <span aria-hidden="true"> *</span> : null}
          </label>
          {control(f)}
        </div>
      ))}
      <div className="field action-field">
        {button}
        {messages}
      </div>
    </div>
  );
}
