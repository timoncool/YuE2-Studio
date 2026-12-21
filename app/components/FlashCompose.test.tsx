import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiUrl } from '../services/apiBase';
import { FlashCompose } from './FlashCompose';

const fetchMock = vi.fn<typeof fetch>();
const writeText = vi.fn<(text: string) => Promise<void>>();
const request = {
  style: 'folk', lyrics: 'verse', seed: 7,
  music_source: { kind: 'native', engine: 'hotstep', model: 'A' },
  parameters: { stream: true },
} as const;
const audio = {
  engine: 'audio.cpp',
  request: { ...request, music_source: { kind: 'audio_cpp', model: 'A' } },
} as const;
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;

function render(props: Partial<React.ComponentProps<typeof FlashCompose>> = {}) {
  return act(async () => {
    root.render(<FlashCompose engine="hotstep" model="A" language="en" canScore request={request} {...props} />);
  });
}

const buttons = () => Array.from(host.querySelectorAll('button'));
const button = (text: string) => buttons().find(item => item.textContent === text)!;
const click = (text = 'Get codes') => act(async () => button(text).click());
const alert = () => host.querySelector('[role="alert"]')?.textContent;
const values = () => Array.from(host.querySelectorAll('textarea'), area => area.value);

function pendingRequest() {
  let resolve!: (response: Response) => void;
  fetchMock.mockReturnValueOnce(new Promise<Response>(done => { resolve = done; }));
  return (body: unknown) => act(async () => resolve(Response.json(body)));
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetchMock.mockReset());
  vi.stubGlobal('navigator', { clipboard: { writeText: writeText.mockReset().mockResolvedValue(undefined) } });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await render();
  await act(async () => host.querySelector('summary')!.click());
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('does not submit on viewing, invalid forms or changes; gates score by engine and capability', async () => {
  expect(host.querySelector('details')!.open).toBe(true);
  expect(button('Score only')).toBeUndefined();
  await render({ ...audio, canScore: false });
  expect(button('Score only')).toBeUndefined();
  await render({ ...audio, request: null, language: 'ru' });
  expect(host.querySelector('summary')!.textContent).toBe('Без рендера аудио');
  expect(button('Только ноты').disabled).toBe(true);
  expect(button('Получить коды').disabled).toBe(true);
  await click('Получить коды');
  await render({ request: { ...request, seed: 10 } });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('posts a non-streaming snapshot once and copies only on demand, retaining manual selection', async () => {
  const finish = pendingRequest();
  await act(async () => {
    button('Get codes').click();
    button('Get codes').click();
  });
  expect(button('Get codes').disabled).toBe(true);
  await render({ request: { ...request, seed: 9 } });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe(apiUrl('/v1/music/recipes/hotstep/compose'));
  expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } });
  expect(JSON.parse(String(init!.body))).toEqual({
    model: 'A', stop_after: 'semantic', request: { ...request, parameters: { stream: false } },
  });
  expect(request.parameters.stream).toBe(true);
  await finish({ abc: 'X:1', semantic_codes: '0, 32767', plan: { music_end: 'length', extra: 'private' } });
  expect(values()).toEqual(['X:1', '0, 32767']);
  expect(host.textContent).toContain('Length limit reached');
  expect(host.textContent).not.toContain('private');
  expect(host.textContent).toContain('YuE2 (25 codes/s)');
  expect(buttons().every(item => item.type === 'button')).toBe(true);
  expect(writeText).not.toHaveBeenCalled();
  await click('Copy');
  expect(writeText).toHaveBeenCalledWith('X:1');
  writeText.mockRejectedValueOnce(new Error('denied'));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Copy: Codes: 2"]')!.click());
  expect(writeText).toHaveBeenLastCalledWith('0, 32767');
  expect(host.textContent).toContain('manually');
  const area = host.querySelectorAll('textarea')[1];
  expect(area.readOnly).toBe(true);
  area.select();
  expect(area.selectionEnd).toBe(area.value.length);
});

it('requires ABC for score-only and does not promise code transfer for audio.cpp', async () => {
  await render(audio);
  fetchMock.mockResolvedValueOnce(Response.json({ abc: '  ', semantic_codes: '1' }));
  await click('Score only');
  expect(alert()).toContain('ABC');
  fetchMock.mockResolvedValueOnce(Response.json({ abc: 'X:2', plan: { music_end: 'context' } }));
  await click('Score only');
  const [url, init] = fetchMock.mock.calls[1];
  expect(url).toBe(apiUrl('/v1/music/recipes/audio.cpp/compose'));
  expect(JSON.parse(String(init!.body))).toMatchObject({ stop_after: 'abc', request: { music_source: audio.request.music_source } });
  expect(values()).toEqual(['X:2']);
  expect(host.textContent).toContain('Context limit reached');
  expect(alert()).toBeUndefined();
  fetchMock.mockResolvedValueOnce(Response.json({ semantic_codes: '1' }));
  await click();
  expect(values()).toEqual(['1']);
  expect(host.textContent).not.toContain('YuE2');
});

it('rejects malformed or oversized streams and limits the HOT transfer hint', async () => {
  for (const invalid of [undefined, [], 1, '', ' ', '1,', ',1', '0,,1', '1, ,2', '1 2', '+1', '-1',
    '1.5', '1e2', '0x1', '\uFEFF1', '32768', '1,'.repeat(15000) + '0']) {
    fetchMock.mockResolvedValueOnce(Response.json({ semantic_codes: invalid, abc: 'X:1' }));
    await click();
    expect(alert()).toContain('32767');
    expect(values()).toEqual([]);
  }
  for (const count of [7500, 7501, 15000]) {
    const codes = Array(count).fill('2').join(',');
    fetchMock.mockResolvedValueOnce(Response.json({ semantic_codes: codes }));
    await click();
    expect(values()).toEqual([codes]);
    expect(host.textContent!.includes('YuE2')).toBe(count <= 7500);
  }
});

it('allows retry after HTTP and network errors and ignores cancelled work during retry', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 })).mockRejectedValueOnce(new Error('offline'));
  for (let i = 0; i < 2; i++) {
    await click();
    expect(alert()).toContain('Try again');
  }
  const cancelled = pendingRequest();
  await click();
  await click('Stop waiting');
  expect(fetchMock.mock.calls[2][1]!.signal!.aborted).toBe(true);
  const finish = pendingRequest();
  await click();
  await cancelled({ semantic_codes: '3' });
  expect(button('Get codes').disabled).toBe(true);
  expect(values()).toEqual([]);
  await finish({ semantic_codes: '4' });
  expect(values()).toEqual(['4']);
  expect(alert()).toBeUndefined();
});

it('isolates A–B–A, resets on engine switch and aborts on unmount', async () => {
  const old = pendingRequest();
  await click();
  await render({ model: 'B' });
  expect(fetchMock.mock.calls[0][1]!.signal!.aborted).toBe(true);
  await render();
  fetchMock.mockResolvedValueOnce(Response.json({ semantic_codes: '9' }));
  await click();
  await old({ semantic_codes: '8' });
  expect(values()).toEqual(['9']);
  await render(audio);
  expect(values()).toEqual([]);
  pendingRequest();
  await click();
  await act(async () => root.render(null));
  expect(fetchMock.mock.calls[2][1]!.signal!.aborted).toBe(true);
});
