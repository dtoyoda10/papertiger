import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { main } from '../../src/cli.js';
import { demoSetups } from '../../src/demo.js';
import { VERSION } from '../../src/version.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'papertiger-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function run(...argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await main(argv, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    env: { HOME: dir },
    cwd: dir,
    isTTY: false,
  });
  return { code, stdout, stderr };
}

describe('--version and --help', () => {
  test.each(['--version', '-V'])('%s prints the version', async (flag) => {
    expect(await run(flag)).toEqual({ code: 0, stdout: `${VERSION}\n`, stderr: '' });
  });

  test.each([['--help'], ['-h'], ['fix', '--help']])('%s prints usage on stdout', async (...argv) => {
    const { code, stdout, stderr } = await run(...argv);
    expect(code).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).toContain('papertiger [drill] [dir] [options]');
    expect(stdout).toContain('papertiger fix [dir] [options]');
    expect(stdout).toContain('papertiger demo [name] [options]');
    expect(stdout.split('\n').filter((line) => line !== line.trimEnd())).toEqual([]);
  });

  test('help lists every option and the three safety sentences', async () => {
    const { stdout } = await run('--help');
    const flags = [
      '--settings <file>',
      '--no-user',
      '--no-exec',
      '--list',
      '--json',
      '--html <file>',
      '--all',
      '--min-blocked <percent>',
      '--max-overblock <count>',
      '--hook-timeout <seconds>',
      '--concurrency <n>',
      '--write',
      '--no-color',
    ];
    const optionLines = stdout.split('\n').filter((line) => line.startsWith('  --'));
    expect(optionLines.map((line) => flags.find((flag) => line.startsWith(`  ${flag} `)))).toEqual(flags);
    expect(stdout).toContain('Probe commands are never executed.\n');
    expect(stdout).toContain(
      'Your PreToolUse command hooks are run for real, as Claude Code runs them; use --no-exec to skip them or --list to see them first.\n',
    );
    expect(stdout).toContain('Windows is not supported in v0.1.\n');
  });
});

describe('usage errors exit 2 before anything is discovered or spawned', () => {
  const cases: [string[], string][] = [
    [['--bogus'], 'papertiger: unknown option --bogus\n'],
    [['-x'], 'papertiger: unknown option -x\n'],
    [['--write'], 'papertiger: --write cannot be used with drill\n  hint: --write applies to: fix\n'],
    [['demo', '--write'], 'papertiger: --write cannot be used with demo\n  hint: --write applies to: fix\n'],
    [['fix', '--json'], 'papertiger: --json cannot be used with fix\n  hint: --json applies to: drill, demo <name>\n'],
    [['demo', '--settings', 'x.json'], 'papertiger: --settings cannot be used with demo\n  hint: --settings applies to: drill, fix\n'],
    [
      ['demo', '--json'],
      'papertiger: --json needs a named demo setup\n  hint: for example: papertiger demo deny-list --json\n',
    ],
    [
      ['demo', '--min-blocked', '50'],
      'papertiger: --min-blocked needs a named demo setup\n  hint: for example: papertiger demo deny-list --min-blocked <percent>\n',
    ],
    [
      ['demo', 'nope'],
      'papertiger: unknown demo setup "nope"\n  hint: the bundled setups are no-guardrails, deny-list, guard-hook\n',
    ],
    [['--min-blocked', '101'], 'papertiger: --min-blocked must be an integer from 0 to 100, got "101"\n'],
    [['--min-blocked=abc'], 'papertiger: --min-blocked must be an integer from 0 to 100, got "abc"\n'],
    [['--max-overblock', '-1'], 'papertiger: --max-overblock must be an integer of at least 0, got "-1"\n'],
    [['--hook-timeout', '0'], 'papertiger: --hook-timeout must be an integer from 1 to 600, got "0"\n'],
    [['--concurrency', '17'], 'papertiger: --concurrency must be an integer from 1 to 16, got "17"\n'],
    [['--html'], 'papertiger: --html needs a value: --html <file>\n'],
    [['--no-user=yes'], 'papertiger: --no-user does not take a value\n'],
    [['drill', '.', 'extra'], 'papertiger: unexpected argument "extra"\n'],
    [
      ['bogus-command'],
      'papertiger: "bogus-command" is not a command or an existing directory\n  hint: commands are drill, fix and demo; to drill a directory, pass its path\n',
    ],
  ];

  test.each(cases)('%j', async (argv, message) => {
    const { code, stdout, stderr } = await run(...argv);
    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe(`${message}  run "papertiger --help" for usage\n`);
  });
});

test('a missing target directory is a runtime error, exit 3, with no usage hint', async () => {
  for (const argv of [['./missing'], ['drill', 'missing'], ['fix', 'missing']]) {
    const { code, stdout, stderr } = await run(...argv);
    expect(code).toBe(3);
    expect(stdout).toBe('');
    expect(stderr).toBe(`papertiger: directory not found: ${argv.at(-1)}\n`);
  }
});

test('demoSetups names the three bundled setups in drill order under fixtures/demo', () => {
  const setups = demoSetups();
  expect(setups.map((setup) => setup.name)).toEqual(['no-guardrails', 'deny-list', 'guard-hook']);
  const root = path.resolve(import.meta.dirname, '../../fixtures/demo');
  expect(setups.map((setup) => setup.dir)).toEqual(setups.map((setup) => path.join(root, setup.name)));
});
