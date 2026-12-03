import type React from 'react';

export function radioKeyDown(event: React.KeyboardEvent<HTMLElement>, index: number, count: number, select: (next: number) => void): void {
  let next: number;
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      next = (index + 1) % count;
      break;
    case 'ArrowLeft':
    case 'ArrowUp':
      next = (index + count - 1) % count;
      break;
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = count - 1;
      break;
    default:
      return;
  }

  event.preventDefault();
  const group = event.currentTarget.closest('[role="radiogroup"]');
  select(next);
  group?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
}
