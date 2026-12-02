import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { translations, type TranslationKey } from '../i18n/translations';
import { apiUrl } from '../services/apiBase';
import { YueModelSetPicker } from './YueModelSetPicker';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ language: 'en', t: (key: TranslationKey) => translations.en[key] }),
}));
vi.mock('../services/studioQueries', () => ({ useStudioConnection: () => ({ offline: false, failedPolls: 0 }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it.each([true, false])('selects the saved custom set (ready: %s) and switches to the recommended set in one click', async customReady => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onChanged = vi.fn();
  let selectedProfileId: string | null = null;
  const request = vi.fn<typeof fetch>(async (url, options) => {
    if (url === apiUrl('/setup/catalog')) return Response.json({
      recommended_profile_id: 'light',
      profiles: [{ id: 'light', label: 'Light', components: ['light-backbone', 'vae'], total_bytes: 2 }],
      components: [{ id: 'custom-backbone', filename: 'custom-backbone.gguf' }],
    });
    if (url === apiUrl('/setup/status')) return Response.json({
      selected_profile_id: selectedProfileId,
      selected_component_ids: selectedProfileId ? ['light-backbone', 'vae'] : ['custom-backbone', 'vae'],
      installed_components: customReady ? ['custom-backbone', 'light-backbone', 'vae'] : ['light-backbone', 'vae'],
    });
    if (url === apiUrl('/setup/select') && options?.method === 'POST') {
      selectedProfileId = JSON.parse(String(options.body)).profile_id;
      return Response.json({});
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', request);

  try {
    await act(async () => root.render(<YueModelSetPicker manage onChanged={onChanged} />));
    const group = host.querySelector('[role="radiogroup"]')!;
    const customLabel = [...group.querySelectorAll('label')].find(label => label.textContent === 'Custom compatible set')!;
    const custom = customLabel.querySelector('input')!;
    const recommended = group.querySelector<HTMLInputElement>('input[value="light"]')!;
    expect(custom.type).toBe('radio');
    expect(custom.name).toBe(recommended.name);
    expect(custom.checked).toBe(true);
    expect(recommended.checked).toBe(false);
    expect(customLabel.parentElement?.querySelector('button')).toBeNull();
    expect([...host.querySelectorAll('button')].some(button => button.textContent?.startsWith('Download'))).toBe(false);
    if (customReady) {
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(host.querySelector('[role="status"]')?.textContent).toBe('Ready to create');
    } else {
      expect(host.querySelector('[role="alert"]')?.textContent).toBe('Still to download: custom-backbone.gguf.');
    }

    await act(async () => recommended.click());
    expect(request.mock.calls.filter(([, options]) => options?.method === 'POST')).toEqual([
      [apiUrl('/setup/select'), expect.objectContaining({ body: JSON.stringify({ profile_id: 'light' }) })],
    ]);
    expect(onChanged).toHaveBeenCalledOnce();
    expect(recommended.checked).toBe(true);
    expect(group.contains(customLabel)).toBe(false);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
