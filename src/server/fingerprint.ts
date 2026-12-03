import { createHash } from 'node:crypto';

/** JSON with object keys sorted at every level, so equal payloads hash equally. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, (v as Record<string, unknown>)[k]]))
      : v,
  );
}

/** Fingerprint binding an approval to one capability, destination and validated payload. */
export function payloadFingerprint(capability: string, target: string, args: unknown): string {
  return `sha256:${createHash('sha256').update(canonicalJson({ capability, target, args })).digest('hex')}`;
}
