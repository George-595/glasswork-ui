import type { DayRange, RangePreset } from '~/core/ui';

/* The pure half of the audit page: the date-range presets and the
   calendar day of an event. Days are UK days (Europe/London), the
   same zone every formatter in this app defaults to, so an event at 00:30 BST
   is on the day a reader would say it was. */
const ZONE = 'Europe/London';
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE });

/** The UK calendar day of a moment, as YYYY-MM-DD. */
export function dayKey(at: string | Date): string {
  return dayFormat.format(typeof at === 'string' ? new Date(at) : at);
}

/** The quick ranges of the date-range picker: Today, then the last 7, 30 and 90 days
    (UK days, ending today and counting it). */
export const AUDIT_RANGE_PRESETS: readonly RangePreset[] = [
  { id: 'today', label: 'Today', range: (today) => ({ from: today, to: today }) },
  ...[7, 30, 90].map((n) => ({
    id: `last-${n}`,
    label: `Last ${n} days`,
    range: (today: string): DayRange => ({ from: addDays(today, -(n - 1)), to: today }),
  })),
];

function addDays(day: string, n: number): string {
  const [y = 0, m = 1, d = 1] = day.split('-').map(Number);
  return dayFormat.format(new Date(Date.UTC(y, m - 1, d + n, 12)));
}

/** Whether an event's UK day falls inside the chosen days (an open end is unbounded; an
    empty range keeps everything). */
export function inDayRange(at: string, range: DayRange): boolean {
  if (!range.from && !range.to) return true;
  const day = dayKey(at);
  return (!range.from || day >= range.from) && (!range.to || day <= range.to);
}
