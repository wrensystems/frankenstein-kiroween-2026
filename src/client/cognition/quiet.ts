import type { InvitationRecord, JobRecord, QuietHours, WorkUpdate } from '../../shared/contracts';

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Minutes since midnight at `at` on the wall clock of `zone` (the habitat's own). An unknown zone falls back to this computer's clock. */
export function minutesIn(zone: string, at: Date): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    return get('hour') * 60 + get('minute');
  } catch {
    return at.getHours() * 60 + at.getMinutes();
  }
}

/** Is this moment inside quiet hours? They may wrap midnight (22:00 to 07:00). Equal start and end means none. */
export function inQuietHours(q: QuietHours | null, zone: string, at: Date): boolean {
  if (!q) return false;
  const s = toMinutes(q.start);
  const e = toMinutes(q.end);
  if (s === e) return false;
  const now = minutesIn(zone, at);
  return s < e ? now >= s && now < e : now >= s || now < e;
}

/** An invitation the person can see now: waiting or shown, and not snoozed past this moment. */
export function visibleInvitations(all: InvitationRecord[], at: Date): InvitationRecord[] {
  return all.filter((i) => (i.status === 'pending' || i.status === 'shown' || i.status === 'snoozed') && !(i.snoozedUntil && new Date(i.snoozedUntil) > at));
}

/** Background kinds the person never needs to see as work: housekeeping and standing checks. */
const QUIET_KINDS = /^(effect|intention)\./;

const KIND_WORDS: Record<string, string> = { 'research.assignment': 'Research' };

/** A polled job as the same plain update the turn stream sends. Housekeeping jobs return undefined. */
export function jobUpdate(job: JobRecord): WorkUpdate | undefined {
  if (QUIET_KINDS.test(job.kind)) return undefined;
  const result = job.result && typeof job.result === 'object' ? (job.result as { summary?: unknown }).summary : job.result;
  const says: Record<JobRecord['status'], string> = {
    queued: 'Waiting its turn.',
    leased: 'Working on it.',
    succeeded: typeof result === 'string' && result ? result : 'Finished.',
    failed: `It did not finish.${job.lastError ? ` ${job.lastError}` : ''}`,
    cancelled: 'Cancelled.',
  };
  return {
    jobId: job.id,
    kind: job.kind,
    status: job.status,
    intentionId: job.intentionId,
    note: `${KIND_WORDS[job.kind] ?? job.kind.replace(/[._]/g, ' ')}: ${says[job.status]}`,
  };
}
