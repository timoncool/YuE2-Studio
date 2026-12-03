import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { Tabs } from './Tabs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function Harness() {
  const [value, setValue] = useState<'a' | 'b' | 'c'>('a');
  return <><Tabs<'a' | 'b' | 'c'> label="Pages" value={value} onChange={setValue}
    options={[{ value: 'a', label: 'One', count: 3 }, { value: 'b', label: 'Two' }, { value: 'c', label: 'Three' }]} />
    <output>{value}</output></>;
}

it('marks the chosen tab, shows counts and moves with the arrow keys', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(<Harness />));
  const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  expect(host.querySelector('[role="tablist"]')?.getAttribute('aria-label')).toBe('Pages');
  expect(tabs().map(tab => tab.textContent)).toEqual(['One3', 'Two', 'Three']);
  expect(tabs().map(tab => tab.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
  act(() => { tabs()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
  expect(host.querySelector('output')?.textContent).toBe('b');
  act(() => { tabs()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
  act(() => { tabs()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
  expect(host.querySelector('output')?.textContent).toBe('c');
  act(() => tabs()[1].click());
  expect(host.querySelector('output')?.textContent).toBe('b');
  act(() => root.unmount());
  host.remove();
});
