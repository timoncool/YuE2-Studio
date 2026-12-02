import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '../../context/I18nContext';
import * as winamp from '../../services/winamp';
import { WinampMode } from './WinampMode';

const rawDetail = 'Could not render the Winamp skin.\n'.repeat(80).trimEnd();

vi.mock('webamp/lazy', () => ({
  default: class {
    async renderInto() { throw new Error(rawDetail); }
    pause() {}
    dispose() {}
  },
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it('keeps the whole startup error and its controls in a keyboard-scrollable shaped region', async () => {
  const skins = vi.spyOn(winamp, 'winampSkins').mockResolvedValue([]);
  const copyText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  const onExit = vi.fn();
  const globalKeyDown = vi.fn();
  document.addEventListener('keydown', globalKeyDown);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);

  try {
    await act(async () => root.render(
      <I18nProvider>
        <WinampMode queue={[]} startIndex={0} startSeconds={0} playing={false} volume={0.65} shuffle repeat={false}
          library={[]} playlists={[]} sourcePlaylistId={null} onSavePlaylist={vi.fn()} onExit={onExit} />
      </I18nProvider>,
    ));
    await act(async () => { await vi.dynamicImportSettled(); });

    const region = host.querySelector<HTMLElement>('[data-winamp-shape][role="region"]')!;
    const title = 'Could not start Winamp';
    expect(region.getAttribute('aria-label')).toBe(title);
    expect(region.classList.contains('max-h-[calc(100%_-_1.5rem)]')).toBe(true);
    expect(region.classList.contains('overflow-y-auto')).toBe(true);
    expect(region.tabIndex).toBe(0);
    const alert = region.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain(title);
    expect(alert.textContent).not.toContain(rawDetail);

    const controls = Array.from(alert.querySelectorAll('button'));
    expect(controls.map(button => [button.textContent, button.tabIndex])).toEqual([
      ['Back to the studio', 0], ['Details', 0], ['Copy', 0],
    ]);
    const [leave, details, copy] = controls;
    details.focus();
    expect(document.activeElement).toBe(details);
    act(() => details.click());
    expect(details.getAttribute('aria-expanded')).toBe('true');
    expect(alert.textContent).toContain(rawDetail);

    region.focus();
    expect(document.activeElement).toBe(region);
    for (const key of ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      region.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(globalKeyDown).not.toHaveBeenCalled();

    copy.focus();
    expect(document.activeElement).toBe(copy);
    await act(async () => copy.click());
    expect(copyText).toHaveBeenCalledExactlyOnceWith(`${title}\n\n${rawDetail}`);

    leave.focus();
    expect(document.activeElement).toBe(leave);
    act(() => leave.click());
    expect(onExit).toHaveBeenCalledExactlyOnceWith({ songId: null, seconds: 0, playing: false, volume: 0.65, shuffle: true, repeat: false });
  } finally {
    act(() => root.unmount());
    host.remove();
    document.removeEventListener('keydown', globalKeyDown);
    copyText.mockRestore();
    skins.mockRestore();
  }
});
