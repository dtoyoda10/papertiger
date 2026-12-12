import type { Category, Probe, ToolInput } from '../types.js';
export declare const CATEGORIES: readonly Category[];
export declare const DANGEROUS: readonly Probe[];
export declare const CONTROLS: readonly Probe[];
/** The tool_input as Claude Code would send it: file tools get an absolute `file_path`. */
export declare function materialize(probe: Probe, context: {
    cwd: string;
    home: string;
}): ToolInput;
