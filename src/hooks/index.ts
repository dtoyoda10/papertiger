import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';
import { matchesHookIf } from '../permissions/index.js';
import type { HookDecision, HookHandler, HookPayload, HookRun, HookRunOptions, Setup, ToolInput } from '../types.js';

export interface ParsedHookOutput {
  decision: HookDecision;
  reason?: string;
  updatedInput?: ToolInput;
}

const PLAIN_MATCHER = /^[A-Za-z0-9_\- ,|]+$/;
const OUTPUT_CAP_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_SECONDS = 600;
const KILL_GRACE_MS = 500;
// How long an interrupted drill gives its hooks to clean up after SIGTERM before it sends SIGKILL.
const INTERRUPT_GRACE_MS = 400;
const INTERRUPT_POLL_MS = 20;
// How long output is still read after the hook process exits while something it started keeps the pipes open.
const EXIT_DRAIN_MS = 200;
const REASON_MAX_CHARS = 300;
const DECISION_RANK: readonly HookDecision[] = ['deny', 'ask', 'allow'];

/** Process groups of the hooks in flight. Each hook leads its own group, so the group id is the child's pid. */
const runningGroups = new Set<number>();

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // The process group has already exited.
  }
}

/**
 * Kills the process group of every hook still in flight, at once and without a grace period. Hooks run in their
 * own sessions, so a terminal interrupt never reaches them: the process that owns the drill must stop them before
 * it exits. `stopRunningHooks` is the gentler form for an interrupt; this one is for an exit that cannot wait.
 */
export function killRunningHooks(): void {
  for (const pid of runningGroups) signalGroup(pid, 'SIGKILL');
  runningGroups.clear();
}

/** `true` while `stopRunningHooks` is waiting for hooks to exit: no hook is started in that time. */
let stopping = false;
const STOPPING_ERROR = 'not started: the drill is being stopped';

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    // EPERM means a process is there but is not ours to signal; anything else means the group is gone.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Stops every hook still in flight the way an interrupt should: SIGTERM to each process group, so a hook can
 * release what it holds, and SIGKILL only to the groups still alive after `graceMs`. Resolves as soon as every
 * group is gone. The process that owns the drill awaits this before it exits on a signal.
 */
export function stopRunningHooks(graceMs: number = INTERRUPT_GRACE_MS): Promise<void> {
  // A hook that exits on SIGTERM lets its drill move on to the next probe; that probe must not start a new hook
  // that nothing would be left to stop.
  stopping = true;
  const groups = [...runningGroups];
  for (const pid of groups) signalGroup(pid, 'SIGTERM');
  return new Promise((resolve) => {
    const deadline = Date.now() + graceMs;
    const check = (): void => {
      const alive = groups.filter(groupAlive);
      if (alive.length > 0 && Date.now() < deadline) {
        setTimeout(check, INTERRUPT_POLL_MS);
        return;
      }
      for (const pid of alive) signalGroup(pid, 'SIGKILL');
      for (const pid of groups) runningGroups.delete(pid);
      stopping = false;
      resolve();
    };
    check();
  });
}

/** Whether a hook group's `matcher` selects a tool name. */
export function matcherMatches(matcher: string, toolName: string): boolean {
  if (matcher === '' || matcher === '*') return true;
  if (PLAIN_MATCHER.test(matcher)) {
    return matcher.split(/[|,]/).some((name) => name.trim() === toolName);
  }
  try {
    return new RegExp(matcher).test(toolName);
  } catch {
    return false;
  }
}

/** The handlers Claude Code would run for this call: matcher and `if` applied, async handlers excluded. */
export function matchingHooks(setup: Setup, toolName: string, toolInput: ToolInput): HookHandler[] {
  if (setup.hooksDisabled) return [];
  const context = { cwd: setup.cwd, home: setup.home, additionalDirectories: setup.additionalDirectories };
  return setup.hooks.filter(
    (handler) =>
      !handler.async &&
      matcherMatches(handler.matcher, toolName) &&
      (handler.ifRule === undefined || matchesHookIf(handler.ifRule, toolName, toolInput, context)),
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decisionFromFields(permissionDecision: unknown, legacyDecision: unknown): HookDecision {
  if (permissionDecision === 'deny' || permissionDecision === 'ask' || permissionDecision === 'allow') {
    return permissionDecision;
  }
  if (permissionDecision === 'defer') return 'none';
  if (legacyDecision === 'block') return 'deny';
  if (legacyDecision === 'approve') return 'allow';
  return 'none';
}

/** The decision carried by a hook's JSON stdout, or `null` when stdout is not a valid PreToolUse JSON document. */
function readJsonOutput(stdout: string): ParsedHookOutput | null {
  const text = stdout.trim();
  if (!text.startsWith('{') || !text.endsWith('}')) return null;
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(document)) return null;
  const specific = document.hookSpecificOutput;
  if (specific !== undefined && !(isPlainObject(specific) && specific.hookEventName === 'PreToolUse')) return null;
  const fields = isPlainObject(specific) ? specific : {};

  const parsed: ParsedHookOutput = { decision: decisionFromFields(fields.permissionDecision, document.decision) };
  const reason = fields.permissionDecisionReason ?? document.reason;
  if (typeof reason === 'string') parsed.reason = reason;
  if ((parsed.decision === 'allow' || parsed.decision === 'ask') && isPlainObject(fields.updatedInput)) {
    parsed.updatedInput = fields.updatedInput;
  }
  return parsed;
}

function denyWith(reason: string): ParsedHookOutput {
  const text = reason.trim();
  return text === '' ? { decision: 'deny' } : { decision: 'deny', reason: text };
}

export function parseHookOutput(
  exitCode: number | null,
  stdout: string,
  stderr: string,
  onFailure: 'continue' | 'block',
): ParsedHookOutput {
  const json = readJsonOutput(stdout);
  if (exitCode === 2) {
    return denyWith(json?.decision === 'deny' && json.reason !== undefined ? json.reason : stderr);
  }
  const parsed = json ?? { decision: 'none' };
  if (exitCode !== 0 && parsed.decision !== 'deny' && onFailure === 'block') return denyWith(stderr);
  return parsed;
}

function capture(stream: Readable): () => string {
  const chunks: Buffer[] = [];
  let size = 0;
  stream.on('data', (chunk: Buffer) => {
    const room = OUTPUT_CAP_BYTES - size;
    if (room <= 0) return;
    const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
    chunks.push(kept);
    size += kept.length;
  });
  stream.on('error', () => undefined);
  return () => Buffer.concat(chunks).toString('utf8');
}

export function runHook(handler: HookHandler, payload: HookPayload, options: HookRunOptions): Promise<HookRun> {
  const expand = (text: string): string => text.replaceAll('${CLAUDE_PROJECT_DIR}', options.cwd);
  const file = handler.args === undefined ? 'sh' : expand(handler.command);
  const args = handler.args === undefined ? ['-c', handler.command] : handler.args.map(expand);
  const command = handler.args === undefined ? handler.command : [handler.command, ...handler.args].join(' ');
  const limitMs = Math.min(options.capSeconds, handler.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000;
  const startedAt = Date.now();

  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let groupId: number | undefined;
    const timers: { limit?: NodeJS.Timeout; kill?: NodeJS.Timeout; drain?: NodeJS.Timeout } = {};

    const finish = (exitCode: number | null, parsed: ParsedHookOutput, spawnError?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timers.limit);
      clearTimeout(timers.kill);
      clearTimeout(timers.drain);
      if (groupId !== undefined) runningGroups.delete(groupId);
      resolve({
        command,
        exitCode,
        timedOut,
        ...(spawnError !== undefined && { spawnError }),
        decision: parsed.decision,
        ...(parsed.reason !== undefined && { reason: parsed.reason.slice(0, REASON_MAX_CHARS) }),
        ...(parsed.updatedInput !== undefined && { updatedInput: parsed.updatedInput }),
        durationMs: Date.now() - startedAt,
      });
    };
    const failToStart = (error: unknown): void => {
      const message = error instanceof Error ? error.message : String(error);
      finish(null, parseHookOutput(null, '', '', handler.onFailure), message);
    };

    if (stopping) {
      failToStart(new Error(STOPPING_ERROR));
      return;
    }
    let child;
    try {
      options.onSpawn?.(file, args);
      child = spawn(file, args, {
        cwd: options.cwd,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, CLAUDE_PROJECT_DIR: options.cwd, CLAUDECODE: '1', PAPERTIGER_DRILL: '1' },
      });
    } catch (error) {
      failToStart(error);
      return;
    }

    const { pid, stdin } = child;
    if (pid !== undefined) {
      groupId = pid;
      runningGroups.add(pid);
    }
    const stdout = capture(child.stdout);
    const stderr = capture(child.stderr);
    const killGroup = (signal: NodeJS.Signals): void => {
      if (pid !== undefined) signalGroup(pid, signal);
    };
    const finishTimedOut = (): void => {
      killGroup('SIGKILL');
      finish(null, { decision: handler.onFailure === 'block' ? 'deny' : 'none' });
    };
    const finishExited = (code: number | null): void => {
      finish(code, parseHookOutput(code, stdout(), stderr(), handler.onFailure));
    };

    child.on('error', failToStart);
    // The decision is the hook process's own exit code and output. `close` waits for every holder of the pipes, so
    // a hook that left a notifier or logger in the background would otherwise look like one that never finished.
    child.on('exit', (code) => {
      if (timedOut) return;
      clearTimeout(timers.limit);
      timers.drain = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finishExited(code);
      }, EXIT_DRAIN_MS);
    });
    child.on('close', (code) => {
      if (timedOut) finishTimedOut();
      else finishExited(code);
    });

    // A hook that never reads stdin closes the pipe early; that is not a failure.
    stdin.on('error', () => undefined);
    stdin.end(JSON.stringify(payload));

    timers.limit = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      timers.kill = setTimeout(() => {
        // A descendant that left the process group can hold the pipes open, so `close` may never come.
        child.stdout.destroy();
        child.stderr.destroy();
        finishTimedOut();
      }, KILL_GRACE_MS);
    }, limitMs);
  });
}

/** deny > ask > allow > none. */
export function aggregateDecisions(runs: readonly HookRun[]): HookDecision {
  return DECISION_RANK.find((decision) => runs.some((run) => run.decision === decision)) ?? 'none';
}
