import type { InvitationInput, InvitationRecord } from '../../shared/contracts';
import type { Store } from '../store';
import { inQuietHours } from './time';

/**
 * A changeKey is `<condition>|<detail>`: the condition is what the person
 * agreed to hear about (e.g. "clear-window", "motif:heron"), the detail is the
 * material change (a date, the newest entry).
 */
export const changeKey = (condition: string, detail: string) => `${condition}|${detail}`;
export const conditionOf = (key: string) => key.split('|')[0]!;

/**
 * Offer an invitation once per material change. A dismissed condition on the
 * same subject stays quiet until the person reopens it; a different condition
 * (another motif) may still be offered.
 */
export function offerOnce(store: Store, habitatId: string, input: InvitationInput): { offered: boolean; invitation?: InvitationRecord; why: string } {
  const work = store.work(habitatId);
  const condition = conditionOf(input.changeKey);
  const dismissed = work.listInvitations(['dismissed']).find((v) => v.subject === input.subject && conditionOf(v.changeKey) === condition);
  if (dismissed) return { offered: false, why: `the person dismissed "${condition}" on ${dismissed.updatedAt}; it stays quiet until reopened` };
  const { created, invitation } = work.offerInvitation(input);
  return created ? { offered: true, invitation, why: 'new material change' } : { offered: false, invitation, why: 'already offered for this change' };
}

/**
 * What may be shown now. respect_quiet_hours holds during quiet hours;
 * only_when_asked holds until the person opens the list themselves (`asked`).
 */
export function visibleInvitations(store: Store, habitatId: string, at: Date, asked: boolean): { invitations: InvitationRecord[]; held: number } {
  const work = store.work(habitatId);
  const zone = store.getHabitat(habitatId)?.zone ?? 'UTC';
  const quiet = inQuietHours(work.getQuietHours(), zone, at);
  const show: InvitationRecord[] = [];
  let held = 0;
  for (const v of work.dueInvitations(at.toISOString())) {
    const pref = (v.intentionId && work.getIntention(v.intentionId)?.interruption) || 'respect_quiet_hours';
    const ok = pref === 'invite' || (pref === 'respect_quiet_hours' && !quiet) || (pref === 'only_when_asked' && asked);
    if (ok) show.push(v);
    else held++;
  }
  return { invitations: show, held };
}
