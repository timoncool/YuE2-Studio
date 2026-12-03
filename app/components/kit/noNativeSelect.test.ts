import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const appRoot = join(__dirname, '..', '..');

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return ['public', 'node_modules', 'data'].includes(name) ? [] : sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

it('draws every choice from a list with kit/Select, never a native select element', () => {
  const offenders = sources(appRoot).filter(path => /<select[\s>]/.test(readFileSync(path, 'utf8')));
  expect(offenders).toEqual([]);
});
