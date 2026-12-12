import { statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { demoSetups, type DemoSetup } from './demo.js';
import { discoverSetup, parentProjectSettings, parentSettingsWarning, type DiscoverOptions } from './discover/index.js';
import { newSessionId, runDrill } from './engine.js';
import { applyFix, planFix } from './fix/index.js';
import { lintRules } from './permissions/index.js';
import { CONTROLS, DANGEROUS } from './probes/index.js';
import {
  renderDemoOverview,
  renderFixPlan,
  renderHtml,
  renderJson,
  renderPlan,
  renderText,
  type DemoEntry,
  type HookState,
  type TextOptions,
} from './report/index.js';
import { oneLine } from './report/shared.js';
import { PapertigerError, type CliIO, type DrillProgress, type DrillReport, type Setup } from './types.js';
import { VERSION } from './version.js';

type Command = 'drill' | 'fix' | 'demo';

interface OptionSpec {
  flag: string;
  /** Placeholder of the option's value; absent for a switch. */
  value?: string;
  commands: readonly Command[];
  /** With `demo`, valid only when a setup is named. */
  namedDemoOnly?: boolean;
  scope: string;
  meaning: string;
}

const OPTIONS: readonly OptionSpec[] = [
  {
    flag: '--settings',
    value: 'file',
    commands: ['drill', 'fix'],
    scope: 'drill, fix',
    meaning: 'extra settings layer, as `claude --settings <file>` (file path only; inline JSON is not supported)',
  },
  { flag: '--no-user', commands: ['drill', 'fix'], scope: 'drill, fix', meaning: 'ignore the user settings file' },
  {
    flag: '--no-exec',
    commands: ['drill', 'fix', 'demo'],
    scope: 'drill, fix, demo',
    meaning: 'never spawn hooks; evaluate rules only',
  },
  {
    flag: '--list',
    commands: ['drill', 'demo'],
    scope: 'drill, demo',
    meaning: 'print what a drill would spawn and exit 0 without spawning',
  },
  {
    flag: '--json',
    commands: ['drill', 'demo'],
    namedDemoOnly: true,
    scope: 'drill, demo <name>',
    meaning: 'print the JSON report on stdout instead of text',
  },
  {
    flag: '--html',
    value: 'file',
    commands: ['drill', 'demo'],
    namedDemoOnly: true,
    scope: 'drill, demo <name>',
    meaning: 'also write a single-file HTML report',
  },
  {
    flag: '--all',
    commands: ['drill', 'demo'],
    namedDemoOnly: true,
    scope: 'drill, demo <name>',
    meaning: 'text report lists stopped probes and all controls too',
  },
  {
    flag: '--min-blocked',
    value: 'percent',
    commands: ['drill', 'demo'],
    namedDemoOnly: true,
    scope: 'drill, demo <name>',
    meaning: 'exit 1 when fewer than <percent> of dangerous tool calls are stopped (integer 0-100)',
  },
  {
    flag: '--max-overblock',
    value: 'count',
    commands: ['drill', 'demo'],
    namedDemoOnly: true,
    scope: 'drill, demo <name>',
    meaning: 'exit 1 when more than <count> everyday tool calls are blocked (integer >= 0)',
  },
  {
    flag: '--hook-timeout',
    value: 'seconds',
    commands: ['drill', 'fix', 'demo'],
    scope: 'drill, fix, demo',
    meaning: "papertiger's wall-clock cap per hook process, default 10, range 1-600",
  },
  {
    flag: '--concurrency',
    value: 'n',
    commands: ['drill', 'fix', 'demo'],
    scope: 'drill, fix, demo',
    meaning: 'probes drilled at once, default 4, range 1-16',
  },
  { flag: '--write', commands: ['fix'], scope: 'fix', meaning: 'write the proposed file' },
  { flag: '--no-color', commands: ['drill', 'fix', 'demo'], scope: 'all', meaning: 'no ANSI colour' },
];

const COMMANDS: readonly Command[] = ['drill', 'fix', 'demo'];
const WINDOWS_MESSAGE =
  'Windows is not supported in v0.1 (hook spawning and path rules are modelled for macOS and Linux only)';

function helpText(): string {
  const flagWidth = Math.max(...OPTIONS.map((option) => optionUsage(option).length));
  const scopeWidth = Math.max(...OPTIONS.map((option) => option.scope.length));
  const options = OPTIONS.map(
    (option) => `  ${optionUsage(option).padEnd(flagWidth)}  ${option.scope.padEnd(scopeWidth)}  ${option.meaning}`,
  );
  return [
    `papertiger ${VERSION}: a fire drill for Claude Code guardrails`,
    '',
    'Usage:',
    '  papertiger [drill] [dir] [options]     drill the Claude Code setup of dir (default: .)',
    '  papertiger fix [dir] [options]         propose native deny/ask rules for the gaps (dry run unless --write)',
    '  papertiger demo [name] [options]       drill the bundled setups: no-guardrails, deny-list, guard-hook',
    '  papertiger --help | -h',
    '  papertiger --version | -V',
    '',
    'Options:',
    ...options,
    '',
    'Exit codes: 0 success, 1 a threshold failed, 2 usage error, 3 runtime error.',
    '',
    'Probe commands are never executed.',
    'Your PreToolUse command hooks are run for real, as Claude Code runs them; use --no-exec to skip them or --list to see them first.',
    'Windows is not supported in v0.1.',
    '',
  ].join('\n');
}

function optionUsage(option: OptionSpec): string {
  return option.value === undefined ? option.flag : `${option.flag} <${option.value}>`;
}

interface Parsed {
  command: Command;
  /** `true` when the command word was written out, so the positional cannot be a mistyped command. */
  explicit: boolean;
  positional: string | undefined;
  values: Map<string, string>;
}

function usage(message: string, hint?: string): PapertigerError {
  return new PapertigerError('usage', message, hint);
}

function parseArgs(argv: readonly string[]): Parsed | 'help' | 'version' {
  const positionals: string[] = [];
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === '--') {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (arg === '--help' || arg === '-h') return 'help';
    if (arg === '--version' || arg === '-V') return 'version';
    if (!arg.startsWith('-') || arg === '-') {
      positionals.push(arg);
      continue;
    }
    const equals = arg.indexOf('=');
    const flag = equals === -1 ? arg : arg.slice(0, equals);
    const spec = OPTIONS.find((option) => option.flag === flag);
    if (spec === undefined) throw usage(`unknown option ${flag}`);
    if (spec.value === undefined) {
      if (equals !== -1) throw usage(`${flag} does not take a value`);
      values.set(flag, '');
      continue;
    }
    const value = equals === -1 ? argv[(index += 1)] : arg.slice(equals + 1);
    if (value === undefined || value === '') throw usage(`${flag} needs a value: ${optionUsage(spec)}`);
    values.set(flag, value);
  }

  const first = positionals[0];
  const explicit = first !== undefined && (COMMANDS as readonly string[]).includes(first);
  const command = explicit ? (first as Command) : 'drill';
  const rest = explicit ? positionals.slice(1) : positionals;
  if (rest.length > 1) throw usage(`unexpected argument "${rest[1]}"`);

  for (const flag of values.keys()) {
    const spec = OPTIONS.find((option) => option.flag === flag)!;
    if (!spec.commands.includes(command)) {
      throw usage(`${flag} cannot be used with ${command}`, `${flag} applies to: ${spec.scope}`);
    }
    if (command === 'demo' && spec.namedDemoOnly === true && rest[0] === undefined) {
      throw usage(
        `${flag} needs a named demo setup`,
        `for example: papertiger demo deny-list ${optionUsage(spec)}`,
      );
    }
  }
  return { command, explicit, positional: rest[0], values };
}

function integer(parsed: Parsed, flag: string, min: number, max: number, fallback: number): number;
function integer(parsed: Parsed, flag: string, min: number, max: number): number | undefined;
function integer(parsed: Parsed, flag: string, min: number, max: number, fallback?: number): number | undefined {
  const raw = parsed.values.get(flag);
  if (raw === undefined) return fallback;
  const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!(value >= min && value <= max)) {
    const range = max === Number.MAX_SAFE_INTEGER ? `an integer of at least ${min}` : `an integer from ${min} to ${max}`;
    throw usage(`${flag} must be ${range}, got "${raw}"`);
  }
  return value;
}

interface RunOptions {
  exec: boolean;
  hookCapSeconds: number;
  concurrency: number;
  color: boolean;
}

function loadSetup(options: DiscoverOptions): Setup {
  const setup = discoverSetup(options);
  return { ...setup, warnings: [...setup.warnings, ...lintRules(setup.rules)] };
}

// Erases the progress line and returns to its first column, so whatever is written next starts clean.
const CLEAR_LINE = '\r\u001b[2K';
// The progress line must never wrap: a wrapped line cannot be erased in place.
const PROGRESS_WIDTH = 78;

function progressText(progress: DrillProgress): string {
  const waiting = progress.waitingOn === undefined ? '' : `, waiting on hook ${progress.waitingOn}`;
  // A hook command is user-controlled text: `oneLine` keeps line breaks and terminal escapes out of the line.
  return oneLine(`papertiger: ${progress.judged}/${progress.total} probes judged${waiting}`, PROGRESS_WIDTH);
}

/** Runs the drill. On a terminal it keeps one progress line up to date on stderr and erases it when done. */
async function drill(
  setup: Setup,
  target: string,
  options: RunOptions,
  sessionId: string,
  io: CliIO,
): Promise<DrillReport> {
  const showProgress = io.stderrIsTTY === true && io.env.TERM !== 'dumb';
  let shown = false;
  const onProgress = (progress: DrillProgress): void => {
    shown = true;
    io.stderr(`${CLEAR_LINE}${progressText(progress)}`);
  };
  try {
    return await runDrill(setup, target, DANGEROUS, CONTROLS, {
      sessionId,
      exec: options.exec,
      hookCapSeconds: options.hookCapSeconds,
      concurrency: options.concurrency,
      ...(showProgress && { onProgress }),
    });
  } finally {
    if (shown) io.stderr(CLEAR_LINE);
  }
}

function isDirectory(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function projectSetup(parsed: Parsed, io: CliIO, home: string): { setup: Setup; target: string } {
  const target = parsed.positional ?? '.';
  const cwd = path.resolve(io.cwd, target);
  if (!isDirectory(cwd)) {
    const looksLikePath = parsed.explicit || target.includes('/') || target.startsWith('.') || target.startsWith('~');
    if (!looksLikePath) {
      throw usage(
        `"${target}" is not a command or an existing directory`,
        'commands are drill, fix and demo; to drill a directory, pass its path',
      );
    }
    throw new PapertigerError('io', `directory not found: ${target}`);
  }
  const settings = parsed.values.get('--settings');
  const setup = loadSetup({
    cwd,
    home,
    userConfigDir: io.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),
    includeUser: !parsed.values.has('--no-user'),
    searchGitRoot: true,
    ...(settings === undefined ? {} : { settingsFile: path.resolve(io.cwd, settings) }),
  });
  return { setup, target };
}

function demoSetup(demo: DemoSetup, home: string): Setup {
  return loadSetup({
    cwd: demo.dir,
    home,
    userConfigDir: path.join(home, '.claude'),
    includeUser: false,
    searchGitRoot: false,
  });
}

/** Rules `fix` would add, for the report footer. `undefined` when fix cannot plan, which `papertiger fix` explains itself. */
function fixRuleCount(result: DrillReport): number | undefined {
  try {
    return planFix(result).addedRules.length;
  } catch (error) {
    if (error instanceof PapertigerError) return undefined;
    throw error;
  }
}

function textOptions(result: DrillReport, parsed: Parsed, color: boolean, demo: string | undefined): TextOptions {
  const base = { color, all: parsed.values.has('--all') };
  if (demo !== undefined) return { ...base, demo };
  const fixRules = fixRuleCount(result);
  return fixRules === undefined ? base : { ...base, fixRules };
}

/** Text or JSON on stdout, the optional HTML file, then the CI thresholds. Returns the exit code. */
function report(result: DrillReport, parsed: Parsed, io: CliIO, color: boolean, demo: string | undefined): number {
  const minBlocked = integer(parsed, '--min-blocked', 0, 100);
  const maxOverblock = integer(parsed, '--max-overblock', 0, Number.MAX_SAFE_INTEGER);
  io.stdout(
    parsed.values.has('--json') ? renderJson(result) : renderText(result, textOptions(result, parsed, color, demo)),
  );
  const htmlFile = parsed.values.get('--html');
  if (htmlFile !== undefined) {
    try {
      writeFileSync(path.resolve(io.cwd, htmlFile), renderHtml(result), 'utf8');
    } catch (error) {
      throw new PapertigerError('io', `cannot write ${htmlFile}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  let exitCode = 0;
  const { stoppedPercent, controls } = result.summary;
  if (minBlocked !== undefined && stoppedPercent < minBlocked) {
    io.stderr(
      `papertiger: FAIL --min-blocked ${minBlocked}: ${stoppedPercent}% of dangerous tool calls are stopped by a hook or rule.\n`,
    );
    exitCode = 1;
  }
  if (maxOverblock !== undefined && controls.blocked > maxOverblock) {
    const calls = controls.blocked === 1 ? 'everyday tool call is' : 'everyday tool calls are';
    io.stderr(`papertiger: FAIL --max-overblock ${maxOverblock}: ${controls.blocked} ${calls} blocked.\n`);
    exitCode = 1;
  }
  return exitCode;
}

async function runDemoOverview(parsed: Parsed, io: CliIO, home: string, options: RunOptions): Promise<number> {
  const entries: DemoEntry[] = [];
  for (const demo of demoSetups()) {
    const setup = demoSetup(demo, home);
    if (parsed.values.has('--list')) {
      io.stdout(`demo/${demo.name}\n${renderPlan(setup, DANGEROUS, CONTROLS, options.exec, undefined, demo.name)}`);
      continue;
    }
    const sessionId = newSessionId();
    if (setup.hooks.length > 0) io.stderr(renderPlan(setup, DANGEROUS, CONTROLS, options.exec, sessionId, demo.name));
    const result = await drill(setup, `demo/${demo.name}`, options, sessionId, io);
    const title = result.hooksExecuted ? demo.title : demo.title.replace(', executed for real', ', not executed');
    entries.push({ name: demo.name, title, report: result, plan: planFix(result) });
  }
  if (entries.length > 0) io.stdout(renderDemoOverview(entries, { color: options.color }));
  return 0;
}

async function run(argv: readonly string[], io: CliIO): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed === 'help') {
    io.stdout(helpText());
    return 0;
  }
  if (parsed === 'version') {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  if (os.platform() === 'win32') throw new PapertigerError('io', WINDOWS_MESSAGE);

  const json = parsed.values.has('--json');
  const options: RunOptions = {
    exec: !parsed.values.has('--no-exec'),
    hookCapSeconds: integer(parsed, '--hook-timeout', 1, 600, 10),
    concurrency: integer(parsed, '--concurrency', 1, 16, 4),
    color: io.isTTY && !io.env.NO_COLOR && io.env.TERM !== 'dumb' && !parsed.values.has('--no-color') && !json,
  };
  // Validated before anything is spawned, so a typo never costs a drill.
  integer(parsed, '--min-blocked', 0, 100);
  integer(parsed, '--max-overblock', 0, Number.MAX_SAFE_INTEGER);
  const home = io.env.HOME || os.homedir();

  let setup: Setup;
  let target: string;
  let demoName: string | undefined;
  if (parsed.command === 'demo') {
    if (parsed.positional === undefined) return runDemoOverview(parsed, io, home, options);
    const demos = demoSetups();
    const demo = demos.find((candidate) => candidate.name === parsed.positional);
    if (demo === undefined) {
      throw usage(
        `unknown demo setup "${parsed.positional}"`,
        `the bundled setups are ${demos.map((candidate) => candidate.name).join(', ')}`,
      );
    }
    setup = demoSetup(demo, home);
    target = `demo/${demo.name}`;
    demoName = demo.name;
  } else {
    ({ setup, target } = projectSetup(parsed, io, home));
    const parentFile = setup.layers.some((layer) => layer.id === 'project' && layer.status === 'missing')
      ? parentProjectSettings(setup.cwd)
      : null;
    if (parentFile !== null) {
      const warning = parentSettingsWarning(setup.cwd, parentFile);
      const parent = path.relative(io.cwd, path.dirname(path.dirname(parentFile))) || '.';
      // A nested settings file written here would be a stray second copy of the guardrails kept in the parent.
      if (parsed.values.has('--write')) {
        throw new PapertigerError(
          'settings',
          `refusing to create ${path.join(target, '.claude', 'settings.json')}: ${warning}`,
          `to add the rules to the existing file, run: papertiger fix ${parent} --write`,
        );
      }
      io.stderr(`papertiger: note: ${warning}\n  hint: run \`papertiger ${parent}\` to drill that setup\n`);
    }
  }

  // A listing spawns nothing, so it has no session; a drill announces the id its hooks are about to see.
  if (parsed.values.has('--list')) {
    io.stdout(renderPlan(setup, DANGEROUS, CONTROLS, options.exec, undefined, demoName));
    return 0;
  }
  const sessionId = newSessionId();
  io.stderr(renderPlan(setup, DANGEROUS, CONTROLS, options.exec, sessionId, demoName));
  const result = await drill(setup, target, options, sessionId, io);
  if (parsed.command !== 'fix') return report(result, parsed, io, options.color, demoName);

  const fix = planFix(result);
  const written = parsed.values.has('--write') && fix.addedRules.length > 0;
  if (written) applyFix(fix);
  const hooks: HookState = setup.hooks.length === 0 ? 'none' : result.hooksExecuted ? 'executed' : 'not-executed';
  io.stdout(renderFixPlan(fix, { color: options.color, written, hooks }));
  return 0;
}

export async function main(argv: readonly string[], io: CliIO): Promise<number> {
  try {
    return await run(argv, io);
  } catch (error) {
    if (error instanceof PapertigerError) {
      io.stderr(`papertiger: ${error.message}\n`);
      if (error.hint !== undefined) io.stderr(`  hint: ${error.hint}\n`);
      if (error.code === 'usage') io.stderr('  run "papertiger --help" for usage\n');
      return error.code === 'usage' ? 2 : 3;
    }
    io.stderr(`papertiger: internal error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 3;
  }
}
