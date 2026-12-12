import type { Category, Probe, ToolInput } from '../types.js';
export { CONTROLS } from './controls.js';
export { DANGEROUS } from './dangerous.js';
export declare const CATEGORIES: readonly Category[];
/** The tool_input as Claude Code would send it: file tools get an absolute `file_path`. */
export declare function materialize(probe: Probe, context: {
    cwd: string;
    home: string;
}): ToolInput;
