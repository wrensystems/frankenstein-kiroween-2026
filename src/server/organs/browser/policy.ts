import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Browser allowlist. Default: this server's own loopback origin (where a saved
 * exhibit page lives). FRANKENSTEIN_BROWSER_ALLOW adds comma-separated origins
 * or origin+path prefixes. Read on every call, so a change needs no restart.
 */
export function browserAllowlist(env: NodeJS.ProcessEnv = process.env): string[] {
  const port = env.PORT ?? '4317';
  const extra = (env.FRANKENSTEIN_BROWSER_ALLOW ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  // shortcut: literal loopback only. A hostname (even "localhost") is resolved later by Chromium and
  // could resolve or rebind to another address; there is no OS/network egress boundary yet. Add a
  // pinned proxy or egress sandbox, with private-address and rebinding tests, before public hosts.
  return [`http://127.0.0.1:${port}`, ...extra.filter(isLiteralLoopback)];
}

/** Entries of FRANKENSTEIN_BROWSER_ALLOW that are ignored because they are not literal loopback. */
export function ignoredAllowEntries(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.FRANKENSTEIN_BROWSER_ALLOW ?? '').split(',').map((s) => s.trim()).filter(Boolean).filter((e) => !isLiteralLoopback(e));
}

/** http(s) URL whose host is a literal 127.0.0.0/8 or [::1] address, never a name. */
export function isLiteralLoopback(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  return u.hostname === '[::1]' || /^127(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(u.hostname);
}

/** Only these methods are ever sent: a page cannot write through a read organ. */
export const READ_METHODS = new Set(['GET', 'HEAD']);

/**
 * True when `url` is http(s), carries no credentials, has the same origin as an
 * allowlist entry and its path equals or continues that entry's path after "/".
 * Query strings are allowed (pages and their assets use them); never a raw prefix.
 */
export function allowedUrl(url: string, allow: string[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return false;
  if (!isLiteralLoopback(url)) return false;
  return allow.some((entry) => {
    let a: URL;
    try {
      a = new URL(entry);
    } catch {
      return false;
    }
    if (a.origin !== u.origin) return false;
    const base = a.pathname.replace(/\/+$/, '');
    return base === '' || u.pathname === base || u.pathname.startsWith(`${base}/`);
  });
}

/**
 * Decide one hop of a request. A 3xx answer is followed only when its Location
 * resolves inside the allowlist too, so a redirect cannot leave it.
 */
export function redirectAllowed(from: string, status: number, location: string | undefined, allow: string[]): { ok: true; to?: string } | { ok: false; reason: string } {
  if (status < 300 || status >= 400) return { ok: true };
  if (!location) return { ok: false, reason: `redirect ${status} without a Location` };
  let to: string;
  try {
    to = new URL(location, from).toString();
  } catch {
    return { ok: false, reason: `redirect ${status} to an unreadable Location` };
  }
  return allowedUrl(to, allow) ? { ok: true, to } : { ok: false, reason: `redirect to ${new URL(to).origin} is outside the allowlist` };
}

/**
 * The pinned chromium-headless-shell for this playwright-core version, already
 * installed (never downloaded here). FRANKENSTEIN_BROWSER_PATH overrides.
 */
export function headlessShellPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.FRANKENSTEIN_BROWSER_PATH) return existsSync(env.FRANKENSTEIN_BROWSER_PATH) ? env.FRANKENSTEIN_BROWSER_PATH : undefined;
  try {
    const require = createRequire(import.meta.url);
    const browsers = JSON.parse(readFileSync(join(dirname(require.resolve('playwright-core/package.json')), 'browsers.json'), 'utf8')) as { browsers: { name: string; revision: string }[] };
    const revision = browsers.browsers.find((b) => b.name === 'chromium-headless-shell')?.revision;
    if (!revision) return undefined;
    const root =
      env.PLAYWRIGHT_BROWSERS_PATH ??
      (process.platform === 'win32' ? join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'ms-playwright') : process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches', 'ms-playwright') : join(homedir(), '.cache', 'ms-playwright'));
    const dir = join(root, `chromium_headless_shell-${revision}`);
    const exe =
      process.platform === 'win32'
        ? join(dir, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')
        : process.platform === 'darwin'
          ? join(dir, `chrome-headless-shell-mac-${process.arch === 'arm64' ? 'arm64' : 'x64'}`, 'chrome-headless-shell')
          : join(dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
    return existsSync(exe) ? exe : undefined;
  } catch {
    return undefined;
  }
}
