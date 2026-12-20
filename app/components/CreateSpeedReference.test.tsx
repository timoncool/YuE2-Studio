import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { CreateSpeedReference } from './CreateSpeedReference';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'sl' }) }));

test('renders the YuE2 benchmark heading, median and speed units in Slovenian', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    await act(async () => root.render(<CreateSpeedReference profile="yue2-quality-q8" id="speed" />));
    expect(host.textContent).toContain('Referenčna hitrost na RTX 4090 · Windows 11');
    expect(host.textContent).toContain('Mediana treh ogretih zagonov');
    expect(host.textContent).toContain('zvočnih s/s');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
