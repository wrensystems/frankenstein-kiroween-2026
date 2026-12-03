import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HostContext } from '../src/shared/contracts';
import { execute } from '../src/server/executor';
import { allowedUrl, browserAllowlist, headlessShellPath, redirectAllowed } from '../src/server/organs/browser/policy';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';

/**
 * browser.read. The policy tests always run. The live tests drive the locally installed
 * chromium-headless-shell against two loopback servers on this machine (nothing leaves it) and
 * are skipped where that browser is not installed (CI downloads no browser).
 */
describe('browser allowlist policy', () => {
  const allow = ['http://127.0.0.1:4317', 'http://127.0.0.1:5000/exhibits'];
  it('allows the same origin at a path boundary, with queries, and nothing else', () => {
    expect(allowedUrl('http://127.0.0.1:4317/', allow)).toBe(true);
    expect(allowedUrl('http://127.0.0.1:4317/exhibit/art_1?view=zoom', allow)).toBe(true);
    expect(allowedUrl('http://127.0.0.1:5000/exhibits/a', allow)).toBe(true);
    for (const bad of ['http://127.0.0.1:5000/exhibitsX', 'http://127.0.0.1:4318/', 'https://127.0.0.1:4317/', 'http://127.0.0.1.evil.test:4317/', 'http://user:pw@127.0.0.1:4317/', 'file:///C:/Windows/win.ini', 'javascript:alert(1)', 'not a url']) {
      expect(allowedUrl(bad, allow), bad).toBe(false);
    }
  });
  it('checks every redirect Location against the allowlist', () => {
    expect(redirectAllowed('http://127.0.0.1:4317/a', 200, undefined, allow)).toEqual({ ok: true });
    expect(redirectAllowed('http://127.0.0.1:4317/a', 302, '/b', allow)).toEqual({ ok: true, to: 'http://127.0.0.1:4317/b' });
    expect(redirectAllowed('http://127.0.0.1:4317/a', 302, 'https://example.com/', allow)).toMatchObject({ ok: false, reason: expect.stringMatching(/outside the allowlist/) });
    expect(redirectAllowed('http://127.0.0.1:4317/a', 301, undefined, allow)).toMatchObject({ ok: false });
  });
  it("defaults to this server's own loopback origin", () => {
    expect(browserAllowlist({ PORT: '4317' })).toEqual(['http://127.0.0.1:4317', 'http://localhost:4317']);
  });
});

const hasBrowser = Boolean(headlessShellPath());

describe.skipIf(!hasBrowser)('browser.read with the local headless shell', () => {
  let app: Server;
  let other: Server;
  let base = '';
  let otherBase = '';
  const otherHits: string[] = [];
  const registry = discoverOrgans();
  const host = (): HostContext => ({ habitatId: 'hab_test', actor: { kind: 'person', id: 'ses_test' }, deadline: new Date(Date.now() + 30_000).toISOString(), budget: {} });
  const read = (args: unknown) => execute({ registry, store: openStore(':memory:') }, { capability: 'browser.read', args }, host());

  beforeAll(async () => {
    other = createServer((req, res) => {
      otherHits.push(req.url ?? '');
      res.end('<title>Elsewhere</title>outside');
    });
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    otherBase = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    app = createServer((req, res) => {
      if (req.url === '/exhibit') return void res.end('<html><head><title>Saved exhibit: Owls</title></head><body><main>Three owls, each credited.</main><img src="' + otherBase + '/pixel.png"></body></html>');
      if (req.url === '/hop') return void res.writeHead(302, { location: '/exhibit' }).end();
      if (req.url === '/away') return void res.writeHead(302, { location: `${otherBase}/stolen` }).end();
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    process.env.FRANKENSTEIN_BROWSER_ALLOW = base;
  });
  afterAll(async () => {
    delete process.env.FRANKENSTEIN_BROWSER_ALLOW;
    await new Promise((r) => app.close(r));
    await new Promise((r) => other.close(r));
  });

  it('reads the title and main text of an allowlisted page, blocking an off-list subresource', async () => {
    const out = await read({ url: `${base}/exhibit`, read: 'text' });
    if (!out.ok) throw new Error(out.failure.message);
    expect(out.result.content).toMatchObject({ title: 'Saved exhibit: Owls', text: 'Three owls, each credited.', status: 200 });
    expect((out.result.content as { refused: string[] }).refused.join()).toMatch(/outside the allowlist/);
    expect(otherHits).toEqual([]);
  }, 30_000);

  it('follows a redirect that stays inside the allowlist', async () => {
    const out = await read({ url: `${base}/hop` });
    if (!out.ok) throw new Error(out.failure.message);
    expect(out.result.content).toMatchObject({ title: 'Saved exhibit: Owls', finalUrl: `${base}/exhibit` });
  }, 30_000);

  it('refuses a non-allowlisted URL before launching, and a redirect that leaves the allowlist', async () => {
    expect(await read({ url: `${otherBase}/stolen` })).toMatchObject({ ok: false, failure: { state: 'permission_missing', message: expect.stringMatching(/not on the browser allowlist/) } });
    const away = await read({ url: `${base}/away` });
    expect(away).toMatchObject({ ok: false, failure: { state: 'permission_missing', message: expect.stringMatching(/tried to leave the allowlist/) } });
    expect(otherHits).toEqual([]);
  }, 30_000);
});
