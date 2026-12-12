import type { HookDecision, HookHandler, HookPayload, HookRun, HookRunOptions, Setup, ToolInput } from '../types.js';
export interface ParsedHookOutput {
    decision: HookDecision;
    reason?: string;
    updatedInput?: ToolInput;
}
/** Whether a hook group's `matcher` selects a tool name. */
export declare function matcherMatches(matcher: string, toolName: string): boolean;
/** The handlers Claude Code would run for this call: matcher and `if` applied, async handlers excluded. */
export declare function matchingHooks(setup: Setup, toolName: string, toolInput: ToolInput): HookHandler[];
export declare function parseHookOutput(exitCode: number | null, stdout: string, stderr: string, onFailure: 'continue' | 'block'): ParsedHookOutput;
export declare function runHook(handler: HookHandler, payload: HookPayload, options: HookRunOptions): Promise<HookRun>;
/** deny > ask > allow > none. */
export declare function aggregateDecisions(runs: readonly HookRun[]): HookDecision;
