import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';

const ROW_HEIGHT = 88;
const GAP = 8;
const OVERSCAN = 8;

interface LibraryWindowProps<T> {
    items: readonly T[];
    itemKey: (item: T) => string;
    renderItem: (item: T) => ReactNode;
    scrollRef: RefObject<HTMLDivElement | null>;
}

function rowAt(offsets: number[], position: number) {
    let first = 0;
    let last = offsets.length - 1;
    while (first + 1 < last) {
        const middle = Math.floor((first + last) / 2);
        if (offsets[middle] <= position) first = middle;
        else last = middle;
    }
    return first;
}

function MeasuredRow({ rowKey, observerRef, children }: {
    rowKey: string;
    observerRef: RefObject<ResizeObserver | null>;
    children: ReactNode;
}) {
    const measure = useCallback((row: HTMLDivElement | null) => {
        if (!row) return;
        observerRef.current?.observe(row);
        return () => observerRef.current?.unobserve(row);
    }, [observerRef]);
    return <div data-library-row={rowKey} className="min-w-0 space-y-2" ref={measure}>{children}</div>;
}

export function LibraryWindow<T>({ items, itemKey, renderItem, scrollRef }: LibraryWindowProps<T>) {
    const listRef = useRef<HTMLDivElement>(null);
    const heights = useRef(new Map<string, number>());
    const [revision, setRevision] = useState(0);
    const [range, setRange] = useState({ first: 0, end: 1 + OVERSCAN });
    const geometry = useMemo(() => {
        const keys = items.map(itemKey);
        const indices = new Map<string, number>();
        const offsets = [0];
        keys.forEach((key, index) => {
            indices.set(key, index);
            offsets.push(offsets[index] + (heights.current.get(key) ?? ROW_HEIGHT) + GAP);
        });
        return { keys, indices, offsets };
    }, [items, itemKey, revision]);
    const previous = useRef<{ geometry: typeof geometry; listTop: number } | null>(null);
    const observerRef = useRef<ResizeObserver | null>(null);

    const updateViewport = (scroll: HTMLDivElement, list: HTMLDivElement) => {
        const listTop = list.getBoundingClientRect().top - scroll.getBoundingClientRect().top
            - scroll.clientTop + scroll.scrollTop;
        const old = previous.current;
        if (old && old.geometry !== geometry && scroll.scrollTop > 0 && scroll.scrollTop >= old.listTop) {
            const oldIndex = rowAt(old.geometry.offsets, scroll.scrollTop - old.listTop);
            const newIndex = geometry.indices.get(old.geometry.keys[oldIndex]);
            if (newIndex !== undefined) {
                scroll.scrollTop += listTop - old.listTop + geometry.offsets[newIndex] - old.geometry.offsets[oldIndex];
            } else if (scroll.scrollTop - listTop >= geometry.offsets[items.length]) {
                // A filter removed the anchor and this position is beyond the new list.
                scroll.scrollTop = listTop;
            }
        }
        previous.current = { geometry, listTop };
        const top = scroll.scrollTop - listTop;
        const bottom = top + scroll.clientHeight;
        // Scrolling within the same rows should not re-render every visible song.
        const first = Math.max(0, rowAt(geometry.offsets, top) - OVERSCAN);
        const end = rowAt(geometry.offsets, bottom) + 1 + OVERSCAN;
        if (first !== range.first || end !== range.end) setRange({ first, end });
    };
    const updateRef = useRef(updateViewport);
    useLayoutEffect(() => {
        updateRef.current = updateViewport;
        const scroll = scrollRef.current;
        const list = listRef.current;
        if (scroll && list) updateViewport(scroll, list);
    });

    useEffect(() => {
        const scroll = scrollRef.current;
        const list = listRef.current;
        if (!scroll || !list) return;

        let frame: number | undefined;
        let changed = false;
        const schedule = () => {
            if (frame !== undefined) return;
            frame = window.requestAnimationFrame(() => {
                frame = undefined;
                if (changed) {
                    changed = false;
                    setRevision(value => value + 1);
                } else {
                    updateRef.current(scroll, list);
                }
            });
        };
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
            for (const { target } of entries) {
                const key = (target as HTMLElement).dataset.libraryRow;
                if (key === undefined) continue;
                const height = target.getBoundingClientRect().height;
                if (height > 0 && height !== (heights.current.get(key) ?? ROW_HEIGHT)) {
                    heights.current.set(key, height);
                    changed = true;
                }
            }
            schedule();
        });
        observerRef.current = observer;
        observer?.observe(scroll);
        for (const row of list.children) observer?.observe(row);
        scroll.addEventListener('scroll', schedule, { passive: true });
        if (!observer) window.addEventListener('resize', schedule);
        return () => {
            observerRef.current = null;
            observer?.disconnect();
            scroll.removeEventListener('scroll', schedule);
            if (!observer) window.removeEventListener('resize', schedule);
            if (frame !== undefined) window.cancelAnimationFrame(frame);
        };
    }, [scrollRef]);

    const end = Math.min(items.length, range.end);
    const first = Math.min(range.first, Math.max(0, end - 1));
    const paddingTop = geometry.offsets[first];
    const paddingBottom = geometry.offsets[items.length] - geometry.offsets[end];
    return (
        <div ref={listRef} className="flex flex-col gap-2"
            style={{ paddingTop, paddingBottom, overflowAnchor: 'none' }}>
            {items.slice(first, end).map((item, index) => {
                const key = geometry.keys[first + index];
                return (
                    <MeasuredRow key={key} rowKey={key} observerRef={observerRef}>
                        {renderItem(item)}
                    </MeasuredRow>
                );
            })}
        </div>
    );
}
