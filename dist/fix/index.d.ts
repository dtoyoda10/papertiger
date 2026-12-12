import type { DrillReport, FixPlan } from '../types.js';
export declare function planFix(report: DrillReport): FixPlan;
/** Writes `plan.after` to `plan.targetFile` atomically, creating `.claude/` when needed. */
export declare function applyFix(plan: FixPlan): void;
