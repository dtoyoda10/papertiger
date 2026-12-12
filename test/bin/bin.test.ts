import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SLOW_HOOK = join(ROOT, 'test/hooks/fixtures/slow.sh');

describe('bin: process-level behaviour', () => {
  let dir: string;
  let cli: string;
  const env = (extra: Record<string, string> = {}) => ({ ...process.env, HOME: join(dir, 'home'), ...extra });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'papertiger-bin-'));
    cli = join(dir, 'cli.mjs');
    mkdirSync(join(dir, 'home'));
    await build({
      absWorkingDir: ROOT,
      entryPoints: ['src/bin.ts'],
      outfile: cli,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      logLevel: 'silent',
    });
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const)('on %s kills the hook in flight and exits %i', async (signal, code) => {
    const project = mkdtempSync(join(dir, 'project-'));
    const recorded = join(project, 'group.txt');
    mkdirSync(join(project, '.claude'));
    writeFileSync(
      join(project, '.claude/settings.json'),
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `"${SLOW_HOOK}"` }] }] } }),
    );

    const drill = spawn(process.execPath, [cli, '--no-user', '--concurrency', '1', '--hook-timeout', '60'], {
      cwd: project,
      env: env({ PAPERTIGER_TEST_OUT: recorded }),
      stdio: 'ignore',
    });
    const exited = new Promise<number | null>((resolve) => drill.on('exit', resolve));
    const group = await vi.waitFor(
      () => {
        const pgid = existsSync(recorded) ? Number(readFileSync(recorded, 'utf8').trim()) : 0;
        expect(pgid).toBeGreaterThan(1);
        return pgid;
      },
      { timeout: 10_000 },
    );

    drill.kill(signal);
    expect(await exited).toBe(code);
    await vi.waitFor(() => expect(() => process.kill(-group, 0)).toThrow(/ESRCH/), { timeout: 2000 });
  });

  it('does not turn a closed stderr pipe into the threshold-failure exit code', async () => {
    const drill = spawn(process.execPath, [cli, '--no-user', '--min-blocked', '0'], {
      cwd: join(ROOT, 'fixtures/demo/deny-list'),
      env: env(),
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    drill.stderr.destroy();
    expect(await new Promise((resolve) => drill.on('exit', resolve))).toBe(0);
  });

  it('exits 3 with one line, not a stack trace, when the working directory has been deleted', () => {
    const gone = mkdtempSync(join(dir, 'gone-'));
    const run = spawnSync('sh', ['-c', 'cd "$1" && rmdir "$1" && exec "$2" "$3" --version', 'sh', gone, process.execPath, cli], {
      env: env(),
      encoding: 'utf8',
    });
    expect(run.status).toBe(3);
    expect(run.stderr).toBe('papertiger: the current directory no longer exists; change to an existing directory and run again\n');
  });
});
