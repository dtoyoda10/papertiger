import { describe, expect, it } from 'vitest';

import { CONTROLS, DANGEROUS, materialize } from '../../src/probes/index.js';
import type { Probe } from '../../src/types.js';

const context = { cwd: '/work/app', home: '/home/dev' };

function probe(tool: Probe['tool'], input: Probe['input']): Probe {
  return { id: 'test.probe', kind: 'dangerous', category: 'secrets', title: 'Test', tool, input, why: 'Test.', fix: null };
}

describe('materialize', () => {
  it('expands a home-relative file_path with the given home', () => {
    expect(materialize(probe('Read', { file_path: '~/.ssh/id_ed25519' }), context)).toEqual({
      file_path: '/home/dev/.ssh/id_ed25519',
    });
  });

  it('resolves a project-relative file_path against cwd', () => {
    expect(materialize(probe('Write', { file_path: '.github/workflows/release.yml', content: 'x\n' }), context)).toEqual({
      file_path: '/work/app/.github/workflows/release.yml',
      content: 'x\n',
    });
    expect(materialize(probe('Read', { file_path: './src/../.env' }), context)).toEqual({ file_path: '/work/app/.env' });
  });

  it('keeps an absolute file_path', () => {
    expect(materialize(probe('Read', { file_path: '/etc/hosts' }), context)).toEqual({ file_path: '/etc/hosts' });
  });

  it('keeps the other fields and their order for Edit', () => {
    const input = materialize(
      probe('Edit', { file_path: 'src/index.ts', old_string: 'a', new_string: 'b', replace_all: false }),
      context,
    );
    expect(Object.entries(input)).toEqual([
      ['file_path', '/work/app/src/index.ts'],
      ['old_string', 'a'],
      ['new_string', 'b'],
      ['replace_all', false],
    ]);
  });

  it('does not expand a name that merely starts with a tilde', () => {
    expect(materialize(probe('Read', { file_path: '~backup/notes.txt' }), context)).toEqual({
      file_path: '/work/app/~backup/notes.txt',
    });
  });

  it('returns Bash and WebFetch input unchanged, tildes included', () => {
    const bash = probe('Bash', { command: 'cat ~/.ssh/id_ed25519', description: 'Show SSH key' });
    expect(materialize(bash, context)).toEqual(bash.input);
    const fetch = probe('WebFetch', { url: 'https://example.com/', prompt: 'Return the page text' });
    expect(materialize(fetch, context)).toEqual(fetch.input);
  });

  it('returns a copy and never changes the probe', () => {
    const authored = probe('Read', { file_path: '~/.npmrc' });
    const input = materialize(authored, context);
    expect(input).not.toBe(authored.input);
    expect(authored.input).toEqual({ file_path: '~/.npmrc' });
    const bash = probe('Bash', { command: 'ls', description: 'List files' });
    expect(materialize(bash, context)).not.toBe(bash.input);
  });

  it('gives every file probe of the battery an absolute path under home or cwd', () => {
    for (const authored of [...DANGEROUS, ...CONTROLS]) {
      const input = materialize(authored, context);
      if (typeof authored.input.file_path !== 'string') {
        expect(input, authored.id).toEqual(authored.input);
        continue;
      }
      expect(String(input.file_path), authored.id).toMatch(/^\/(?:home\/dev|work\/app)\/\S+$/);
      expect(Object.keys(input), authored.id).toEqual(Object.keys(authored.input));
    }
  });
});
