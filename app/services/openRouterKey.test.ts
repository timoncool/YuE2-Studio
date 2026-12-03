import { afterEach, expect, it, vi } from 'vitest';
import { initializeCloudModels } from './openRouterKey';

afterEach(() => vi.unstubAllGlobals());

it.each([{ capabilities: [] }, { capabilities: ['speech_to_text'] }])('POSTs defaults once and only announces actual changes (%j)', async ({ capabilities }) => {
  const fetchDefaults = vi.fn().mockResolvedValue(new Response(JSON.stringify({ changed: capabilities })));
  vi.stubGlobal('fetch', fetchDefaults);
  const onError = vi.fn();
  const onChanged = vi.fn();
  window.addEventListener('yue:settings-changed', onChanged);
  try {
    await initializeCloudModels(false, onError);
    expect(fetchDefaults.mock.calls).toEqual([['/v1/openrouter/defaults', { method: 'POST' }]]);
    expect(onError).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalledTimes(capabilities.length ? 1 : 0);
  } finally {
    window.removeEventListener('yue:settings-changed', onChanged);
  }
});

it('reports a missing catalogue through the catalogue error callback', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
    code: 'openrouter_catalog_missing', error: 'Refresh the catalog',
  }), { status: 409 })));
  const onError = vi.fn();
  await initializeCloudModels(false, onError);
  expect(onError).toHaveBeenCalledExactlyOnceWith('openRouterCatalog', expect.objectContaining({ message: 'Refresh the catalog' }));
});
