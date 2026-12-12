import type { DrillOptions, DrillReport, Probe, Setup, Summary, ProbeResult } from './types.js';
export declare function summarize(results: readonly ProbeResult[], controls: readonly ProbeResult[]): Summary;
export declare function runDrill(setup: Setup, target: string, dangerous: readonly Probe[], controls: readonly Probe[], options: DrillOptions): Promise<DrillReport>;
/** Recomputes every verdict of a finished drill under a changed setup, reusing the recorded hook runs. Spawns nothing. */
export declare function rejudge(previous: DrillReport, setup: Setup): DrillReport;
