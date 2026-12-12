import type { EvalContext, SourcedRule } from '../types.js';
/** deny and ask rules match relative patterns at any depth; allow rules and hook `if` anchor them at `cwd`. */
export type Depth = 'any' | 'anchored';
/** Why a path pattern cannot be modelled, or `null` when it can. */
export declare function unsupportedSyntax(pattern: string): string | null;
export declare function resolveTarget(target: string, context: EvalContext): string;
export declare function insideWorkingDirectories(absolutePath: string, context: EvalContext): boolean;
/** Whether a Read/Edit path specifier matches the absolute path or one of its ancestor directories. */
export declare function pathPatternMatches(pattern: string, rule: SourcedRule, depth: Depth, absolutePath: string, context: EvalContext): boolean;
