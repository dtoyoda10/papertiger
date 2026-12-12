import type { EvalContext, RuleOutcome, SourcedRule, ToolInput } from '../types.js';

export interface Redirect {
  op: '>' | '>>' | '<';
  target: string;
}

export interface Subcommand {
  /** Source text of the subcommand, trimmed, redirections included. */
  text: string;
  /** Words after quote removal; no expansion is performed. */
  argv: string[];
  redirects: Redirect[];
}

export interface SplitResult {
  /** `false` when the command cannot be split with confidence; `subcommands` is then empty. */
  parseable: boolean;
  subcommands: Subcommand[];
}

export function splitCommand(command: string): SplitResult {
  void command;
  throw new Error('not implemented');
}

export function evaluateRules(
  toolName: string,
  toolInput: ToolInput,
  rules: readonly SourcedRule[],
  context: EvalContext,
): RuleOutcome {
  void toolName;
  void toolInput;
  void rules;
  void context;
  throw new Error('not implemented');
}

/** Whether a hook handler's `if` rule selects this call. */
export function matchesHookIf(ifRule: string, toolName: string, toolInput: ToolInput, context: EvalContext): boolean {
  void ifRule;
  void toolName;
  void toolInput;
  void context;
  throw new Error('not implemented');
}

/** Warnings for rules that are malformed or documented never to match. */
export function lintRules(rules: readonly SourcedRule[]): string[] {
  void rules;
  throw new Error('not implemented');
}
