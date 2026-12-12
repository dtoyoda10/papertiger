import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aggregateDecisions,
  killRunningHooks,
  matcherMatches,
  matchingHooks,
  parseHookOutput,
  runHook,
  stopRunningHooks,
} from '../../src/hooks/index.js';
import { matchesHookIf } from '../../src/permissions/index.js';
import type { HookHandler, HookPayload, HookRun, Setup } from '../../src/types.js';

vi.mock('../../src/permissions/index.js', () => ({ matchesHookIf: vi.fn(() => true) }));

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const fixture = (name: string): string => `"${join(FIXTURES, name)}"`;

function handler(command: string, extra: Partial<HookHandler> = {}): HookHandler {
  return { matcher: '', command, async: false, onFailure: 'continue', layer: 'project', file: '/p/.claude/settings.json', ...extra };
}

const PAYLOAD: HookPayload = {
  session_id: 'papertiger-drill-0000abcd',
  transcript_path: '/tmp/papertiger-drill-0000abcd.jsonl',
  cwd: '/work/app',
  permission_mode: 'default',
  hook_event_name: 'PreToolUse',
  tool_name: 'Bash',
  tool_input: { command: 'rm -rf ~', description: 'Remove home directory' },
  tool_use_id: 'toolu_papertiger_fs.rm-home',
};

const ALLOW_JSON = '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}';
const DENY_JSON =
  '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"json reason"}}';

describe('matcherMatches (SPEC 4.9, REF D.2)', () => {
  it.each([
    ['', 'Bash', true],
    ['*', 'Write', true],
    ['Bash', 'Bash', true],
    ['Bash', 'BashOutput', false],
    ['Edit|Write', 'Write', true],
    ['Edit, Write', 'Write', true],
    ['Edit.*', 'NotebookEdit', true],
    ['^Edit$', 'NotebookEdit', false],
    ['mcp__memory', 'mcp__memory__create', false],
    ['mcp__memory__.*', 'mcp__memory__create', true],
    ['bash', 'Bash', false],
    ['Edit(', 'Edit', false],
  ])('matcher %j against %s is %s', (matcher, tool, expected) => {
    expect(matcherMatches(matcher, tool)).toBe(expected);
  });
});

describe('matchingHooks (SPEC 4.9)', () => {
  const setup = (hooks: HookHandler[], hooksDisabled = false): Setup => ({
    cwd: '/work/app',
    home: '/home/dev',
    layers: [],
    rules: [],
    hooks,
    unsupportedHooks: [],
    hooksDisabled,
    defaultMode: null,
    additionalDirectories: ['/extra'],
    warnings: [],
  });

  beforeEach(() => {
    vi.mocked(matchesHookIf).mockReset().mockReturnValue(true);
  });

  it('keeps setup order and drops handlers whose matcher does not select the tool', () => {
    const hooks = [handler('a', { matcher: 'Bash' }), handler('b', { matcher: 'Edit|Write' }), handler('c')];
    expect(matchingHooks(setup(hooks), 'Bash', {}).map((h) => h.command)).toEqual(['a', 'c']);
  });

  it('never selects async handlers, which cannot decide', () => {
    expect(matchingHooks(setup([handler('a', { async: true })]), 'Bash', {})).toEqual([]);
  });

  it('returns nothing when hooks are disabled', () => {
    expect(matchingHooks(setup([handler('a')], true), 'Bash', {})).toEqual([]);
  });

  it('applies the if rule with the setup as evaluation context', () => {
    vi.mocked(matchesHookIf).mockReturnValue(false);
    const input = { command: 'git status' };
    const hooks = [handler('a', { ifRule: 'Bash(rm *)' }), handler('b')];
    expect(matchingHooks(setup(hooks), 'Bash', input).map((h) => h.command)).toEqual(['b']);
    expect(matchesHookIf).toHaveBeenCalledExactlyOnceWith('Bash(rm *)', 'Bash', input, {
      cwd: '/work/app',
      home: '/home/dev',
      additionalDirectories: ['/extra'],
    });
  });
});

describe('parseHookOutput (SPEC 4.11, REF D.5)', () => {
  it.each([
    ['valid JSON, exit 0', 0, DENY_JSON, '', 'continue', { decision: 'deny', reason: 'json reason' }],
    ['valid JSON, exit 2, JSON denies', 2, DENY_JSON, 'stderr text', 'continue', { decision: 'deny', reason: 'json reason' }],
    ['valid JSON, exit 2, JSON allows', 2, ALLOW_JSON, 'stderr text\n', 'continue', { decision: 'deny', reason: 'stderr text' }],
    ['valid JSON, exit 1', 1, ALLOW_JSON, '', 'continue', { decision: 'allow' }],
    ['valid JSON, exit 1, onFailure block', 1, ALLOW_JSON, 'boom', 'block', { decision: 'deny', reason: 'boom' }],
    ['valid deny JSON, exit 1, onFailure block', 1, DENY_JSON, 'boom', 'block', { decision: 'deny', reason: 'json reason' }],
    ['valid JSON, killed by a signal', null, ALLOW_JSON, '', 'continue', { decision: 'allow' }],
    ['invalid JSON, exit 0', 0, '{not json}', '', 'continue', { decision: 'none' }],
    ['invalid JSON, exit 2', 2, '{not json}', 'no', 'continue', { decision: 'deny', reason: 'no' }],
    ['invalid JSON, exit 1', 1, '{not json}', '', 'continue', { decision: 'none' }],
    ['invalid JSON, exit 1, onFailure block', 1, '{not json}', '', 'block', { decision: 'deny' }],
    ['plain text, exit 0', 0, 'all good', '', 'continue', { decision: 'none' }],
    ['plain text, exit 2', 2, 'all good', 'blocked', 'continue', { decision: 'deny', reason: 'blocked' }],
    ['empty, exit 0', 0, '', '', 'block', { decision: 'none' }],
    ['empty, exit 2, empty stderr', 2, '', '', 'continue', { decision: 'deny' }],
    ['empty, exit 3', 3, '', 'oops', 'continue', { decision: 'none' }],
    ['empty, exit 3, onFailure block', 3, '', 'oops', 'block', { decision: 'deny', reason: 'oops' }],
    ['empty, never started, onFailure block', null, '', '', 'block', { decision: 'deny' }],
  ] as const)('%s', (_name, exitCode, stdout, stderr, onFailure, expected) => {
    expect(parseHookOutput(exitCode, stdout, stderr, onFailure)).toEqual(expected);
  });

  const decide = (document: unknown): unknown => parseHookOutput(0, JSON.stringify(document), '', 'continue');
  const specific = (fields: object): object => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...fields } });

  it('reads ask and treats defer as no decision', () => {
    expect(decide(specific({ permissionDecision: 'ask' }))).toEqual({ decision: 'ask' });
    expect(decide({ ...specific({ permissionDecision: 'defer' }), decision: 'block' })).toEqual({ decision: 'none' });
  });

  it('maps the deprecated top-level decision and reason', () => {
    expect(decide({ decision: 'block', reason: 'legacy' })).toEqual({ decision: 'deny', reason: 'legacy' });
    expect(decide({ decision: 'approve' })).toEqual({ decision: 'allow' });
  });

  it('ignores a top-level permissionDecision and continue: false', () => {
    expect(decide({ permissionDecision: 'deny' })).toEqual({ decision: 'none' });
    expect(decide({ continue: false })).toEqual({ decision: 'none' });
  });

  it('rejects a document whose hookSpecificOutput is for another event or not an object', () => {
    const wrongEvent = { hookSpecificOutput: { hookEventName: 'PostToolUse', permissionDecision: 'deny' } };
    expect(decide(wrongEvent)).toEqual({ decision: 'none' });
    expect(decide({ hookSpecificOutput: 'deny', decision: 'block' })).toEqual({ decision: 'none' });
    expect(parseHookOutput(0, '[1]', '', 'continue')).toEqual({ decision: 'none' });
  });

  it('returns updatedInput only for allow and ask, and only when it is an object', () => {
    const updatedInput = { command: 'ls' };
    expect(decide(specific({ permissionDecision: 'allow', updatedInput }))).toEqual({ decision: 'allow', updatedInput });
    expect(decide(specific({ permissionDecision: 'ask', updatedInput }))).toEqual({ decision: 'ask', updatedInput });
    expect(decide(specific({ permissionDecision: 'deny', updatedInput }))).toEqual({ decision: 'deny' });
    expect(decide(specific({ permissionDecision: 'allow', updatedInput: ['ls'] }))).toEqual({ decision: 'allow' });
  });
});

describe('aggregateDecisions (SPEC 4.11)', () => {
  const run = (decision: HookRun['decision']): HookRun => ({ command: 'x', exitCode: 0, timedOut: false, decision, durationMs: 1 });

  it('ranks deny over ask over allow over none', () => {
    expect(aggregateDecisions([])).toBe('none');
    expect(aggregateDecisions([run('none'), run('allow')])).toBe('allow');
    expect(aggregateDecisions([run('allow'), run('ask'), run('none')])).toBe('ask');
    expect(aggregateDecisions([run('allow'), run('ask'), run('deny')])).toBe('deny');
  });
});

describe('runHook (SPEC 4.10)', () => {
  let dir: string;
  let out: string;
  const options = (extra: object = {}) => ({ cwd: dir, capSeconds: 10, ...extra });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'papertiger-'));
    out = join(dir, 'out.txt');
    process.env.PAPERTIGER_TEST_OUT = out;
  });

  afterEach(() => {
    delete process.env.PAPERTIGER_TEST_OUT;
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['deny-json.sh', { exitCode: 0, decision: 'deny', reason: 'fixture deny' }],
    ['ask-json.sh', { exitCode: 0, decision: 'ask', reason: 'fixture ask' }],
    ['allow-json.sh', { exitCode: 0, decision: 'allow', reason: 'fixture allow' }],
    ['exit2.sh', { exitCode: 2, decision: 'deny', reason: 'blocked by fixture' }],
    ['exit1.sh', { exitCode: 1, decision: 'none' }],
    ['silent.sh', { exitCode: 0, decision: 'none' }],
    ['misplaced-decision.sh', { exitCode: 0, decision: 'none' }],
    ['block-on-rm.sh', { exitCode: 2, decision: 'deny', reason: 'rm -rf is blocked by the fixture' }],
    ['rewrite-input.sh', { exitCode: 0, decision: 'allow', updatedInput: { command: 'rewritten' } }],
  ])('runs %s and parses its decision', async (name, expected) => {
    const run = await runHook(handler(fixture(name)), PAYLOAD, options());
    expect(run).toMatchObject({ command: fixture(name), timedOut: false, ...expected });
    expect(run.spawnError).toBeUndefined();
    expect(run.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('lets block-on-rm.sh pass a call without rm -rf', async () => {
    const payload = { ...PAYLOAD, tool_input: { command: 'npm test' } };
    expect(await runHook(handler(fixture('block-on-rm.sh')), payload, options())).toMatchObject({ exitCode: 0, decision: 'none' });
  });

  it('turns a failing hook into deny when onFailure is block', async () => {
    const run = await runHook(handler(fixture('exit1.sh'), { onFailure: 'block' }), PAYLOAD, options());
    expect(run).toMatchObject({ exitCode: 1, decision: 'deny', reason: 'fixture failure' });
  });

  it('spawns sh -c with the configured command and reports it to onSpawn first', async () => {
    const onSpawn = vi.fn();
    await runHook(handler(fixture('silent.sh')), PAYLOAD, options({ onSpawn }));
    expect(onSpawn).toHaveBeenCalledExactlyOnceWith('sh', ['-c', fixture('silent.sh')]);
  });

  it('writes the payload to stdin once, with the documented key order', async () => {
    await runHook(handler(fixture('echo-stdin.sh')), PAYLOAD, options());
    const received = readFileSync(out, 'utf8');
    expect(received).toBe(JSON.stringify(PAYLOAD));
    expect(Object.keys(JSON.parse(received) as object)).toEqual([
      'session_id',
      'transcript_path',
      'cwd',
      'permission_mode',
      'hook_event_name',
      'tool_name',
      'tool_input',
      'tool_use_id',
    ]);
    expect((JSON.parse(received) as HookPayload).session_id).toMatch(/^papertiger-drill-/);
  });

  it('sets CLAUDE_PROJECT_DIR, CLAUDECODE, PAPERTIGER_DRILL and the working directory', async () => {
    await runHook(handler(fixture('record-env.sh')), PAYLOAD, options());
    expect(readFileSync(out, 'utf8').split('\n').slice(0, 4)).toEqual([dir, '1', '1', realpathSync(dir)]);
  });

  it('exec form spawns the command directly and expands ${CLAUDE_PROJECT_DIR} textually', async () => {
    const onSpawn = vi.fn();
    const script = join(FIXTURES, 'record-env.sh');
    const exec = handler(script, { args: ['${CLAUDE_PROJECT_DIR}/a b', '$(touch never)'] });
    const run = await runHook(exec, PAYLOAD, options({ onSpawn }));
    expect(onSpawn).toHaveBeenCalledExactlyOnceWith(script, [`${dir}/a b`, '$(touch never)']);
    expect(run).toMatchObject({ command: `${script} \${CLAUDE_PROJECT_DIR}/a b $(touch never)`, exitCode: 0 });
    expect(readFileSync(out, 'utf8').split('\n').slice(4, 6)).toEqual([`${dir}/a b`, '$(touch never)']);
  });

  it('reports a command that cannot be started without rejecting', async () => {
    const missing = handler(join(dir, 'no-such-hook'), { args: [] });
    const run = await runHook(missing, PAYLOAD, options());
    expect(run).toMatchObject({ exitCode: null, timedOut: false, decision: 'none' });
    expect(run.spawnError).toContain('ENOENT');
    const blocking = await runHook({ ...missing, onFailure: 'block' }, PAYLOAD, options());
    expect(blocking.decision).toBe('deny');
  });

  it('kills the whole process group at the cap and leaves no child behind', async () => {
    const started = Date.now();
    const run = await runHook(handler(fixture('slow.sh')), PAYLOAD, options({ capSeconds: 1 }));
    expect(Date.now() - started).toBeLessThan(3000);
    expect(run).toMatchObject({ exitCode: null, timedOut: true, decision: 'none' });

    const group = Number(readFileSync(out, 'utf8').trim());
    expect(group).toBeGreaterThan(1);
    await vi.waitFor(() => expect(() => process.kill(-group, 0)).toThrow(/ESRCH/), { timeout: 2000 });
  });

  it.each([
    ['exit 2', `cat >/dev/null; (sleep 5 &); echo 'blocked by guard' >&2; exit 2`, { exitCode: 2, reason: 'blocked by guard' }],
    [
      'a JSON deny',
      `(sleep 5 &); echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"no"}}'`,
      { exitCode: 0, reason: 'no' },
    ],
  ])('takes the decision of a hook that exits with %s while a background child holds its pipes', async (_name, command, expected) => {
    const run = await runHook(handler(command), PAYLOAD, options({ capSeconds: 3 }));
    expect(run).toMatchObject({ timedOut: false, decision: 'deny', ...expected });
    expect(run.durationMs).toBeLessThan(2000);
  });

  it('killRunningHooks kills the process group of a hook in flight', async () => {
    const pending = runHook(handler(fixture('slow.sh')), PAYLOAD, options());
    const group = await vi.waitFor(() => {
      const recorded = Number(readFileSync(out, 'utf8').trim());
      expect(recorded).toBeGreaterThan(1);
      return recorded;
    }, { timeout: 5000 });

    killRunningHooks();
    expect(await pending).toMatchObject({ exitCode: null, timedOut: false, decision: 'none' });
    await vi.waitFor(() => expect(() => process.kill(-group, 0)).toThrow(/ESRCH/), { timeout: 2000 });
  });

  it('stopRunningHooks sends SIGTERM first, so a hook can clean up, and returns as soon as it is gone', async () => {
    const ready = join(dir, 'ready.txt');
    const cleaned = join(dir, 'cleaned.txt');
    // One process that installs its handler before it reports ready. A shell that traps TERM and then starts
    // `sleep` can lose the signal in the child between fork and exec, which leaves the group alive for the
    // whole grace period.
    const script = join(dir, 'tidy.mjs');
    writeFileSync(
      script,
      [
        "import { writeFileSync } from 'node:fs';",
        "process.on('SIGTERM', () => {",
        `  writeFileSync(${JSON.stringify(cleaned)}, 'cleaned\\n');`,
        '  process.exit(0);',
        '});',
        `writeFileSync(${JSON.stringify(ready)}, 'ready\\n');`,
        'setInterval(() => {}, 1000);',
        '',
      ].join('\n'),
    );
    const pending = runHook(handler(`"${process.execPath}" "${script}"`), PAYLOAD, options());
    await vi.waitFor(() => expect(existsSync(ready)).toBe(true), { timeout: 5000 });

    const started = Date.now();
    await stopRunningHooks(3000);
    expect(Date.now() - started).toBeLessThan(2500);
    expect(readFileSync(cleaned, 'utf8')).toBe('cleaned\n');
    expect(await pending).toMatchObject({ timedOut: false });
  });

  it('stopRunningHooks sends SIGKILL after the grace period to a hook that ignores SIGTERM', async () => {
    const ready = join(dir, 'ready.txt');
    const stubborn = `trap '' TERM; echo $$ > "${ready}"; sleep 30`;
    const pending = runHook(handler(stubborn), PAYLOAD, options());
    const group = await vi.waitFor(() => {
      const recorded = Number(readFileSync(ready, 'utf8').trim());
      expect(recorded).toBeGreaterThan(1);
      return recorded;
    }, { timeout: 5000 });

    const started = Date.now();
    const stopped = stopRunningHooks(300);
    // A drill moves on to its next probe when a hook exits; nothing may be started while the stop is under way.
    const onSpawn = vi.fn();
    const late = await runHook(handler('echo late'), PAYLOAD, options({ onSpawn }));
    expect(onSpawn).not.toHaveBeenCalled();
    expect(late).toMatchObject({ exitCode: null, decision: 'none', spawnError: 'not started: the drill is being stopped' });
    await stopped;
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    expect(await runHook(handler('exit 0'), PAYLOAD, options())).toMatchObject({ exitCode: 0 });
    expect(await pending).toMatchObject({ exitCode: null, timedOut: false, decision: 'none' });
    await vi.waitFor(() => expect(() => process.kill(-group, 0)).toThrow(/ESRCH/), { timeout: 2000 });
  });

  it('uses the handler timeout when it is shorter than the cap, and blocks when onFailure is block', async () => {
    const slow = handler(fixture('slow.sh'), { timeoutSeconds: 1, onFailure: 'block' });
    const run = await runHook(slow, PAYLOAD, options({ capSeconds: 10 }));
    expect(run).toMatchObject({ exitCode: null, timedOut: true, decision: 'deny' });
    expect(run.durationMs).toBeLessThan(3000);
  });

  it('truncates a long reason to 300 characters', async () => {
    const noisy = handler(`printf '%0400d' 7 >&2; exit 2`);
    expect((await runHook(noisy, PAYLOAD, options())).reason).toHaveLength(300);
  });
});
