import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from './AuthContext';

const DISPLAY_NAME_KEY = 'music3.displayName';
let host: HTMLDivElement;
let root: Root;

function Profile() {
  const { user, setDisplayName } = useAuth();
  return (
    <>
      <output>{user.username}</output>
      <button type="button" onClick={() => setDisplayName(' Local Studio ')}>Choose name</button>
      <button type="button" onClick={() => setDisplayName('')}>Clear name</button>
    </>
  );
}

function mountProfile(key: string) {
  act(() => root.render(<AuthProvider key={key}><Profile /></AuthProvider>));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('removes the legacy default once and keeps an explicit Local Studio name after reload', () => {
  localStorage.setItem(DISPLAY_NAME_KEY, 'Local Studio');
  mountProfile('initial');
  expect(host.querySelector('output')?.textContent).toBe('');
  expect(localStorage.getItem(DISPLAY_NAME_KEY)).toBeNull();

  act(() => host.querySelectorAll('button')[0].click());
  expect(localStorage.getItem(DISPLAY_NAME_KEY)).toBe('Local Studio');
  mountProfile('reload');
  expect(host.querySelector('output')?.textContent).toBe('Local Studio');

  act(() => host.querySelectorAll('button')[1].click());
  mountProfile('after-clear');
  expect(host.querySelector('output')?.textContent).toBe('');
});

it('keeps a name chosen in an earlier session and never migrates twice', () => {
  localStorage.setItem(DISPLAY_NAME_KEY, 'My Studio');
  mountProfile('initial');
  expect(host.querySelector('output')?.textContent).toBe('My Studio');
  expect(localStorage.getItem('music3.displayNameMigrated')).toBe('1');
  localStorage.setItem(DISPLAY_NAME_KEY, 'Local Studio');
  mountProfile('reload');
  expect(host.querySelector('output')?.textContent).toBe('Local Studio');
});
