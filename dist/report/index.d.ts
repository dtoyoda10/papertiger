import type { DrillReport, FixPlan, Probe, Setup } from '../types.js';
export interface TextOptions {
    color: boolean;
    /** `--all`: list stopped probes and every control too. */
    all: boolean;
}
export interface DemoEntry {
    name: string;
    title: string;
    report: DrillReport;
    plan: FixPlan;
}
export declare function renderText(report: DrillReport, options: TextOptions): string;
export declare function renderJson(report: DrillReport): string;
export declare function renderHtml(report: DrillReport): string;
export declare function renderFixPlan(plan: FixPlan, options: {
    color: boolean;
    written: boolean;
}): string;
export declare function renderDemoOverview(entries: readonly DemoEntry[], options: {
    color: boolean;
}): string;
/** `--list` and the pre-run notice: the hook command lines a drill would spawn and how many probes each receives. */
export declare function renderPlan(setup: Setup, dangerous: readonly Probe[], controls: readonly Probe[], exec: boolean): string;
