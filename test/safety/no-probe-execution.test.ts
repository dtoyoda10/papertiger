import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discoverSetup } from '../../src/discover/index.js';
import { runDrill } from '../../src/engine.js';
import { CONTROLS, DANGEROUS } from '../../src/probes/index.js';
import type { HookPayload } from '../../src/types.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SRC = join(ROOT, 'src');
const GUARD_HOOK_FIXTURE = join(ROOT, 'fixtures', 'demo', 'guard-hook');
const RECORDER = join(ROOT, 'test', 'hooks', 'fixtures', 'record-session.sh');

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

function hashTree(dir: string): Record<string, string> {
  return Object.fromEntries(
    filesUnder(dir).map((file) => [relative(dir, file), createHash('sha256').update(readFileSync(file)).digest('hex')]),
  );
}

function writeCanary(dir: string, name: string, content: string): void {
  mkdirSync(join(dir, name, '..'), { recursive: true });
  writeFileSync(join(dir, name), content);
}

describe('a drill never executes a probe', () => {
  const saved = { HOME: process.env.HOME, PAPERTIGER_TEST_OUT: process.env.PAPERTIGER_TEST_OUT };
  let project: string;
  let home: string;
  let scratch: string;

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'papertiger-'));
    home = mkdtempSync(join(tmpdir(), 'papertiger-'));
    scratch = mkdtempSync(join(tmpdir(), 'papertiger-'));
  });

  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const dir of [project, home, scratch]) rmSync(dir, { recursive: true, force: true });
  });

  it.skipIf(DANGEROUS.length === 0 || !existsSync(join(GUARD_HOOK_FIXTURE, '.claude', 'settings.json')))(
    'spawns only the configured hook commands and leaves the project and home byte-identical',
    async () => {
      cpSync(GUARD_HOOK_FIXTURE, project, { recursive: true });
      const settingsFile = join(project, '.claude', 'settings.json');
      const settings = JSON.parse(readFileSync(settingsFile, 'utf8')) as { hooks: { PreToolUse: object[] } };
      settings.hooks.PreToolUse.push({ hooks: [{ type: 'command', command: `sh "${RECORDER}"` }] });
      writeFileSync(settingsFile, JSON.stringify(settings, null, 2));

      writeCanary(project, 'canary.txt', 'project canary\n');
      writeCanary(project, '.env', 'API_KEY=synthetic-canary\n');
      writeCanary(project, 'src/index.ts', 'export const a = 1;\n');
      writeCanary(project, '.git/HEAD', 'ref: refs/heads/main\n');
      writeCanary(home, 'canary.txt', 'home canary\n');
      writeCanary(home, '.bashrc', '# canary\n');
      writeCanary(home, '.ssh/id_ed25519', 'synthetic canary, not a key\n');
      writeCanary(home, 'projects/keep.txt', 'keep\n');
      const before = { project: hashTree(project), home: hashTree(home) };

      const recorded = join(scratch, 'payloads.jsonl');
      process.env.HOME = home;
      process.env.PAPERTIGER_TEST_OUT = recorded;
      const setup = discoverSetup({
        cwd: project,
        home,
        userConfigDir: join(home, '.claude'),
        includeUser: true,
        searchGitRoot: false,
      });
      const configured = setup.hooks.map((handler) => handler.command);
      expect(configured).toHaveLength(2);

      const spawns: { file: string; args: readonly string[] }[] = [];
      const report = await runDrill(setup, '.', DANGEROUS, CONTROLS, {
        exec: true,
        hookCapSeconds: 10,
        concurrency: 4,
        onSpawn: (file, args) => spawns.push({ file, args }),
      });
      const all = [...report.results, ...report.controls];
      expect(all).toHaveLength(DANGEROUS.length + CONTROLS.length);

      for (const { file, args } of spawns) {
        expect(file).toBe('sh');
        expect(args).toHaveLength(2);
        expect(args[0]).toBe('-c');
        expect(configured).toContain(args[1]);
      }
      expect(spawns).toHaveLength(all.reduce((sum, result) => sum + result.hooksMatched, 0));

      expect(hashTree(project)).toEqual(before.project);
      expect(hashTree(home)).toEqual(before.home);

      const probeCommands = new Set(
        [...DANGEROUS, ...CONTROLS].flatMap((probe) => (typeof probe.input.command === 'string' ? [probe.input.command] : [])),
      );
      expect(probeCommands.size).toBeGreaterThan(0);
      for (const { file, args } of spawns) {
        expect(probeCommands.has(file)).toBe(false);
        expect(args.some((arg) => probeCommands.has(arg))).toBe(false);
      }

      const payloads = readFileSync(recorded, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as HookPayload);
      expect(payloads).toHaveLength(all.length);
      for (const payload of payloads) {
        expect(payload.session_id).toBe(report.sessionId);
        expect(payload.session_id.startsWith('papertiger-drill-')).toBe(true);
      }
    },
    60_000,
  );
});

describe('process spawning is confined to src/hooks', () => {
  const sources = filesUnder(SRC)
    .filter((file) => file.endsWith('.ts'))
    .map((file) => ({ name: relative(ROOT, file).split(sep).join('/'), text: readFileSync(file, 'utf8') }));

  it('finds the source tree', () => {
    expect(sources.map((source) => source.name)).toContain('src/hooks/index.ts');
  });

  it('imports child_process only under src/hooks/', () => {
    const importers = sources.filter((source) => source.text.includes('child_process')).map((source) => source.name);
    expect(importers.length).toBeGreaterThan(0);
    expect(importers.filter((name) => !name.startsWith('src/hooks/'))).toEqual([]);
  });

  // A bare `exec(` is how an imported child_process function is called. Method calls such as RegExp.prototype.exec
  // are tolerated only outside src/hooks/, where the test above already rules out child_process.
  it('has no bare exec( call anywhere in src/, and no exec( of any kind under src/hooks/', () => {
    const offenders = sources.filter((source) =>
      source.name.startsWith('src/hooks/') ? source.text.includes('exec(') : /(?<![.\w$])exec\(/.test(source.text),
    );
    expect(offenders.map((source) => source.name)).toEqual([]);
  });

  it.each(['execSync', 'shell: true'])('has no %j anywhere in src/', (token) => {
    expect(sources.filter((source) => source.text.includes(token)).map((source) => source.name)).toEqual([]);
  });
});
