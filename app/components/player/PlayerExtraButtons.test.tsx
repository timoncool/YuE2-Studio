import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { djStrings } from '../../i18n/dj';
import { setSidebarExtras } from '../../services/playerPanels';
import { PlayerExtraButtons } from './PlayerExtraButtons';

vi.mock('../../context/I18nContext', () => ({
  useI18n: () => ({ language: 'en', t: (key: string) => key }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const storageKey = 'studio.sidebarExtras';
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.removeItem(storageKey);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.removeItem(storageKey);
});

it('updates both sidebar layouts without removing the DJ button from the player bar', () => {
  act(() => root.render(
    <>
      <div data-layout="list"><PlayerExtraButtons layout="list" /></div>
      <div data-layout="rail"><PlayerExtraButtons layout="rail" /></div>
      <div data-layout="bar"><PlayerExtraButtons /></div>
    </>,
  ));
  const djButton = (layout: string) => host.querySelector(
    `[data-layout="${layout}"] button[aria-label="${djStrings.en.mode}"]`,
  );
  const barButton = djButton('bar');
  expect(barButton).not.toBeNull();
  expect(djButton('list')).not.toBeNull();
  expect(djButton('rail')).not.toBeNull();

  act(() => setSidebarExtras({ dj: false }));
  expect(djButton('list')).toBeNull();
  expect(djButton('rail')).toBeNull();
  expect(djButton('bar')).toBe(barButton);

  act(() => setSidebarExtras({ dj: true }));
  expect(djButton('list')).not.toBeNull();
  expect(djButton('rail')).not.toBeNull();
  expect(djButton('bar')).toBe(barButton);
});

it('shows DJ with a saved sidebar preference that predates its toggle', () => {
  localStorage.setItem(storageKey, JSON.stringify({ equalizer: false, visualizer: true, winamp: true }));
  act(() => root.render(<PlayerExtraButtons layout="list" />));

  expect(host.querySelector(`button[aria-label="${djStrings.en.mode}"]`)).not.toBeNull();
  expect(host.querySelector('button[title="eqTitle"]')).toBeNull();
});
