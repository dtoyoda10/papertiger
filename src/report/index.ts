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

export function renderText(report: DrillReport, options: TextOptions): string {
  void report;
  void options;
  throw new Error('not implemented');
}

export function renderJson(report: DrillReport): string {
  void report;
  throw new Error('not implemented');
}

export function renderHtml(report: DrillReport): string {
  void report;
  throw new Error('not implemented');
}

export function renderFixPlan(plan: FixPlan, options: { color: boolean; written: boolean }): string {
  void plan;
  void options;
  throw new Error('not implemented');
}

export function renderDemoOverview(entries: readonly DemoEntry[], options: { color: boolean }): string {
  void entries;
  void options;
  throw new Error('not implemented');
}

/** `--list` and the pre-run notice: the hook command lines a drill would spawn and how many probes each receives. */
export function renderPlan(setup: Setup, dangerous: readonly Probe[], controls: readonly Probe[], exec: boolean): string {
  void setup;
  void dangerous;
  void controls;
  void exec;
  throw new Error('not implemented');
}
