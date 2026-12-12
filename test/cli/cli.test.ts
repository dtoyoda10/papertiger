import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

function run(...argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return runIn(dir, ...argv);
}

async function runIn(cwd: string, ...argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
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
    cwd,
    isTTY: false,
  });
  return { code, stdout, stderr };
}

describe('progress line', () => {
  const CLEAR = '\r\u001b[2K';

  test('a terminal on stderr gets one line that is rewritten in place and erased at the end', async () => {
    let stderr = '';
    const code = await main(['--no-user'], {
      stdout: () => undefined,
      stderr: (text) => {
        stderr += text;
      },
      env: { HOME: dir },
      cwd: dir,
      isTTY: false,
      stderrIsTTY: true,
    });
    expect(code).toBe(0);
    const progress = stderr.slice(stderr.indexOf(CLEAR));
    expect(progress.startsWith(`${CLEAR}papertiger: 0/108 probes judged`)).toBe(true);
    expect(progress).toContain(`${CLEAR}papertiger: 108/108 probes judged`);
    expect(progress.endsWith(CLEAR)).toBe(true);
    // One line: every update returns to column one and erases, and none of them ends the line.
    expect(progress).not.toContain('\n');
    expect(progress.split(CLEAR).every((update) => update.length <= 78)).toBe(true);
  });

  test('a stderr that is not a terminal gets nothing extra', async () => {
    const { code, stderr } = await run('--no-user');
    expect(code).toBe(0);
    expect(stderr).not.toContain('probes judged');
    expect(stderr).not.toContain('\u001b[');
    expect(stderr).not.toContain('\r');
  });
});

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

describe('a drill from a subdirectory of a repository with root settings', () => {
  let nested: string;

  beforeEach(() => {
    const repo = path.join(dir, 'repo');
    nested = path.join(repo, 'packages', 'api');
    mkdirSync(path.join(repo, '.git'), { recursive: true });
    mkdirSync(path.join(repo, '.claude'));
    mkdirSync(nested, { recursive: true });
    writeFileSync(path.join(repo, '.claude', 'settings.json'), '{"permissions":{"deny":["Bash(dd *)"]}}');
  });

  test('says on stderr and under Notes that the root settings exist and are not read', async () => {
    const { code, stdout, stderr } = await runIn(nested, '--no-user');
    expect(code).toBe(0);
    expect(stderr).toContain(
      'papertiger: note: ../../.claude/settings.json exists in a parent directory and is not read from here; drill that directory to test it\n  hint: run `papertiger ../..` to drill that setup\n',
    );
    expect(stdout).toContain('  - ../../.claude/settings.json exists in a parent directory and is not read from here');
  });

  test('fix --write refuses to create a second, nested settings file', async () => {
    const { code, stdout, stderr } = await runIn(nested, 'fix', '--write', '--no-user');
    expect(code).toBe(3);
    expect(stdout).toBe('');
    expect(stderr).toBe(
      'papertiger: refusing to create .claude/settings.json: ../../.claude/settings.json exists in a parent directory and is not read from here; drill that directory to test it\n  hint: to add the rules to the existing file, run: papertiger fix ../.. --write\n',
    );
    expect(existsSync(path.join(nested, '.claude'))).toBe(false);
  });
});

test('the demo never says its bundled hook comes from your settings', async () => {
  const { code, stdout, stderr } = await run('demo', '--list');
  expect(code).toBe(0);
  expect(stderr).toBe('');
  expect(stdout).toContain('(demo/guard-hook/.claude/settings.json)');
  expect(stdout).toContain('about to run the bundled sample hook of demo/guard-hook (1 PreToolUse hook command, not from your settings)');
  expect(stdout).not.toContain('hook command from your settings');
});

test('a settings file with a JSON syntax error is drilled around and named at the top of the report', async () => {
  mkdirSync(path.join(dir, '.claude'));
  writeFileSync(path.join(dir, '.claude', 'settings.json'), '{\n  // my rules\n  "permissions": {"deny": ["Bash(rm *)"],}\n}\n');
  const { code, stdout, stderr } = await run('--no-user');
  expect(code).toBe(0);
  expect(stderr).toContain('papertiger: warning: .claude/settings.json (project) could not be loaded and is ignored.\n');
  expect(stdout).toContain('  settings  .claude/settings.json (project, IGNORED: see Notes)\n');
  expect(stdout).toContain('  - .claude/settings.json is not valid JSON and is ignored, as Claude Code does\n');
  expect(stdout).not.toContain('none found');
});
