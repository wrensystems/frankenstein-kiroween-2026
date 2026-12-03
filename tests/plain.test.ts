import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { RecordArgs } from '../src/server/connectors/underself';
import { plainIssues } from '../src/shared/plain';

const say = (schema: z.ZodType, value: unknown) => {
  const r = schema.safeParse(value);
  if (r.success) throw new Error('expected a refusal');
  return plainIssues(r.error.issues);
};

describe('plain argument messages', () => {
  it('says what a dream needs, never schema text', () => {
    expect(say(RecordArgs, { text: 'too short' })).toBe('A dream needs at least 20 characters.');
  });

  it('turns zod defaults into short sentences', () => {
    const s = z.object({ query: z.string().min(1), place: z.object({ latitudeDeg: z.number().min(-90).max(90) }), note: z.string().max(5) });
    const out = say(s, { place: { latitudeDeg: 120 }, note: 'too long here' });
    expect(out).toContain('Query is needed.');
    expect(out).toContain('Latitude deg must be at most 90.');
    expect(out).toContain('Note can be at most 5 characters.');
    expect(out).not.toMatch(/expected|Too small|Too big|Invalid/);
  });
});
