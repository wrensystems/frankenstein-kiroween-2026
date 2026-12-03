import type { InvitationInput, InvitationRecord } from '../../shared/contracts';
import type { Store } from '../store';
import { inQuietHours } from './time';

/**
 * A changeKey is `<condition>|<detail>`: the condition is what the person
 * agreed to hear about (e.g. "clear-window", "motif:heron"), the detail is the
 * material change (a date and window, the newest entry).
 */
export const changeKey = (condition: string, detail: string) => `${condition}|${detail}`;
export const conditionOf = (key: string) => key.split('|')[0]!;

/**
 * Offer an invitation once per material change.
 * - A dismissed condition on the same subject stays quiet until the person reopens it.
 * - An active snooze on the same subject and condition carries over to the new change.
 * - `supersedes`: earlier open invitations of this subject whose changeKey starts with it
 *   (e.g. the same night's older window) end now, so only the newest is shown.
 */
export function offerOnce(store: Store, habitatId: string, input: InvitationInput, opts: { at: Date; supersedes?: string }): { offered: boolean; invitation?: InvitationRecord; why: string } {
  const work = store.work(habitatId);
  const condition = conditionOf(input.changeKey);
  const same = (v: InvitationRecord) => v.subject === input.subject && conditionOf(v.changeKey) === condition;
  const dismissed = work.listInvitations(['dismissed']).find(same);
  if (dismissed) return { offered: false, why: `the person dismissed "${condition}" on ${dismissed.updatedAt}; it stays quiet until reopened` };
  const { created, invitation } = work.offerInvitation(input);
  if (!created) return { offered: false, invitation, why: 'already offered for this change' };
  const at = opts.at.toISOString();
  if (opts.supersedes) {
    for (const v of work.listInvitations(['pending', 'shown', 'snoozed'])) {
      if (v.id !== invitation.id && v.subject === input.subject && v.changeKey.startsWith(opts.supersedes)) work.expireInvitation(v.id, at);
    }
  }
  const snooze = work.listInvitations(['snoozed']).find((v) => v.id !== invitation.id && same(v) && v.snoozedUntil && v.snoozedUntil > at);
  if (snooze) return { offered: true, invitation: work.setInvitationStatus(invitation.id, 'snoozed', snooze.snoozedUntil!), why: `new material change, snoozed until ${snooze.snoozedUntil} like the earlier one` };
  return { offered: true, invitation, why: 'new material change' };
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
