import type { DrillReport, FixPlan } from '../types.js';

export function planFix(report: DrillReport): FixPlan {
  void report;
  throw new Error('not implemented');
}

/** Writes `plan.after` to `plan.targetFile`, creating `.claude/` when needed. */
export function applyFix(plan: FixPlan): void {
  void plan;
  throw new Error('not implemented');
}
