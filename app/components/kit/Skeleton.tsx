export function Skeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div aria-hidden="true" data-skeleton className="space-y-3">
      {Array.from({ length: lines }, (_, index) => (
        <div key={index} className="h-12 animate-pulse rounded-xl bg-[var(--color-surface-2)]" />
      ))}
    </div>
  );
}
