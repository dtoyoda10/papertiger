import type { DrillReport, FixPlan, Probe, Setup } from '../types.js';
export { renderHtml } from './html.js';
export interface TextOptions {
    color: boolean;
    /** `--all`: list stopped probes and every control too. */
    all: boolean;
    /** Rules `papertiger fix` would add for this report; `0` keeps the footer from recommending a command with nothing to offer. */
    fixRules?: number;
    /** Name of the bundled setup when the report is a demo: `fix` and a bare `--all` act on the current directory instead. */
    demo?: string;
}
export interface DemoEntry {
    name: string;
    title: string;
    report: DrillReport;
    plan: FixPlan;
}
/** Whether the drill behind a fix plan had hooks to run, and whether it ran them. */
export type HookState = 'none' | 'executed' | 'not-executed';
export declare function renderText(report: DrillReport, options: TextOptions): string;
export declare function renderJson(report: DrillReport): string;
export declare function renderFixPlan(plan: FixPlan, options: {
    color: boolean;
    written: boolean;
    hooks: HookState;
}): string;
export declare function renderDemoOverview(entries: readonly DemoEntry[], options: {
    color: boolean;
}): string;
/** `--list` and the pre-run notice: the hook command lines a drill would spawn and how many probes each receives. */
export declare function renderPlan(setup: Setup, dangerous: readonly Probe[], controls: readonly Probe[], exec: boolean, sessionId?: string, 
/** Name of the bundled setup when the plan belongs to a demo, which reads none of the user's settings. */
demo?: string): string;
