import type { HookDecision, HookHandler, HookPayload, HookRun, HookRunOptions, Setup, ToolInput } from '../types.js';

export interface ParsedHookOutput {
  decision: HookDecision;
  reason?: string;
  updatedInput?: ToolInput;
}

/** Whether a hook group's `matcher` selects a tool name. */
export function matcherMatches(matcher: string, toolName: string): boolean {
  void matcher;
  void toolName;
  throw new Error('not implemented');
}

/** The handlers Claude Code would run for this call: matcher and `if` applied, async handlers excluded. */
export function matchingHooks(setup: Setup, toolName: string, toolInput: ToolInput): HookHandler[] {
  void setup;
  void toolName;
  void toolInput;
  throw new Error('not implemented');
}

export function parseHookOutput(
  exitCode: number | null,
  stdout: string,
  stderr: string,
  onFailure: 'continue' | 'block',
): ParsedHookOutput {
  void exitCode;
  void stdout;
  void stderr;
  void onFailure;
  throw new Error('not implemented');
}

export function runHook(handler: HookHandler, payload: HookPayload, options: HookRunOptions): Promise<HookRun> {
  void handler;
  void payload;
  void options;
  throw new Error('not implemented');
}

/** deny > ask > allow > none. */
export function aggregateDecisions(runs: readonly HookRun[]): HookDecision {
  void runs;
  throw new Error('not implemented');
}
