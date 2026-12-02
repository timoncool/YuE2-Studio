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

it.each([
  { customReady: true, reselectCustom: false },
  { customReady: false, reselectCustom: false },
  { customReady: true, reselectCustom: true },
])('uses server readiness ($customReady) and respects the last choice (reselect custom: $reselectCustom)', async ({ customReady, reselectCustom }) => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onChanged = vi.fn();
  const customIds = customReady ? ['custom-backbone', 'vae', 'optional-decoder', 'optional-transcriber'] : ['custom-backbone', 'vae'];
  let finishProfileSelection!: () => void;
  const profileSelection = new Promise<void>(resolve => { finishProfileSelection = resolve; });
  let selectedProfileId: string | null = null;
  const request = vi.fn<typeof fetch>(async (url, options) => {
    if (url === apiUrl('/setup/catalog')) return Response.json({
      recommended_profile_id: 'light',
      profiles: [{ id: 'light', label: 'Light', components: ['light-backbone', 'vae'], total_bytes: 2 }],
      components: [{ id: 'custom-backbone', filename: 'custom-backbone.gguf' }],
    });
    if (url === apiUrl('/setup/status')) return Response.json({
      selected_profile_id: selectedProfileId,
      selected_component_ids: selectedProfileId ? null : customIds,
      // Optional parts are absent in both cases; only the server knows the implicit companion is required.
      installed_components: ['custom-backbone', 'light-backbone', 'vae', ...(customReady ? ['companion-v9'] : [])],
      ready: selectedProfileId !== null || customReady,
    });
    if (url === apiUrl('/setup/select') && options?.method === 'POST') {
      const selection = JSON.parse(String(options.body));
      if (selection.profile_id && reselectCustom) await profileSelection;
      if (!selection.profile_id) expect(selection.component_ids).toEqual(customIds);
      selectedProfileId = selection.profile_id ?? null;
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
      expect(customLabel.querySelector('[aria-label="installed"]')).not.toBeNull();
      expect(host.querySelector('[role="status"]')).toBeNull();
    } else {
      expect(host.querySelector('[role="alert"]')?.textContent).toBe('Custom compatible set: not downloaded');
      expect(host.querySelector('[role="status"]')).toBeNull();
    }

    await act(async () => recommended.click());
    expect(request.mock.calls.filter(([, options]) => options?.method === 'POST')).toEqual([
      [apiUrl('/setup/select'), expect.objectContaining({ body: JSON.stringify({ profile_id: 'light' }) })],
    ]);
    if (reselectCustom) {
      expect(recommended.checked).toBe(true);
      await act(async () => custom.click());
      expect(custom.checked).toBe(true);
      expect(onChanged).not.toHaveBeenCalled();
      expect(request.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
      await act(async () => finishProfileSelection());
      expect(request.mock.calls.filter(([, options]) => options?.method === 'POST').map(([, options]) => JSON.parse(String(options?.body)))).toEqual([
        { profile_id: 'light' }, { component_ids: customIds },
      ]);
      expect(onChanged).toHaveBeenCalledOnce();
      expect(selectedProfileId).toBeNull();
      expect(group.contains(customLabel)).toBe(true);
      expect(custom.checked).toBe(true);
      return;
    }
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
