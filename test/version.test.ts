import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { VERSION } from '../src/version.js';

interface Manifest {
  version: string;
  dependencies?: Record<string, string>;
  scripts: Record<string, string>;
  bin: Record<string, string>;
  files: string[];
}

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as Manifest;

test('VERSION matches package.json', () => {
  expect(VERSION).toBe(manifest.version);
});

// `npx github:dtoyoda10/papertiger` installs the repository as it is committed: a runtime dependency or an
// install-time script would put a registry download or a build between the user and the first run. npm also
// installs a git dependency's devDependencies when a script is merely named `build`, hence `npm run bundle`.
test('the manifest ships the committed dist with no runtime dependencies and no install-time scripts', () => {
  expect(manifest.dependencies ?? {}).toEqual({});
  const installTime = ['preinstall', 'install', 'postinstall', 'prepare', 'prepack', 'build'];
  expect(Object.keys(manifest.scripts).filter((name) => installTime.includes(name))).toEqual([]);
  expect(manifest.bin).toEqual({ papertiger: 'dist/cli.js' });
  expect(manifest.files).toEqual(expect.arrayContaining(['dist', 'fixtures/demo']));
});
