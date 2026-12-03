import { chromium, type Browser } from 'playwright-core';
import { z } from 'zod';
import { OrganFailure, type Organ } from '../../../shared/contracts';
import { READ_METHODS, allowedUrl, browserAllowlist, headlessShellPath, ignoredAllowEntries, redirectAllowed } from './policy';

/**
 * browser.read: open one allowlisted page and read its title or main text.
 *
 * Scope, per call: a fresh browser process with a throwaway profile and a fresh
 * context (no persistent profile, no cookies carried over), downloads denied,
 * service workers and WebSockets blocked, and every request, including each
 * redirect hop, checked against the allowlist (default: this server's own
 * loopback origin). Typed operations only: no clicking, typing or script.
 *
 * shortcut: this is a browser-level boundary, not an OS or network sandbox; the
 * process runs as the server's user. Upgrade with an OS sandbox before allowing
 * public origins.
 */

const Args = z.object({
  url: z.url().max(2000).describe('An allowlisted page, e.g. a saved exhibit on this server'),
  read: z.enum(['title', 'text']).default('title').describe('Read the page title, or its title and main text'),
});
type Args = z.infer<typeof Args>;

const MAX_TEXT = 4000;
const Content = z.object({
  url: z.string(),
  finalUrl: z.string(),
  status: z.number().int().nullable(),
  title: z.string(),
  text: z.string().optional(),
  /** Requests that were refused (origin and reason only). */
  refused: z.array(z.string()),
});
type Content = z.infer<typeof Content>;

const organ: Organ<Args, Content> = {
  name: 'browser.read',
  title: 'Read an allowlisted page',
  description: "Open one page on the browser allowlist (by default this server's own pages) in a fresh, isolated headless browser and read its title or main text.",
  effect: 'read',
  args: Args,
  result: Content,
  allowedTargets: browserAllowlist(),
  requiredGrants: [],
  dataClasses: [],
  timeoutMs: 20_000,
  artifactKinds: ['text'],
  connection: () =>
    headlessShellPath()
      ? { state: 'ready', service: 'chromium-headless-shell (local, pinned to playwright-core)' }
      : { state: 'unavailable', nextStep: 'Install the chromium-headless-shell build pinned by playwright-core, or set FRANKENSTEIN_BROWSER_PATH. Nothing is downloaded automatically.' },

  async run(args, ctx) {
    const allow = browserAllowlist();
    if (!allowedUrl(args.url, allow)) {
      const ignored = ignoredAllowEntries();
      throw new OrganFailure({
        state: 'permission_missing',
        message: `${safeOrigin(args.url)} is not on the browser allowlist.`,
        nextStep: `Only literal loopback pages (127.0.0.1) can be opened until a network boundary exists.${ignored.length ? ` Ignored allowlist entries: ${ignored.map(safeOrigin).join(', ')}.` : ''}`,
      });
    }
    const executablePath = headlessShellPath();
    if (!executablePath) throw new OrganFailure({ state: 'unavailable', message: 'No local headless browser is installed.' });

    const refused: string[] = [];
    let browser: Browser | undefined;
    const onAbort = () => void browser?.close().catch(() => undefined);
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    try {
      browser = await chromium.launch({ executablePath, headless: true, args: ['--no-first-run', '--disable-extensions'] });
      const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block', javaScriptEnabled: true });
      await context.routeWebSocket('**', (ws) => {
        refused.push(`${safeOrigin(ws.url())}: websocket`);
        void ws.close();
      });
      await context.route('**/*', async (route) => {
        const req = route.request();
        // A read organ never sends a write: page scripts cannot POST, PUT, PATCH or DELETE through it.
        if (!READ_METHODS.has(req.method())) {
          refused.push(`${safeOrigin(req.url())}: ${req.method()} is not a read`);
          return route.abort('blockedbyclient');
        }
        if (!allowedUrl(req.url(), allow)) {
          refused.push(`${safeOrigin(req.url())}: outside the allowlist`);
          return route.abort('blockedbyclient');
        }
        // Fetch this hop ourselves without following redirects, so every Location is checked too.
        let resp;
        try {
          resp = await route.fetch({ maxRedirects: 0 });
        } catch {
          return route.abort('failed');
        }
        const hop = redirectAllowed(req.url(), resp.status(), resp.headers().location, allow);
        if (!hop.ok) {
          refused.push(`${safeOrigin(req.url())}: ${hop.reason}`);
          return route.abort('blockedbyclient');
        }
        return route.fulfill({ response: resp });
      });
      const page = await context.newPage();
      // Any off-list request that still completed (escaped routing) makes the answer void.
      const escaped: string[] = [];
      page.on('requestfinished', (r) => {
        if (!allowedUrl(r.url(), allow) && !r.url().startsWith('data:')) escaped.push(r.url());
      });
      page.on('download', (d) => void d.cancel());
      let status: number | null = null;
      try {
        const resp = await page.goto(args.url, { waitUntil: 'domcontentloaded', timeout: 15_000 });
        status = resp?.status() ?? null;
      } catch (err) {
        if (refused.length) throw new OrganFailure({ state: 'permission_missing', message: `The page tried to leave the allowlist: ${refused.join('; ')}. Nothing was read.` });
        throw new OrganFailure({ state: 'unavailable', message: `The page did not open: ${(err as Error).message.split('\n')[0]}` });
      }
      const finalUrl = page.url();
      if (!allowedUrl(finalUrl, allow) || escaped.length) {
        throw new OrganFailure({ state: 'permission_missing', message: `The page ended outside the allowlist (${safeOrigin(escaped[0] ?? finalUrl)}). Nothing was read.` });
      }
      const title = (await page.title()).slice(0, 300);
      const text =
        args.read === 'text'
          ? ((await page.evaluate(() => ((document.querySelector('main') ?? document.body) as HTMLElement | null)?.innerText ?? '')) as string).replace(/\s+\n/g, '\n').trim().slice(0, MAX_TEXT)
          : undefined;
      const retrievedAt = ctx.now().toISOString();
      const own = allowedUrl(finalUrl, browserAllowlist({ PORT: process.env.PORT }));
      const provenance = {
        source: { name: own ? 'This Frankenstein server (local headless browser)' : `${new URL(finalUrl).host} (local headless browser)`, url: finalUrl },
        retrievedAt,
        rights: own ? { status: 'owner' as const, credit: 'A page served by this Frankenstein server.' } : { status: 'unknown' as const, credit: `Page at ${new URL(finalUrl).host}; check its own terms.` },
        sensitivity: 'personal' as const,
        dataOrigin: own ? ('owner' as const) : ('public' as const),
        execution: 'live' as const,
        note: refused.length ? `Refused: ${refused.join('; ')}` : undefined,
      };
      return {
        content: { url: args.url, finalUrl, status, title, text, refused },
        artifacts: [{ id: 'browser', kind: 'text', title: title || finalUrl, payload: { format: 'plain', body: text ?? title }, provenance }],
        provenance,
      };
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
      await browser?.close().catch(() => undefined);
    }
  },
};

function safeOrigin(url: string): string {
  try {
    const u = new URL(url);
    // file: and javascript: addresses have the origin "null"; name the kind of address instead.
    return u.origin === 'null' ? `A ${u.protocol} address` : u.origin;
  } catch {
    return 'an unreadable address';
  }
}

export default organ;
