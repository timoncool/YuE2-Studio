import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

const setPort = (port: unknown) => vi.stubGlobal('__YUE_STUDIO_SERVICE_PORT__', port);

it('uses the verified desktop port for REST, media and MCP before installing fetch', async () => {
  setPort(18791);
  vi.stubEnv('VITE_STUDIO_API_BASE', 'http://127.0.0.1:8791');
  const fetcher = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal('fetch', fetcher);
  const { API_BASE, apiUrl, installApiBase, STUDIO_API_BLOCKED } = await import('./apiBase');
  expect(STUDIO_API_BLOCKED).toBe(false);
  expect(API_BASE).toBe('http://127.0.0.1:18791');
  expect(apiUrl('/mcp/window')).toBe(`${API_BASE}/mcp/window`);
  expect(apiUrl('/v1/library/media/song')).toBe(`${API_BASE}/v1/library/media/song`);
  installApiBase();

  const post = { method: 'POST', body: '{"window":1}' };
  await window.fetch('/mcp/window/focus', post);
  expect(fetcher).toHaveBeenLastCalledWith(`${API_BASE}/mcp/window/focus`, post);
  await window.fetch(new URL('/health', window.location.href));
  expect(fetcher).toHaveBeenLastCalledWith(`${API_BASE}/health`, undefined);
  const request = new Request(new URL('/v1/music/jobs', window.location.href));
  const init = { headers: { 'X-Read': '1' } };
  await window.fetch(request, init);
  expect(fetcher).toHaveBeenLastCalledWith(expect.objectContaining({ url: `${API_BASE}/v1/music/jobs`, method: 'GET' }), init);
  await window.fetch('/news.json');
  expect(fetcher).toHaveBeenLastCalledWith('/news.json', undefined);
});

it.each([null, 0, 65536, '18791'])('does not send service requests to any fallback when desktop port is %s', async port => {
  setPort(port);
  vi.stubEnv('VITE_STUDIO_API_BASE', 'http://127.0.0.1:8791');
  const fetcher = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal('fetch', fetcher);
  const { API_BASE, apiUrl, installApiBase, STUDIO_API_BLOCKED } = await import('./apiBase');
  expect(STUDIO_API_BLOCKED).toBe(true);
  expect(API_BASE).toBe('');
  expect(apiUrl('/v1/library/media/song')).toBe('about:blank');
  installApiBase();
  await expect(window.fetch('/mcp/window/focus', { method: 'POST' })).rejects.toThrow('unavailable');
  await expect(window.fetch(new Request(new URL('/health', window.location.href)))).rejects.toThrow('unavailable');
  expect(fetcher).not.toHaveBeenCalled();
  await window.fetch('/news.json');
  expect(fetcher).toHaveBeenCalledExactlyOnceWith('/news.json', undefined);
});

it('leaves ordinary browser requests same-origin unless a development override was supplied', async () => {
  setPort(undefined);
  vi.stubGlobal('location', new URL('http://localhost:19091/'));
  vi.stubEnv('VITE_STUDIO_API_BASE', '');
  const { API_BASE, apiUrl, STUDIO_API_BLOCKED } = await import('./apiBase');
  expect(STUDIO_API_BLOCKED).toBe(false);
  expect(API_BASE).toBe('');
  expect(apiUrl('/mcp')).toBe('/mcp');
  vi.stubEnv('VITE_STUDIO_API_BASE', 'http://127.0.0.1:39091/');
  vi.resetModules();
  expect((await import('./apiBase')).apiUrl('/mcp')).toBe('http://127.0.0.1:39091/mcp');
});

it.each([18791, null])('resolves relative service routes without touching other fetches (port %s)', async port => {
  setPort(port);
  const fetcher = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal('fetch', fetcher);
  const { API_BASE, installApiBase } = await import('./apiBase');
  const originalPage = window.location.href;
  installApiBase();
  const service = '/v1/music/jobs?q=one%20two#job';
  const init = { headers: { 'X-Studio': 'test' } };
  try {
    for (const page of ['/', '/nested/page']) {
      window.history.replaceState(null, '', page);
      for (const prefix of ['', './', '../']) {
        const input = prefix + service.slice(1);
        const targetIsService = page === '/' || prefix === '../';
        fetcher.mockClear();
        if (targetIsService && port === null) {
          await expect(window.fetch(input, init)).rejects.toThrow('unavailable');
          expect(fetcher).not.toHaveBeenCalled();
        } else {
          await window.fetch(input, init);
          expect(fetcher).toHaveBeenCalledExactlyOnceWith(targetIsService ? API_BASE + service : input, init);
        }
      }
    }

    for (const untouched of [
      new URL('https://updates.example/v1/music/jobs?q=one#job'),
      '//updates.example/v1/music/jobs',
      './assets/v1/music/jobs',
      'http://[',
    ]) {
      fetcher.mockClear();
      await window.fetch(untouched, init);
      expect(fetcher).toHaveBeenCalledExactlyOnceWith(untouched, init);
    }

    const requestPath = '/v1/music/jobs?q=one%20two';
    const request = new Request(new URL(requestPath, window.location.href), {
      method: 'POST', body: 'payload', headers: { 'X-Original': '1' },
    });
    fetcher.mockClear();
    if (port === null) {
      await expect(window.fetch(request, init)).rejects.toThrow('unavailable');
      expect(fetcher).not.toHaveBeenCalled();
    } else {
      await window.fetch(request, init);
      const [forwarded, forwardedInit] = fetcher.mock.calls[0];
      expect(forwarded).toBeInstanceOf(Request);
      expect(forwarded.url).toBe(API_BASE + requestPath);
      expect(forwarded.method).toBe('POST');
      expect(forwarded.headers.get('X-Original')).toBe('1');
      expect(await forwarded.text()).toBe('payload');
      expect(forwardedInit).toBe(init);
    }
  } finally {
    window.history.replaceState(null, '', originalPage);
  }
});
