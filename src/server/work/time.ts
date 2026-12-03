import type { QuietHours } from '../../shared/contracts';

/** Local calendar date (YYYY-MM-DD) and wall-clock time (HH:MM) of an instant in an IANA zone. */
export function localParts(at: Date, zone: string): { date: string; hhmm: string } {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hhmm: `${p.hour}:${p.minute}` };
}

/** True when `at` falls inside quiet hours in `zone`. Hours may wrap midnight (22:00-07:00). */
export function inQuietHours(q: QuietHours | undefined, zone: string, at: Date): boolean {
  if (!q || q.start === q.end) return false;
  const { hhmm } = localParts(at, zone);
  return q.start < q.end ? hhmm >= q.start && hhmm < q.end : hhmm >= q.start || hhmm < q.end;
}
