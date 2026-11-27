// Small inline SVG charts, drawn on the server. No chart library.
import type { StopRuleReading, StopRuleStatus } from '@/lib/metrics';
import { dayShort, inr, num } from '@/lib/format';

/** Colour-blind-safe series colours (Okabe-Ito), assigned to channels in id order. */
export const SERIES_COLOURS = ['#0F5BFF', '#072972', '#87ADFF', '#000000', '#8A8A8A', '#D55E00', '#B3261E'];

function niceStep(max: number, target = 5): number {
  const raw = max / target;
  const pow = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
  const m = raw / pow;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * pow;
}

export function StopRuleChart({ readings, status, stopLine, scaleLine }: { readings: StopRuleReading[]; status: StopRuleStatus[]; stopLine: number; scaleLine: number }) {
  const sundays = [...new Set(readings.map((r) => r.sunday))].sort();
  const channels = [...new Map(readings.map((r) => [r.campaignId, r.campaignName])).entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (!sundays.length) return <p className="note">No weekly reading has closed yet on this date. The first reading closes on the first Sunday of the season.</p>;
  const W = 900;
  const H = 300;
  const m = { l: 52, r: 96, t: 14, b: 30 };
  const valid = readings.filter((r) => r.isValid && r.reading != null).map((r) => r.reading as number);
  const yMax = Math.max(stopLine * 1.25, ...(valid.length ? valid : [0])) * 1.08;
  const step = niceStep(yMax);
  const x = (i: number) => (sundays.length === 1 ? m.l + (W - m.l - m.r) / 2 : m.l + (i * (W - m.l - m.r)) / (sundays.length - 1));
  const y = (v: number) => m.t + (H - m.t - m.b) * (1 - v / yMax);
  const ticks: number[] = [];
  for (let v = 0; v <= yMax; v += step) ticks.push(v);
  const fired = new Map(status.filter((s) => s.firstFiredOn).map((s) => [s.campaignId, s.firstFiredOn as string]));
  const label = `Weekly cost per expected attendee by channel, ${dayShort(sundays[0])} to ${dayShort(sundays[sundays.length - 1])}, with the scale line at ${inr(scaleLine)} and the stop line at ${inr(stopLine)}.`;

  return (
    <figure>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        <rect x={m.l} y={m.t} width={W - m.l - m.r} height={Math.max(0, y(stopLine) - m.t)} fill="#fbeceb" />
        <rect x={m.l} y={y(scaleLine)} width={W - m.l - m.r} height={Math.max(0, H - m.b - y(scaleLine))} fill="#e6f4ea" />
        {ticks.map((t) => (
          <g key={t}>
            <line className="gridline" x1={m.l} x2={W - m.r} y1={y(t)} y2={y(t)} />
            <text x={m.l - 6} y={y(t) + 4} textAnchor="end">
              {num(t)}
            </text>
          </g>
        ))}
        <line x1={m.l} x2={W - m.r} y1={y(stopLine)} y2={y(stopLine)} stroke="#b3261e" strokeWidth="1.5" strokeDasharray="6 4" />
        <text x={W - m.r + 6} y={y(stopLine) + 4} style={{ fill: '#b3261e', fontWeight: 600 }}>
          Stop line {inr(stopLine)}
        </text>
        <line x1={m.l} x2={W - m.r} y1={y(scaleLine)} y2={y(scaleLine)} stroke="#1b6b3a" strokeWidth="1.5" strokeDasharray="6 4" />
        <text x={W - m.r + 6} y={y(scaleLine) + 4} style={{ fill: '#1b6b3a', fontWeight: 600 }}>
          Scale line {inr(scaleLine)}
        </text>
        <line className="axis" x1={m.l} x2={W - m.r} y1={H - m.b} y2={H - m.b} />
        {sundays.map((s, i) => (
          <text key={s} x={x(i)} y={H - m.b + 16} textAnchor="middle">
            {dayShort(s)}
          </text>
        ))}
        <text x={12} y={m.t + 4} transform={`rotate(-90 12 ${m.t + 4})`} textAnchor="end">
          Rs per expected attendee
        </text>
        {channels.map(([id, name], ci) => {
          const colour = SERIES_COLOURS[ci % SERIES_COLOURS.length];
          const rows = sundays.map((s) => readings.find((r) => r.campaignId === id && r.sunday === s));
          // break the line wherever a week has too few registrations to read
          const segments: string[] = [];
          let current: string[] = [];
          rows.forEach((r, i) => {
            if (r && r.isValid && r.reading != null) current.push(`${x(i).toFixed(1)},${y(Math.min(r.reading, yMax)).toFixed(1)}`);
            else if (current.length) {
              segments.push(current.join(' '));
              current = [];
            }
          });
          if (current.length) segments.push(current.join(' '));
          const stopped = fired.has(id);
          return (
            <g key={id}>
              {segments.map((pts, i) => (
                <polyline key={i} points={pts} fill="none" stroke={colour} strokeWidth={stopped ? 2.6 : 1.6} strokeLinejoin="round" />
              ))}
              {rows.map((r, i) =>
                r && r.isValid && r.reading != null ? (
                  <circle key={r.sunday} cx={x(i)} cy={y(Math.min(r.reading, yMax))} r={fired.get(id) === r.sunday ? 6 : 2.6} fill={fired.get(id) === r.sunday ? '#fff' : colour} stroke={colour} strokeWidth={fired.get(id) === r.sunday ? 3 : 0}>
                    <title>{`${name}, ${dayShort(r.sunday)}: ${inr(r.reading)} (${inr(r.spend)} over ${num(r.regs)} registrations)${fired.get(id) === r.sunday ? '. The stop rule fired on this reading.' : ''}`}</title>
                  </circle>
                ) : null,
              )}
            </g>
          );
        })}
      </svg>
      <ul className="legend">
        {channels.map(([id, name], ci) => (
          <li key={id}>
            <span className="swatch" style={{ background: SERIES_COLOURS[ci % SERIES_COLOURS.length], height: fired.has(id) ? 5 : 3 }} />
            {name}
            {fired.has(id) ? ` (stop rule fired ${dayShort(fired.get(id))}, ringed)` : ''}
          </li>
        ))}
      </ul>
      <figcaption>
        One point per channel per Sunday. A gap means the last 4 weeks held too few registrations for a reading. Red area: over the stop line. Green area: at or under the scale line.
      </figcaption>
    </figure>
  );
}

export interface BarDatum {
  label: string;
  value: number;
  /** Shown paler (a week that has not finished on the date being viewed). */
  partial?: boolean;
  title: string;
}

export function BarChart({ data, ariaLabel, colour = '#0f5bff', money = false, height = 150 }: { data: BarDatum[]; ariaLabel: string; colour?: string; money?: boolean; height?: number }) {
  if (!data.length) return <p className="note">Nothing to chart yet on this date.</p>;
  const W = 440;
  const H = height;
  const m = { l: 50, r: 6, t: 8, b: 24 };
  const max = Math.max(...data.map((d) => d.value), 0);
  const min = Math.min(...data.map((d) => d.value), 0);
  const span = max - min || 1;
  const step = niceStep(span, 3);
  const y = (v: number) => m.t + (H - m.t - m.b) * (1 - (v - min) / span);
  const band = (W - m.l - m.r) / data.length;
  const ticks: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) ticks.push(v);
  const every = Math.ceil(data.length / 7);
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel}>
      {ticks.map((t) => (
        <g key={t}>
          <line className="gridline" x1={m.l} x2={W - m.r} y1={y(t)} y2={y(t)} />
          <text x={m.l - 5} y={y(t) + 4} textAnchor="end">
            {money ? num(t) : num(t)}
          </text>
        </g>
      ))}
      <line className="axis" x1={m.l} x2={W - m.r} y1={y(0)} y2={y(0)} />
      {data.map((d, i) => {
        const top = Math.min(y(d.value), y(0));
        const h = Math.abs(y(d.value) - y(0));
        return (
          <g key={d.label + i}>
            <rect x={m.l + i * band + band * 0.14} y={top} width={band * 0.72} height={Math.max(h, d.value === 0 ? 0 : 1)} fill={colour} opacity={d.partial ? 0.4 : 1} rx="1.5">
              <title>{d.title}</title>
            </rect>
            {i % every === 0 ? (
              <text x={m.l + i * band + band / 2} y={H - 8} textAnchor="middle">
                {d.label}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}
