import { describe, expect, it } from 'vitest';
import type { ApprovalRecord, OrganDescription } from '../src/shared/contracts';
import { declaresSimulated, hostsOf } from '../src/client/components/format';
import { freeTextArg } from '../src/client/encounter/tools';
import { initialState, reduce } from '../src/client/encounter/state';
import { collect, formable, type Schema } from '../src/client/what-can-we-do/ArgsForm';
import { howItRuns } from '../src/client/what-can-we-do/WhatCanWeDo';

const organ = (over: Partial<OrganDescription>): OrganDescription => ({
  name: 'x.y',
  title: 'X',
  description: 'd',
  effect: 'read',
  argsSchema: {},
  resultSchema: {},
  connection: { state: 'ready' },
  allowedTargets: [],
  requiredGrants: [],
  dataClasses: [],
  timeoutMs: 1000,
  artifactKinds: [],
  ...over,
});

const uuid = { type: 'string', format: 'uuid', pattern: '^[0-9a-f-]+$' };

describe('faculty states', () => {
  it('reads hosts from a service text that adds words after the URLs', () => {
    expect(hostsOf('https://api.underself.io/mcp (simulated by fixtures)')).toBe('api.underself.io');
    expect(declaresSimulated('https://api.underself.io/mcp (simulated by fixtures)')).toBe(true);
    expect(declaresSimulated('https://api.artic.edu')).toBe(false);
  });

  it('shows a declared simulation before any result, and a seen result over a guess', () => {
    const sim = organ({ connection: { state: 'ready', service: 'https://ai.todoist.net/mcp (simulated by fixtures)' } });
    expect(howItRuns(sim)).toMatchObject({ mode: 'simulated', basis: 'declared' });
    expect(howItRuns(sim, 'cache')).toMatchObject({ mode: 'cache', basis: 'seen' });
    expect(howItRuns(organ({ connection: { state: 'ready', service: 'https://api.artic.edu' } }))).toMatchObject({ mode: 'live', basis: 'expected' });
    expect(howItRuns(organ({}))).toMatchObject({ mode: 'local', basis: 'expected' });
    // A local browser names no web address, so it is not "an outside service".
    expect(howItRuns(organ({ connection: { state: 'ready', service: 'chromium-headless-shell (local, pinned to playwright-core)' } }))).toMatchObject({ mode: 'local', basis: 'expected' });
  });
});

describe('trying a faculty by hand', () => {
  it('treats only plain text as free text, not IDs or fixed choices', () => {
    const q = organ({ argsSchema: { properties: { query: { type: 'string' } }, required: ['query'] } });
    const id = organ({ argsSchema: { properties: { dreamId: uuid }, required: ['dreamId'] } });
    const pick = organ({ argsSchema: { properties: { kind: { type: 'string', enum: ['a', 'b'] } }, required: ['kind'] } });
    expect(freeTextArg(q)).toBe('query');
    expect(freeTextArg(id)).toBeUndefined();
    expect(freeTextArg(pick)).toBeUndefined();
  });

  const sky: Schema = {
    type: 'object',
    properties: {
      place: {
        type: 'object',
        properties: { name: { type: 'string' }, latitudeDeg: { type: 'number' }, longitudeDeg: { type: 'number' }, elevationM: { type: 'number', default: 0 } },
        required: ['latitudeDeg', 'longitudeDeg'],
      },
      zone: { type: 'string', description: 'IANA time zone' },
      bodies: { type: 'array', items: { type: 'string', enum: ['Sun', 'Moon'] } },
    },
    required: ['place', 'zone'],
  };

  it('builds a form for nested objects and refuses ones that need an ID', () => {
    expect(formable(sky)).toBe(true);
    expect(formable({ type: 'object', properties: { id: uuid }, required: ['id'] })).toBe(false);
  });

  it('collects numbers as numbers and drops empty optional fields', () => {
    const args = collect(sky, { place: { name: '', latitudeDeg: '41.8', longitudeDeg: '-87.6', elevationM: 0 }, zone: 'America/Chicago', bodies: [] });
    expect(args).toEqual({ place: { latitudeDeg: 41.8, longitudeDeg: -87.6, elevationM: 0 }, zone: 'America/Chicago' });
  });
});

describe('held for approval', () => {
  const record: ApprovalRecord = {
    id: 'ap1',
    habitatId: 'h',
    capability: 'task.create',
    effect: 'write',
    target: 'https://ai.todoist.net/mcp',
    payload: { content: 'Water the ferns' },
    payloadFingerprint: 'f',
    status: 'pending',
    createdAt: '2026-12-03T05:00:00.000Z',
    expiresAt: '2026-12-03T05:10:00.000Z',
    approvedAt: null,
    consumedAt: null,
  };
  const request = { text: 'Water the ferns', evidenceIds: [], invoke: { capability: 'task.create', args: { content: 'Water the ferns' } } };

  it('puts the words and the exact preview in the exchange, and the creature waits', () => {
    const s = reduce(initialState, { type: 'approval', record, request });
    expect(s.entries.map((e) => e.kind)).toEqual(['person', 'approval']);
    expect(s.phase).toBe('waiting');
    const a = s.entries[1];
    expect(a?.kind === 'approval' && a.status).toBe('pending');
  });

  it('records approval, decline and failure on the same entry', () => {
    const s = reduce(initialState, { type: 'approval', record, request });
    const id = s.entries[1]!.id;
    const declined = reduce(s, { type: 'approvalState', id, status: 'declined' });
    expect(declined.phase).toBe('idle');
    const failed = reduce(s, { type: 'approvalState', id, status: 'failed', error: 'Expired.' });
    const e = failed.entries[1];
    expect(e?.kind === 'approval' && [e.status, e.error]).toEqual(['failed', 'Expired.']);
  });
});
