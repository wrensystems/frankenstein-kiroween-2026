import { createHash } from 'node:crypto';
import type { HostContext, OrganCache, OrganResult } from '../../shared/contracts';

/**
 * Write-once ledger for external effects.
 *
 * Intent: the host-approved action is hashed into a stable effect key (action ID).
 * The same key never writes twice: a verified key replays its earlier result. A
 * separate payload fingerprint (same words, any turn) blocks a second write while
 * an earlier attempt is dispatched or needs review, because retrying an unknown
 * outcome can duplicate the effect.
 *
 * shortcut: rows live in the organ's dated cache because this package may not add a
 * table. A cache row is not durable by contract. Move to a real effects table, and
 * add a way for a person to resolve needs_review, when storage can change.
 */

export interface EffectIntent {
  /** Stable action ID: payload fingerprint plus the turn or job that approved it. */
  key: string;
  /** The payload alone, so an unresolved attempt blocks the same payload on a later turn. */
  fingerprint: string;
}

export type EffectCheck =
  | { kind: 'proceed' }
  | { kind: 'replay'; result: OrganResult }
  | { kind: 'blocked'; status: 'dispatched' | 'needs_review'; at: string; note?: string };

interface Pending {
  status: 'dispatched' | 'needs_review' | 'cleared';
  at: string;
  note?: string;
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32);

export function effectIntent(capability: string, host: HostContext, args: unknown): EffectIntent {
  const fingerprint = sha(canonical({ capability, habitat: host.habitatId, args }));
  return { fingerprint, key: sha(`${fingerprint}|${host.turnId ?? host.jobId ?? 'no-turn'}`) };
}

export class EffectLedger {
  constructor(
    private readonly cache: OrganCache,
    private readonly now: () => Date,
  ) {}

  check(intent: EffectIntent): EffectCheck {
    const done = this.cache.get<OrganResult>(`done:${intent.key}`);
    if (done) return { kind: 'replay', result: done.value };
    const pending = this.cache.get<Pending>(`pending:${intent.fingerprint}`)?.value;
    if (pending && pending.status !== 'cleared') return { kind: 'blocked', status: pending.status, at: pending.at, note: pending.note };
    return { kind: 'proceed' };
  }

  /** Record intent before the request leaves, so a crash mid-write is still seen as unresolved. */
  dispatched(intent: EffectIntent): void {
    this.set(intent, { status: 'dispatched', at: this.now().toISOString() });
  }

  /** The upstream outcome is unknown or does not match. No second write until a person resolves it. */
  needsReview(intent: EffectIntent, note: string): void {
    this.set(intent, { status: 'needs_review', at: this.now().toISOString(), note });
  }

  /** The service refused before doing anything. The same intent may be tried again. */
  rejected(intent: EffectIntent): void {
    this.set(intent, { status: 'cleared', at: this.now().toISOString() });
  }

  /** Written and read back equal. Replays return this result without writing. */
  verified(intent: EffectIntent, result: OrganResult): void {
    this.cache.put(`done:${intent.key}`, result, '');
    this.set(intent, { status: 'cleared', at: this.now().toISOString() });
  }

  private set(intent: EffectIntent, p: Pending): void {
    this.cache.put(`pending:${intent.fingerprint}`, p, '');
  }
}
