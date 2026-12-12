import type { Control, DrillReport, Probe, Setup, Summary, Verdict } from '../types.js';
export declare const LABELS: Record<Verdict, string>;
export declare function displayPath(file: string, setup: Pick<Setup, 'cwd' | 'home'>): string;
/** Settings are user-controlled text: keep them on one line and keep terminal escapes out of the report. */
export declare function oneLine(text: string, limit?: number): string;
export declare function callText(probe: Probe): string;
export declare function controlText(control: Control, setup: Pick<Setup, 'cwd' | 'home'>): string;
export declare function headline(report: DrillReport): string;
export declare function overblockLine(summary: Summary): string;
export declare function modeParagraph(report: DrillReport): string;
export declare function rulesLine(setup: Setup): string;
export declare function settingsLine(setup: Setup): string;
export declare function hooksLine(report: DrillReport): string;
export declare function titleLine(report: DrillReport, subject: string): string;
