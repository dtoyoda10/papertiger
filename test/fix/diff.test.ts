import { expect, test } from 'vitest';
import { unifiedDiff } from '../../src/fix/diff.js';

const numbered = (count: number): string[] => Array.from({ length: count }, (_, index) => `line ${index + 1}`);
const text = (lines: readonly string[]): string => lines.map((line) => `${line}\n`).join('');

test('equal texts have no diff', () => {
  expect(unifiedDiff('same\n', 'same\n', 'a/x', 'b/x')).toBe('');
});

test('changes further apart than two contexts get separate hunks with correct line numbers', () => {
  const before = numbered(20);
  const after = [...before];
  after[1] = 'second';
  after.splice(15, 1);
  expect(unifiedDiff(text(before), text(after), 'a/x', 'b/x')).toBe(
    text([
      '--- a/x',
      '+++ b/x',
      '@@ -1,5 +1,5 @@',
      ' line 1',
      '-line 2',
      '+second',
      ' line 3',
      ' line 4',
      ' line 5',
      '@@ -13,7 +13,6 @@',
      ' line 13',
      ' line 14',
      ' line 15',
      '-line 16',
      ' line 17',
      ' line 18',
      ' line 19',
    ]),
  );
});

test('changes within two contexts of each other share one hunk', () => {
  const before = numbered(12);
  const after = [...before];
  after[2] = 'third';
  after[9] = 'tenth';
  const diff = unifiedDiff(text(before), text(after), 'a/x', 'b/x');
  expect(diff.match(/^@@.*@@$/gm)).toEqual(['@@ -1,12 +1,12 @@']);
});

test('a missing final newline is marked and a single-line range omits its count', () => {
  expect(unifiedDiff('{}', '{}\n', 'a/x', 'b/x')).toBe(text(['--- a/x', '+++ b/x', '@@ -1 +1 @@', '-{}', '\\ No newline at end of file', '+{}']));
});
