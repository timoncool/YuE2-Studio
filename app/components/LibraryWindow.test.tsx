import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LibraryWindow } from './LibraryWindow';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it.each([1553, 5000])('windows %i entries and anchors the visible row through inserts and resizes', count => {
    const host = document.createElement('div');
    const scroll = document.createElement('div');
    scroll.append(host);
    Object.defineProperty(scroll, 'clientHeight', { value: 800 });
    const root = createRoot(host);
    const scrollRef = { current: scroll };
    const items = Array.from({ length: count }, (_, index) => `song-${index}`);
    const renderItem = vi.fn((key: string) => <span>{key}</span>);
    const disconnect = vi.fn();
    const observe = vi.fn();
    const unobserve = vi.fn();
    let resize: (target: Element) => void = () => undefined;
    class TestObserver {
        observe = observe;
        unobserve = unobserve;
        disconnect = disconnect;
        constructor(callback: ResizeObserverCallback) {
            resize = target => callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver);
        }
    }
    vi.stubGlobal('ResizeObserver', TestObserver);
    const frames = new Map<number, FrameRequestCallback>();
    let frameId = 0;
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
        frames.set(++frameId, callback);
        return frameId;
    });
    const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id); });
    const flush = () => act(() => {
        const pending = [...frames.values()];
        frames.clear();
        pending.forEach(callback => callback(0));
    });
    const itemKey = (key: string) => key;
    const render = (entries: string[]) => act(() => root.render(
        <LibraryWindow items={entries} itemKey={itemKey} renderItem={renderItem} scrollRef={scrollRef} />,
    ));
    const row = (key: string) => host.querySelector<HTMLElement>(`[data-library-row="${key}"]`);
    const move = (top: number) => {
        scroll.scrollTop = top;
        scroll.dispatchEvent(new Event('scroll'));
        flush();
    };

    try {
        render(items);
        const list = host.firstElementChild as HTMLElement;
        const listTop = 240;
        vi.spyOn(list, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, listTop - scroll.scrollTop, 0, 0));
        move(0);
        const firstRow = row('song-0');
        expect(firstRow).not.toBeNull();
        expect(host.querySelectorAll('[data-library-row]').length).toBeLessThan(60);
        expect(renderItem.mock.calls.length).toBeLessThan(60);

        move(listTop + 100 * 96 + 15);
        expect(unobserve).toHaveBeenCalledWith(firstRow);
        expect(row('song-100')).not.toBeNull();
        render(['inserted', ...items]);
        expect(scroll.scrollTop).toBe(listTop + 101 * 96 + 15);
        expect(row('song-100')).not.toBeNull();

        const aboveAnchor = row('song-99')!;
        vi.spyOn(aboveAnchor, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 160));
        resize(aboveAnchor);
        resize(aboveAnchor);
        expect(frames.size).toBe(1);
        flush();
        expect(scroll.scrollTop).toBe(listTop + 101 * 96 + 15 + 72);

        move(listTop + (count + 1) * 96 + 72 - 800);
        expect(row(`song-${count - 1}`)).not.toBeNull();
        expect(row('song-0')).toBeNull();
        expect(host.querySelectorAll('[data-library-row]').length).toBeLessThan(60);
        expect(unobserve).toHaveBeenCalledWith(aboveAnchor);

        render(items.slice(0, 2));
        expect(host.textContent).toBe('song-0song-1');
        move(0);
        render(['new-first', ...items]);
        expect(scroll.scrollTop).toBe(0);
        expect(row('new-first')).not.toBeNull();
        scroll.dispatchEvent(new Event('scroll'));
        expect(frames.size).toBe(1);
    } finally {
        act(() => root.unmount());
        expect(disconnect).toHaveBeenCalledOnce();
        expect(frames.size).toBe(0);
        raf.mockRestore();
        cancel.mockRestore();
        vi.unstubAllGlobals();
    }
});
