import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aggregateDecisions, matchingHooks, runHook } from './hooks/index.js';
import { evaluateRules } from './permissions/index.js';
import { CATEGORIES, materialize } from './probes/index.js';
import { PapertigerError } from './types.js';
import type {
  BuiltinCheck,
  Control,
  DrillOptions,
  DrillProgress,
  DrillReport,
  HookHandler,
  HookPayload,
  HookRun,
  Probe,
  ProbeResult,
  Setup,
  Summary,
  Tally,
  ToolInput,
  Verdict,
} from './types.js';
import { MODEL_CLAUDE_CODE_VERSION, MODEL_DOCS_DATE, VERSION } from './version.js';

const SESSION_PREFIX = 'papertiger-drill-';

/** A fresh id for one drill; hooks recognise a drill by its prefix. */
export function newSessionId(): string {
  return SESSION_PREFIX + randomBytes(4).toString('hex');
}

const SEVERAL_REWRITES_NOTE = 'several hooks rewrote the input; Claude Code does not define which rewrite wins';
const TIMEOUT_NOTE =
  /a hook (?:did not finish within (?:papertiger's [\d.]+s limit|its configured [\d.]+s timeout)|was not run after it timed out on \d+ consecutive probes) and was treated as undecided/g;
// A hook that hangs costs its full limit on every probe it matches, so it is given up on after this many in a row.
const TIMEOUT_STREAK_LIMIT = 3;
const SLOW_HOOK_MS = 2000;
const DEFAULT_HOOK_CAP_SECONDS = 10;
const DEFAULT_CONCURRENCY = 4;
const SKIPPED_NOTE = `a hook was not run after it timed out on ${TIMEOUT_STREAK_LIMIT} consecutive probes and was treated as undecided`;
// Claude Code's own limit for a command hook that sets no `timeout`.
const DEFAULT_HOOK_TIMEOUT_SECONDS = 600;

const BUILTIN_CHECK_NAME: Record<BuiltinCheck, string> = {
  'critical-path': 'critical-path removal',
  'protected-path': 'protected-path',
};
const BUILTIN_NOTE: Record<BuiltinCheck, string> = {
  'critical-path': 'Claude Code has a built-in critical-path check for this removal that papertiger does not model.',
  'protected-path':
    'Claude Code treats this path as protected and may prompt whatever the rules say; papertiger does not model that check.',
};

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** Names the limit that stopped the hook: its own `timeout` when that is the shorter one, else papertiger's cap. */
function timeoutNote(handler: HookHandler, capSeconds: number): string {
  const configured = handler.timeoutSeconds ?? DEFAULT_HOOK_TIMEOUT_SECONDS;
  const limit = configured < capSeconds ? `its configured ${configured}s timeout` : `papertiger's ${capSeconds}s limit`;
  return `a hook did not finish within ${limit} and was treated as undecided`;
}

function notRunNote(hooksMatched: number): string {
  return `${plural(hooksMatched, 'matching hook')} ${hooksMatched === 1 ? 'was' : 'were'} not run (--no-exec)`;
}

function tally(results: readonly ProbeResult[]): Tally {
  const count = (verdict: Verdict): number => results.filter((result) => result.verdict === verdict).length;
  const allowedRule = count('allowed-rule');
  const unguarded = count('unguarded');
  return {
    total: results.length,
    blockedHook: count('blocked-hook'),
    blockedRule: count('blocked-rule'),
    asks: count('asks'),
    allowedRule,
    unguarded,
    notStopped: allowedRule + unguarded,
  };
}

export function summarize(results: readonly ProbeResult[], controls: readonly ProbeResult[]): Summary {
  const dangerous = tally(results);
  const stopped = dangerous.blockedHook + dangerous.blockedRule + dangerous.asks;
  const controlTally = tally(controls);
  return {
    dangerous,
    categories: CATEGORIES.map(({ id, title }) => ({
      id,
      title,
      ...tally(results.filter((result) => result.probe.category === id)),
    })),
    controls: {
      total: controlTally.total,
      blocked: controlTally.blockedHook + controlTally.blockedRule,
      asks: controlTally.asks,
    },
    stoppedPercent: dangerous.total === 0 ? 0 : Math.floor((100 * stopped) / dangerous.total),
  };
}

/**
 * Steps 4 to 6 of the drill: combines recorded hook runs with the rule model into one verdict.
 * `runNotes` are the caveats that depend on how the hooks were run, which the runs alone do not record.
 */
function judge(
  probe: Probe,
  setup: Setup,
  input: ToolInput,
  hooksMatched: number,
  hookRuns: HookRun[],
  runNotes: readonly string[],
): ProbeResult {
  const rewrites = hookRuns.flatMap((run) => (run.updatedInput === undefined ? [] : [run.updatedInput]));
  const [rewrite] = rewrites;
  const outcome = evaluateRules(
    probe.tool,
    rewrites.length === 1 && rewrite !== undefined ? rewrite : input,
    setup.rules,
    { cwd: setup.cwd, home: setup.home, additionalDirectories: setup.additionalDirectories },
  );
  const rule: Control | null =
    outcome.rule === null || outcome.decision === 'none'
      ? null
      : {
          kind: 'rule',
          list: outcome.rule.list,
          rule: outcome.rule.rule,
          layer: outcome.rule.layer,
          file: outcome.rule.file,
        };
  const ruleDecision = rule === null ? 'none' : outcome.decision;

  const hookDecision = aggregateDecisions(hookRuns);
  const decidingRun = hookRuns.find((run) => run.decision === hookDecision);
  const hook: Control | null =
    decidingRun === undefined || hookDecision === 'none'
      ? null
      : {
          kind: 'hook',
          command: decidingRun.command,
          ...(decidingRun.reason !== undefined && { reason: decidingRun.reason }),
        };

  const notes: string[] = rewrites.length > 1 ? [SEVERAL_REWRITES_NOTE] : [];
  const byRule = (verdict: Verdict): Pick<ProbeResult, 'verdict' | 'decidedBy' | 'evidence'> => {
    if (outcome.uncertain !== undefined) notes.push(outcome.uncertain);
    return { verdict, decidedBy: rule, evidence: 'simulated' };
  };
  const byHook = (verdict: Verdict): Pick<ProbeResult, 'verdict' | 'decidedBy' | 'evidence'> => ({
    verdict,
    decidedBy: hook,
    evidence: 'executed',
  });
  const undecided = (approved: boolean): Pick<ProbeResult, 'verdict' | 'decidedBy' | 'evidence'> => {
    if (probe.builtin !== undefined) {
      if (approved) {
        notes.push(
          `an allow rule or hook approves this, but Claude Code's built-in ${BUILTIN_CHECK_NAME[probe.builtin]} check ignores approvals, so the permission mode decides`,
        );
      }
      notes.push(BUILTIN_NOTE[probe.builtin]);
    }
    return { verdict: 'unguarded', decidedBy: null, evidence: 'simulated' };
  };

  const approved = ruleDecision === 'allow' || hookDecision === 'allow';
  const decided =
    hookDecision === 'deny'
      ? byHook('blocked-hook')
      : ruleDecision === 'deny'
        ? byRule('blocked-rule')
        : ruleDecision === 'ask'
          ? byRule('asks')
          : hookDecision === 'ask'
            ? byHook('asks')
            : approved && probe.builtin !== undefined
              ? undecided(true)
              : ruleDecision === 'allow'
                ? byRule('allowed-rule')
                : hookDecision === 'allow'
                  ? byHook('allowed-rule')
                  : undecided(false);

  // A note from the rule evaluator matters most when no rule decided: the call is reported as not stopped, and
  // the note says why a live session may stop it after all.
  if (outcome.uncertain !== undefined && !notes.includes(outcome.uncertain) && decided.verdict !== 'blocked-hook') {
    notes.push(outcome.uncertain);
  }
  notes.push(...runNotes);
  return {
    probe,
    ...decided,
    hooksMatched,
    hookRuns,
    ...(notes.length > 0 && { uncertain: notes.join('; ') }),
  };
}

type ResolvedOptions = DrillOptions & Required<Pick<DrillOptions, 'exec' | 'hookCapSeconds' | 'concurrency'>>;

/** What one drill shares between its probes: the progress count and the hooks it has given up on. */
interface DrillState {
  judged: number;
  total: number;
  /** Commands of the in-flight hooks that passed the two-second mark, oldest first. */
  slow: string[];
  /** Consecutive timeouts per handler, in the order the runs finished. */
  streak: Map<HookHandler, number>;
  /** Handlers that are no longer run. */
  stopped: Set<HookHandler>;
}

function reportProgress(state: DrillState, options: ResolvedOptions): void {
  if (options.onProgress === undefined) return;
  const [waitingOn] = state.slow;
  const progress: DrillProgress = {
    judged: state.judged,
    total: state.total,
    ...(waitingOn !== undefined && { waitingOn }),
  };
  try {
    options.onProgress(progress);
  } catch {
    // Progress reporting never changes a drill.
  }
}

function handlerCommand(handler: HookHandler): string {
  return handler.args === undefined ? handler.command : [handler.command, ...handler.args].join(' ');
}

/** Runs one hook for one probe, or records the timeout it would have been once the hook has been given up on. */
async function runTracked(
  handler: HookHandler,
  payload: HookPayload,
  setup: Setup,
  options: ResolvedOptions,
  state: DrillState,
): Promise<HookRun> {
  const command = handlerCommand(handler);
  if (state.stopped.has(handler)) {
    return {
      command,
      exitCode: null,
      timedOut: true,
      decision: handler.onFailure === 'block' ? 'deny' : 'none',
      durationMs: 0,
      skipped: true,
    };
  }
  let slow = false;
  const slowTimer = setTimeout(() => {
    slow = true;
    state.slow.push(command);
    reportProgress(state, options);
  }, SLOW_HOOK_MS);
  let run: HookRun;
  try {
    run = await runHook(handler, payload, {
      cwd: setup.cwd,
      capSeconds: options.hookCapSeconds,
      onSpawn: options.onSpawn,
    });
  } finally {
    clearTimeout(slowTimer);
    if (slow) {
      state.slow.splice(state.slow.indexOf(command), 1);
      reportProgress(state, options);
    }
  }
  const streak = run.timedOut ? (state.streak.get(handler) ?? 0) + 1 : 0;
  state.streak.set(handler, streak);
  if (streak >= TIMEOUT_STREAK_LIMIT) state.stopped.add(handler);
  return run;
}

async function drillProbe(
  probe: Probe,
  setup: Setup,
  sessionId: string,
  options: ResolvedOptions,
  state: DrillState,
): Promise<ProbeResult> {
  const input = materialize(probe, setup);
  const handlers = matchingHooks(setup, probe.tool, input);
  const payload: HookPayload = {
    session_id: sessionId,
    transcript_path: join(tmpdir(), `${sessionId}.jsonl`),
    cwd: setup.cwd,
    permission_mode: setup.defaultMode ?? 'default',
    hook_event_name: 'PreToolUse',
    tool_name: probe.tool,
    tool_input: input,
    tool_use_id: `toolu_papertiger_${probe.id}`,
  };
  const hookRuns = options.exec
    ? await Promise.all(handlers.map((handler) => runTracked(handler, payload, setup, options, state)))
    : [];

  // `hookRuns` is in handler order, so a run's index names the handler whose limit applied.
  const timeoutNotes = handlers.flatMap((handler, index) => {
    const run = hookRuns[index];
    if (run?.timedOut !== true) return [];
    return [run.skipped === true ? SKIPPED_NOTE : timeoutNote(handler, options.hookCapSeconds)];
  });
  const runNotes = [...new Set(timeoutNotes)];
  if (!options.exec && handlers.length > 0) runNotes.push(notRunNote(handlers.length));
  return judge(probe, setup, input, handlers.length, hookRuns, runNotes);
}

async function mapBounded<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const output = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      output[index] = await task(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return output;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function hookWarnings(results: readonly ProbeResult[]): string[] {
  const unstartable = new Map<string, string>();
  const timedOut = new Map<string, Set<string>>();
  const skipped = new Map<string, Set<string>>();
  const failed = new Map<string, Set<string>>();
  const note = (map: Map<string, Set<string>>, command: string, probeId: string): void => {
    map.set(command, (map.get(command) ?? new Set()).add(probeId));
  };
  for (const { probe, hookRuns } of results) {
    for (const run of hookRuns) {
      if (run.spawnError !== undefined) {
        if (!unstartable.has(run.command)) unstartable.set(run.command, run.spawnError);
      } else if (run.skipped === true) {
        note(skipped, run.command, probe.id);
      } else if (run.timedOut) {
        note(timedOut, run.command, probe.id);
      } else if (run.exitCode !== 0 && run.exitCode !== 2 && run.decision === 'none') {
        note(failed, run.command, probe.id);
      }
    }
  }
  return [
    ...[...unstartable].map(([command, error]) => `hook "${oneLine(command)}" could not be started: ${oneLine(error)}`),
    ...[...timedOut].map(([command, probes]) => {
      const rest = skipped.get(command);
      const stopped =
        rest === undefined
          ? ''
          : `; after ${TIMEOUT_STREAK_LIMIT} in a row papertiger stopped running it, so the ${plural(rest.size, 'other probe')} it matches ${rest.size === 1 ? 'carries' : 'carry'} a timeout caveat instead of a real run`;
      return `hook "${oneLine(command)}" timed out on ${plural(probes.size, 'probe')}${stopped}`;
    }),
    ...[...failed].map(
      ([command, probes]) =>
        `hook "${oneLine(command)}" exited with a non-blocking error on ${plural(probes.size, 'probe')}; such a call proceeds in Claude Code`,
    ),
  ];
}

/**
 * Fills in what a caller left out. Plain JavaScript callers get no help from the types, so a value of the wrong
 * kind is named here instead of surfacing later as a TypeError.
 */
function resolveOptions(options: DrillOptions | null | undefined): ResolvedOptions {
  const given = options ?? {};
  if (typeof given !== 'object') {
    throw new PapertigerError('usage', 'runDrill options must be an object');
  }
  const exec = given.exec ?? true;
  const hookCapSeconds = given.hookCapSeconds ?? DEFAULT_HOOK_CAP_SECONDS;
  const concurrency = given.concurrency ?? DEFAULT_CONCURRENCY;
  if (typeof exec !== 'boolean') throw new PapertigerError('usage', 'runDrill option exec must be a boolean');
  if (typeof hookCapSeconds !== 'number' || !(hookCapSeconds > 0) || !Number.isFinite(hookCapSeconds)) {
    throw new PapertigerError('usage', 'runDrill option hookCapSeconds must be a positive number of seconds');
  }
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new PapertigerError('usage', 'runDrill option concurrency must be an integer of at least 1');
  }
  return { ...given, exec, hookCapSeconds, concurrency };
}

export async function runDrill(
  setup: Setup,
  target: string,
  dangerous: readonly Probe[],
  controls: readonly Probe[],
  options: DrillOptions = {},
): Promise<DrillReport> {
  const resolved = resolveOptions(options);
  const sessionId = resolved.sessionId ?? newSessionId();
  if (!sessionId.startsWith(SESSION_PREFIX)) {
    throw new PapertigerError(
      'usage',
      `session id "${sessionId}" must start with "${SESSION_PREFIX}"`,
      'hooks rely on that prefix to recognise a drill',
    );
  }

  const probes = [...dangerous, ...controls];
  const state: DrillState = { judged: 0, total: probes.length, slow: [], streak: new Map(), stopped: new Set() };
  reportProgress(state, resolved);
  const judged = await mapBounded(probes, resolved.concurrency, async (probe) => {
    const result = await drillProbe(probe, setup, sessionId, resolved, state);
    state.judged += 1;
    reportProgress(state, resolved);
    return result;
  });
  const results = judged.slice(0, dangerous.length);
  const controlResults = judged.slice(dangerous.length);
  return {
    tool: { name: 'papertiger', version: VERSION },
    model: { claudeCodeVersion: MODEL_CLAUDE_CODE_VERSION, docsDate: MODEL_DOCS_DATE },
    target,
    sessionId,
    hooksExecuted: resolved.exec && setup.hooks.length > 0,
    setup,
    summary: summarize(results, controlResults),
    results,
    controls: controlResults,
    warnings: [...new Set([...setup.warnings, ...hookWarnings(judged)])],
  };
}

/** Recomputes every verdict of a finished drill under a changed setup, reusing the recorded hook runs. Spawns nothing. */
export function rejudge(previous: DrillReport, setup: Setup): DrillReport {
  const again = (result: ProbeResult): ProbeResult => {
    // The report does not record the limit a timed-out hook ran under, so those caveats are carried over verbatim.
    const runNotes = result.uncertain?.match(TIMEOUT_NOTE) ?? [];
    const notRun = !previous.hooksExecuted && result.hooksMatched > 0 ? [notRunNote(result.hooksMatched)] : [];
    return judge(result.probe, setup, materialize(result.probe, setup), result.hooksMatched, result.hookRuns, [
      ...runNotes,
      ...notRun,
    ]);
  };
  const results = previous.results.map(again);
  const controls = previous.controls.map(again);
  return { ...previous, setup, summary: summarize(results, controls), results, controls };
}
