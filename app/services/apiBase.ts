/**
 * Where the studio service lives.
 *
 * In the packaged desktop application the UI is served from Tauri's asset
 * protocol, so a relative `/setup/status` never reaches the service — it
 * resolves against the asset host and comes back as the HTML shell, which the
 * caller then fails to parse as JSON. Development is different again: the Vite
 * server proxies those paths.
 *
 * The shell supplies the verified loopback port before the document's scripts
 * run. Browser tabs keep their same-origin API or an explicit build override.
 */

const DEFAULT_BASE = 'http://127.0.0.1:8791';
const desktopPort = (globalThis as { __YUE_STUDIO_SERVICE_PORT__?: unknown }).__YUE_STUDIO_SERVICE_PORT__;
const validDesktopPort = typeof desktopPort === 'number' && Number.isInteger(desktopPort)
  && desktopPort >= 1 && desktopPort <= 65535;

/** The desktop could not start or verify its selected listener. Don't fall back to Vite's proxy or the default port. */
export const STUDIO_API_BLOCKED = desktopPort !== undefined && !validDesktopPort;

/** Paths owned by the studio service; everything else is left untouched. */
const SERVICE_PREFIXES = ['/v1', '/setup', '/engine', '/health', '/mcp', '/editor'];

function resolveBase(): string {
  if (validDesktopPort) return `http://127.0.0.1:${desktopPort}`;
  if (STUDIO_API_BLOCKED) return '';
  const override = import.meta.env.VITE_STUDIO_API_BASE;
  if (override) return override.replace(/\/$/, '');
  // Only the desktop window's own pages live on another host than the service.
  // A browser - the dev server, which proxies these paths, or the service
  // itself handing the page to another computer, on whatever port a router
  // forwards - keeps requests same-origin.
  if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol) && location.hostname !== 'tauri.localhost') return '';
  return DEFAULT_BASE;
}

export const API_BASE = resolveBase();

export function apiUrl(path: string): string {
  if (!path.startsWith('/')) return path;
  // Also keep media URLs, editor links and other non-fetch consumers off the Vite proxy.
  if (STUDIO_API_BLOCKED) return 'about:blank';
  if (!API_BASE) return path;
  return `${API_BASE}${path}`;
}

function isServicePath(path: string): boolean {
  return SERVICE_PREFIXES.some(prefix => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * Rewrites service-owned relative requests once, centrally, so every caller can
 * keep using readable paths and no screen can be left behind pointing at the
 * wrong host.
 */
export function installApiBase(): void {
  if (typeof window === 'undefined' || (!API_BASE && !STUDIO_API_BLOCKED)) return;
  const original = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const base = new URL(window.location.href);
    let url: URL;
    try {
      url = new URL(input instanceof Request ? input.url : String(input), base);
    } catch {
      return original(input, init);
    }
    // Custom desktop URL schemes can serialize their origin as "null".
    // Two unrelated opaque URLs must not be treated as the same service.
    const sameOrigin = url.origin === base.origin
      && (base.origin !== 'null' || (url.protocol === base.protocol && url.host === base.host));
    if (sameOrigin && !url.username && !url.password && isServicePath(url.pathname)) {
      if (STUDIO_API_BLOCKED) return Promise.reject(new TypeError('The local studio service is unavailable.'));
      const target = apiUrl(url.pathname + url.search + url.hash);
      return original(input instanceof Request ? new Request(target, input) : target, init);
    }
    return original(input, init);
  };
}
