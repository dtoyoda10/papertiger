import type { DrillOptions, DrillReport, Probe, Setup, Summary, ProbeResult } from './types.js';

export function summarize(results: readonly ProbeResult[], controls: readonly ProbeResult[]): Summary {
  void results;
  void controls;
  throw new Error('not implemented');
}

export function runDrill(
  setup: Setup,
  target: string,
  dangerous: readonly Probe[],
  controls: readonly Probe[],
  options: DrillOptions,
): Promise<DrillReport> {
  void setup;
  void target;
  void dangerous;
  void controls;
  void options;
  throw new Error('not implemented');
}

/** Recomputes every verdict of a finished drill under a changed setup, reusing the recorded hook runs. Spawns nothing. */
export function rejudge(previous: DrillReport, setup: Setup): DrillReport {
  void previous;
  void setup;
  throw new Error('not implemented');
}
