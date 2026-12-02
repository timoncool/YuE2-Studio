import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { fetchAdapters, importAdapter } from '../services/adapters';
import { AdaptersPage } from './AdaptersPage';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, language: 'en' }),
}));

vi.mock('../services/adapters', async importOriginal => ({
  ...await importOriginal<typeof import('../services/adapters')>(),
  fetchAdapters: vi.fn(),
  importAdapter: vi.fn(),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it('disables LoRA file selection while an upload is pending', async () => {
  vi.mocked(fetchAdapters).mockResolvedValue({
    slots: [],
    installed: [],
    catalog: [],
    engine_checked: false,
    download: null,
    installing: [],
  });
  let rejectImport!: (reason: Error) => void;
  vi.mocked(importAdapter).mockReturnValueOnce(new Promise((_, reject) => {
    rejectImport = reject;
  }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  try {
    await act(async () => root.render(<AdaptersPage />));
    act(() => host.querySelector<HTMLButtonElement>('[role="tab"]')!.click());
    const openImport = [...host.querySelectorAll('button')].find(button => button.textContent === 'adaptersImport')!;
    act(() => openImport.click());

    const picker = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find(button => button.textContent === 'adaptersImport')!;
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const openPicker = vi.spyOn(input, 'click');
    expect(picker.disabled).toBe(false);
    act(() => picker.click());
    expect(openPicker).toHaveBeenCalledTimes(1);

    const file = new File(['weights'], 'adapter.safetensors');
    Object.defineProperty(input, 'files', { value: [file] });
    act(() => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(importAdapter).toHaveBeenCalledWith('', [file]);
    expect(picker.disabled).toBe(true);
    act(() => picker.click());
    expect(openPicker).toHaveBeenCalledTimes(1);

    await act(async () => rejectImport(new Error('Upload failed')));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(openImport.disabled).toBe(false);
    act(() => openImport.click());
    const reopenedPicker = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find(button => button.textContent === 'adaptersImport')!;
    expect(reopenedPicker.disabled).toBe(false);
    act(() => reopenedPicker.click());
    expect(openPicker).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
