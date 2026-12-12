import type { EvalContext, RuleOutcome, SourcedRule, ToolInput } from '../types.js';
import { splitCommand, type Redirect, type SplitResult, type Subcommand } from './split.js';
export { splitCommand };
export type { Redirect, SplitResult, Subcommand };
export declare function evaluateRules(toolName: string, toolInput: ToolInput, rules: readonly SourcedRule[], context: EvalContext): RuleOutcome;
/** Whether a hook handler's `if` rule selects this call. */
export declare function matchesHookIf(ifRule: string, toolName: string, toolInput: ToolInput, context: EvalContext): boolean;
/** Warnings for rules that are malformed or documented never to match. */
export declare function lintRules(rules: readonly SourcedRule[]): string[];
