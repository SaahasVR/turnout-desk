// Plain-word descriptions of a channel's stop-rule status. Pure functions; every number comes from the metric layer.
import type { StopRuleStatus } from '@/lib/metrics';
import { dayLong, dayShort, inr } from '@/lib/format';

export type Tone = 'stop' | 'change' | 'scale' | 'none';

export function statusTone(s: Pick<StopRuleStatus, 'latched' | 'status'>): Tone {
  if (s.latched || s.status === 'stopped' || s.status === 'stop') return 'stop';
  if (s.status === 'change') return 'change';
  if (s.status === 'scale') return 'scale';
  return 'none';
}

/** One or two words for a table cell. */
export function statusShort(s: Pick<StopRuleStatus, 'latched' | 'status'>): string {
  if (s.latched || s.status === 'stopped') return 'Stopped';
  if (s.status === 'stop') return 'Over the stop line';
  if (s.status === 'change') return 'Change';
  if (s.status === 'scale') return 'Scale';
  return 'No reading yet';
}

/** A full sentence, for example "stopped on 2 March 2025; stays stopped until someone reopens it". */
export function statusWords(s: StopRuleStatus): string {
  const last = s.lastReading == null ? null : `${inr(s.lastReading)} on ${dayShort(s.lastReadingDate)}`;
  const reopened = s.reopenedOn ? ` Reopened on ${dayLong(s.reopenedOn)}; it stops again only after two more Sunday readings in a row over the stop line.` : '';
  if (s.latched || s.status === 'stopped') return `stopped on ${dayLong(s.firedOn)}; stays stopped until someone reopens it`;
  if (s.status === 'stop') return `over the stop line on the latest weekly reading (${last}); it stops if the next Sunday reading is over the line too.${reopened}`;
  if (s.status === 'change') return `between the two lines on the latest weekly reading (${last}): change one thing (audience or creative), then read again.${reopened}`;
  if (s.status === 'scale') return `at or under the scale line on the latest weekly reading (${last}): room to scale.${reopened}`;
  return `no weekly reading yet: too few registrations in the last 4 weeks to read.${reopened}`;
}
