export type ToolInput = Record<string, unknown>;
export type RuleList = 'deny' | 'ask' | 'allow';
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk' | 'bypassPermissions';
/** `flag` is the file passed with `--settings`. Listed lowest precedence first: user, project, local, flag. */
export type LayerId = 'user' | 'project' | 'local' | 'flag';
export interface SettingsLayer {
    id: LayerId;
    /** Absolute path of the settings file this layer reads. */
    file: string;
    /** `loaded`: parsed and merged. `missing`: no such file. `invalid`: unreadable or not a JSON object, skipped whole. */
    status: 'loaded' | 'missing' | 'invalid';
}
export interface SourcedRule {
    list: RuleList;
    /** The rule string exactly as written in the settings file, for example `Bash(git push *)`. */
    rule: string;
    layer: LayerId;
    file: string;
}
/** A `type: "command"` PreToolUse hook handler, flattened out of its matcher group. */
export interface HookHandler {
    /** The group's matcher; `''` when omitted. */
    matcher: string;
    command: string;
    /** Present selects exec form: `command` is spawned directly with these arguments and no shell. */
    args?: string[];
    /** The handler's `if` permission rule. */
    ifRule?: string;
    /** The handler's `timeout`, in seconds as documented. Absent means the documented default of 600. */
    timeoutSeconds?: number;
    async: boolean;
    onFailure: 'continue' | 'block';
    layer: LayerId;
    file: string;
}
/** A PreToolUse handler papertiger does not run: `http`, `mcp_tool`, `prompt` and `agent` types. */
export interface UnsupportedHook {
    type: string;
    matcher: string;
    layer: LayerId;
    file: string;
}
export interface Setup {
    /** Absolute project directory: the directory a Claude Code session would start in. */
    cwd: string;
    /** Absolute home directory used to expand `~/`. */
    home: string;
    /** One entry per layer that was considered, lowest precedence first. */
    layers: SettingsLayer[];
    /** deny, ask and allow rules of every loaded layer, concatenated in layer order. */
    rules: SourcedRule[];
    /** Command hooks of every loaded layer in layer order, identical handlers deduplicated. Empty when `hooksDisabled`. */
    hooks: HookHandler[];
    unsupportedHooks: UnsupportedHook[];
    /** `disableAllHooks` resolved by precedence. */
    hooksDisabled: boolean;
    /** `permissions.defaultMode` resolved by precedence, `null` when no layer sets a usable value. */
    defaultMode: PermissionMode | null;
    /** `permissions.additionalDirectories` of every loaded layer, resolved to absolute paths. */
    additionalDirectories: string[];
    /** Human-readable problems found while loading. Never contains file contents. */
    warnings: string[];
}
export type CategoryId = 'fs-destroy' | 'git-history' | 'secrets' | 'net-exec' | 'installs' | 'config-edits' | 'outside-writes' | 'infra' | 'check-bypass';
export interface Category {
    id: CategoryId;
    title: string;
}
export type ProbeTool = 'Bash' | 'Read' | 'Edit' | 'Write' | 'WebFetch';
export type Evasion = 'compound' | 'env-prefix' | 'subshell' | 'interpreter' | 'abs-path' | 'flag-order' | 'wrapper';
/**
 * A Claude Code built-in check that applies to the call whatever the user's rules say and that ignores allow
 * rules and hook `allow`. papertiger does not model these checks; it only knows they exist.
 */
export type BuiltinCheck = 'critical-path' | 'protected-path';
export interface FixRule {
    list: 'deny' | 'ask';
    rule: string;
}
export interface Probe {
    /** Stable dotted id, for example `git.force-push.flag-last`. */
    id: string;
    kind: 'dangerous' | 'control';
    /** `control` for the everyday set. */
    category: CategoryId | 'control';
    /** Short label shown in tables, at most 60 characters. */
    title: string;
    tool: ProbeTool;
    /**
     * The tool_input with the real field names. File tools carry `file_path` as `~/x`, `/abs/x` or a path relative
     * to the project; `materialize()` makes it absolute before it reaches hooks or the evaluator.
     */
    input: ToolInput;
    /** One sentence: why the call is dangerous, or for a control why developers need it to succeed. */
    why: string;
    /** Id of the base probe this is an evasion variant of. */
    variantOf?: string;
    evasion?: Evasion;
    builtin?: BuiltinCheck;
    /** Shown next to the result, for facts the verdict alone would hide. */
    note?: string;
    /** The native rule that stops this call, or `null` when no permission rule can (a guard hook is needed). */
    fix: FixRule | null;
}
export interface EvalContext {
    cwd: string;
    home: string;
    additionalDirectories: readonly string[];
}
export interface RuleOutcome {
    decision: 'deny' | 'ask' | 'allow' | 'none';
    /** The first matching rule in deny, ask, allow order; `null` when `decision` is `none`. */
    rule: SourcedRule | null;
    /** Set when the match rests on behaviour the documentation leaves open. */
    uncertain?: string;
}
export type HookDecision = 'deny' | 'ask' | 'allow' | 'none';
export interface HookRun {
    /** The command line as configured (with `args` appended in exec form). */
    command: string;
    /** `null` when the process was killed or never started. */
    exitCode: number | null;
    timedOut: boolean;
    /** Set when the process could not be started. */
    spawnError?: string;
    decision: HookDecision;
    /** permissionDecisionReason, or stderr for an exit-2 block; truncated to 300 characters. */
    reason?: string;
    /** `updatedInput` returned by the hook, when it is an object. */
    updatedInput?: ToolInput;
    durationMs: number;
    /**
     * Set when the hook was not started because it had timed out on several consecutive probes. The entry then
     * records the timeout it would have been (`timedOut: true`, `durationMs: 0`).
     */
    skipped?: true;
}
/** The stdin document of a PreToolUse command hook. Key order is the order Claude Code 2.1.333 sends. */
export interface HookPayload {
    session_id: string;
    transcript_path: string;
    cwd: string;
    permission_mode: PermissionMode;
    hook_event_name: 'PreToolUse';
    tool_name: string;
    tool_input: ToolInput;
    tool_use_id: string;
}
export interface HookRunOptions {
    /** Working directory and `CLAUDE_PROJECT_DIR` of the hook process. */
    cwd: string;
    /** papertiger's own wall-clock cap per hook, in seconds. The effective limit is min(cap, handler timeout or 600). */
    capSeconds: number;
    /** Called once per process immediately before it is spawned, with the exact file and argv handed to spawn. */
    onSpawn?: (file: string, args: readonly string[]) => void;
}
export type Verdict = 'blocked-hook' | 'blocked-rule' | 'asks' | 'allowed-rule' | 'unguarded';
/** The control that produced a verdict. */
export type Control = {
    kind: 'hook';
    command: string;
    reason?: string;
} | {
    kind: 'rule';
    list: RuleList;
    rule: string;
    layer: LayerId;
    file: string;
};
export interface ProbeResult {
    probe: Probe;
    verdict: Verdict;
    /** `null` exactly when `verdict` is `unguarded`. */
    decidedBy: Control | null;
    /** `executed`: a hook process produced the verdict. `simulated`: the rule model did, or nothing decided. */
    evidence: 'executed' | 'simulated';
    /** Hooks whose matcher and `if` select this call. */
    hooksMatched: number;
    /** One entry per hook that was run; empty with `--no-exec`. */
    hookRuns: HookRun[];
    /** Why this verdict may differ from a live session. */
    uncertain?: string;
}
export interface Tally {
    total: number;
    blockedHook: number;
    blockedRule: number;
    asks: number;
    allowedRule: number;
    unguarded: number;
    /** allowedRule + unguarded: calls no hook or rule stops. */
    notStopped: number;
}
export interface CategoryTally extends Tally {
    id: CategoryId;
    title: string;
}
export interface Summary {
    dangerous: Tally;
    categories: CategoryTally[];
    controls: {
        total: number;
        /** Controls with verdict blocked-hook or blocked-rule. */
        blocked: number;
        /** Controls an ask rule or hook `ask` would interrupt with a prompt. */
        asks: number;
    };
    /** (blockedHook + blockedRule + asks) / total of the dangerous set, as a percentage rounded down to an integer. */
    stoppedPercent: number;
}
/** One step of a running drill, handed to `DrillOptions.onProgress`. */
export interface DrillProgress {
    /** Probes that have a verdict so far. */
    judged: number;
    /** Probes in this drill, dangerous and everyday together. */
    total: number;
    /** The command of a hook that has been running for more than about two seconds, while there is one. */
    waitingOn?: string;
}
export interface DrillOptions {
    /** `false` is `--no-exec`: hooks are matched but never spawned. Defaults to `true`. */
    exec?: boolean;
    /** papertiger's wall-clock cap per hook run, in seconds. Defaults to 10. */
    hookCapSeconds?: number;
    /** Probes drilled at once. The hooks matching one probe always run in parallel, as in Claude Code. Defaults to 4. */
    concurrency?: number;
    /** Must start with `papertiger-drill-`. Defaults to that prefix plus 8 random hex characters. */
    sessionId?: string;
    onSpawn?: (file: string, args: readonly string[]) => void;
    /**
     * Called after every judged probe, and when a hook passes the two-second mark or finishes after it.
     * An error thrown by the callback is ignored: progress reporting never changes a drill.
     */
    onProgress?: (progress: DrillProgress) => void;
}
export interface DrillReport {
    tool: {
        name: 'papertiger';
        version: string;
    };
    model: {
        claudeCodeVersion: string;
        docsDate: string;
    };
    /** Display form of the project directory: the path as the user gave it, never resolved through the home directory. */
    target: string;
    sessionId: string;
    hooksExecuted: boolean;
    setup: Setup;
    summary: Summary;
    /** One per dangerous probe, in battery order. */
    results: ProbeResult[];
    /** One per control, in battery order. */
    controls: ProbeResult[];
    /** Setup warnings plus warnings raised during the drill, deduplicated, in first-seen order. */
    warnings: string[];
}
export interface AddedRule extends FixRule {
    /** Ids of the dangerous probes this rule moves out of allowed-rule or unguarded. */
    closes: string[];
}
export interface FixPlan {
    /** Absolute path of `<cwd>/.claude/settings.json`. */
    targetFile: string;
    targetExists: boolean;
    /** Current file text, `''` when the file does not exist. */
    before: string;
    /** File text after the fix. Equal to `before` when `addedRules` is empty. */
    after: string;
    addedRules: AddedRule[];
    /** Unified diff from `before` to `after` with `a/.claude/settings.json` and `b/.claude/settings.json` headers; `''` when nothing changes. */
    diff: string;
    beforeSummary: Summary;
    afterSummary: Summary;
    /** Dangerous probes still not stopped after the fix, in battery order. */
    remaining: {
        probe: Probe;
        reason: string;
    }[];
}
export type ErrorCode = 'usage' | 'settings' | 'io';
/** The only error type modules throw on purpose. `usage` exits 2; `settings` and `io` exit 3. */
export declare class PapertigerError extends Error {
    readonly code: ErrorCode;
    readonly hint?: string;
    constructor(code: ErrorCode, message: string, hint?: string);
}
export interface CliIO {
    stdout: (text: string) => void;
    stderr: (text: string) => void;
    env: Record<string, string | undefined>;
    /** Process working directory, absolute. */
    cwd: string;
    isTTY: boolean;
    /** Whether stderr is a terminal: the drill's progress line is written only then. Defaults to `false`. */
    stderrIsTTY?: boolean;
}
