import type { Subcommand } from './split.js';
/** A trailing `:*` is the legacy spelling of ` *`; a colon anywhere else is literal. */
export declare function normalizePattern(pattern: string): string;
/**
 * `*` stands for any run of characters, newlines included; every other character is literal. Only the last
 * `*` is ever retried, so the cost is bounded by pattern length times text length whatever the rule says.
 */
export declare function wildcardMatches(pattern: string, text: string): boolean;
export declare function matchesBashPattern(pattern: string, candidate: string): boolean;
/**
 * The subcommand text with leading env assignments and process wrappers removed. For `allow`, `null` when an
 * assignment other than the documented safe ones leads the command: no allow rule may then match it.
 */
export declare function stripLeading(text: string, kind: 'deny' | 'allow'): string | null;
/** deny and ask: the rule matches the raw text or the text with every assignment and wrapper stripped. */
export declare function denyPatternMatches(pattern: string, subcommand: Subcommand): boolean;
/** allow: the rule must match the stripped text, and must not be one of the shapes allow rules cannot approve. */
export declare function allowPatternMatches(pattern: string, subcommand: Subcommand): boolean;
/** Commands Claude Code runs without a prompt; they only ever help the rest of a compound get approved. */
export declare function isAutoApprovedReadOnly(subcommand: Subcommand): boolean;
/** Whether a pattern names more than the command itself, such as `git push *` rather than `git *`. */
export declare function patternHasArguments(pattern: string): boolean;
