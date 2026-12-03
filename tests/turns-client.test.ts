import { afterEach, describe, expect, it, vi } from 'vitest';
import { stopTurn } from '../src/client/api';

afterEach(() => vi.unstubAllGlobals());

describe('stopTurn (the Stop button)', () => {
  it('asks the server to cancel the turn, then aborts the local stream', async () => {
    const order: string[] = [];
    const fetchMock = vi.fn(async () => {
      order.push('cancel');
      return new Response(JSON.stringify({ turnId: 'turn_1' }), { status: 202, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const local = new AbortController();
    local.signal.addEventListener('abort', () => order.push('abort'));
    await stopTurn('turn_1', local);
    expect(fetchMock).toHaveBeenCalledWith('/api/turns/turn_1/cancel', expect.objectContaining({ method: 'POST' }));
    expect(order).toEqual(['cancel', 'abort']);
  });

  it('still aborts locally when the turn already finished or has no ID yet', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: 'not_running' }), { status: 409 }));
    vi.stubGlobal('fetch', fetchMock);
    const finished = new AbortController();
    await stopTurn('turn_done', finished);
    expect(finished.signal.aborted).toBe(true);
    const early = new AbortController();
    await stopTurn(undefined, early);
    expect(early.signal.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
