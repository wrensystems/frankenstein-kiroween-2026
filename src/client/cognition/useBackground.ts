import { useCallback, useEffect, useRef, useState } from 'react';
import type { InvitationRecord, QuietHours, WorkUpdate } from '../../shared/contracts';
import { NotConnected, getQuietHours, invitationAction, listInvitations, listJobs } from './calls';
import { jobUpdate } from './quiet';

const POLL_MS = 15_000;

/**
 * What happens while the person is not typing: invitations the creature has for
 * them and background jobs. Both are read by polling a few times a minute, only
 * while the page is visible. A route this build does not serve is left alone, not retried.
 * `key` changes when the habitat does, which starts everything over.
 */
export function useBackground(key: string, onJobs: (jobs: WorkUpdate[]) => void) {
  const [invitations, setInvitations] = useState<InvitationRecord[]>([]);
  const [quiet, setQuiet] = useState<QuietHours | null>(null);
  const [held, setHeld] = useState(0);
  const dead = useRef({ jobs: false, invitations: false });
  const shown = useRef(new Set<string>());
  const onJobsRef = useRef(onJobs);
  onJobsRef.current = onJobs;

  const refresh = useCallback(async () => {
    if (!dead.current.jobs) {
      try {
        const { jobs } = await listJobs();
        onJobsRef.current(jobs.map(jobUpdate).filter((u): u is WorkUpdate => !!u));
      } catch (e) {
        if (e instanceof NotConnected) dead.current.jobs = true;
      }
    }
    if (!dead.current.invitations) {
      try {
        // The server already holds back what this person's own preferences keep quiet, so everything listed here is on screen.
        const { invitations: list, held: waiting } = await listInvitations();
        setInvitations(list);
        setHeld(waiting);
        // Telling the server once that it was seen is what stops a pending invitation being offered again.
        for (const i of list) {
          if (i.status === 'pending' && !shown.current.has(i.id)) {
            shown.current.add(i.id);
            void invitationAction(i.id, { action: 'shown' }).catch(() => shown.current.delete(i.id));
          }
        }
        getQuietHours().then(setQuiet, () => undefined);
      } catch (e) {
        if (e instanceof NotConnected) dead.current.invitations = true;
      }
    }
  }, []);

  useEffect(() => {
    dead.current = { jobs: false, invitations: false };
    if (!key) return; // the session has not arrived yet
    shown.current = new Set();
    setInvitations([]);
    setQuiet(null);
    setHeld(0);
    void refresh();
    const t = window.setInterval(() => document.visibilityState === 'visible' && void refresh(), POLL_MS);
    return () => window.clearInterval(t);
  }, [key, refresh]);

  /** Drop one invitation from view after the person answered it. */
  const settle = useCallback((id: string) => setInvitations((list) => list.filter((i) => i.id !== id)), []);

  return { invitations, held, quiet, refresh, settle };
}
