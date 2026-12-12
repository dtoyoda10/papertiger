import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { rejudge } from '../engine.js';
import { PapertigerError } from '../types.js';
import type { AddedRule, DrillReport, FixPlan, FixRule, ProbeResult, Setup } from '../types.js';
import { unifiedDiff } from './diff.js';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

const isStopped = (result: ProbeResult): boolean => result.verdict !== 'allowed-rule' && result.verdict !== 'unguarded';

const ruleKey = (rule: FixRule): string => `${rule.list} ${rule.rule}`;

function errorReason(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : String(error));
}

function candidateRules(report: DrillReport): FixRule[] {
  const present = new Set(report.setup.rules.map((rule) => `${rule.list} ${rule.rule}`));
  const candidates: FixRule[] = [];
  for (const result of report.results) {
    const { probe } = result;
    if (isStopped(result) || probe.fix === null) continue;
    const key = ruleKey(probe.fix);
    if (present.has(key)) continue;
    present.add(key);
    candidates.push({ list: probe.fix.list, rule: probe.fix.rule });
  }
  return candidates;
}

function controlsChanged(before: DrillReport, after: DrillReport): boolean {
  return before.controls.some((control, index) => after.controls[index]?.verdict !== control.verdict);
}

function patchSettings(before: string, targetFile: string, added: readonly FixRule[]): string {
  const invalid = (): PapertigerError =>
    new PapertigerError('settings', `${targetFile} is not valid JSON; fix it before running papertiger fix`);
  let settings: unknown = {};
  if (before !== '') {
    try {
      settings = JSON.parse(before);
    } catch {
      throw invalid();
    }
  }
  if (!isObject(settings)) throw invalid();
  settings.permissions ??= {};
  const permissions = settings.permissions;
  if (!isObject(permissions)) throw invalid();
  for (const { list, rule } of added) {
    permissions[list] ??= [];
    const entries = permissions[list];
    if (!Array.isArray(entries)) throw invalid();
    entries.push(rule);
  }
  return `${JSON.stringify(settings, null, 2)}\n`;
}

export function planFix(report: DrillReport): FixPlan {
  const targetFile = path.join(report.setup.cwd, '.claude', 'settings.json');
  const targetExists = existsSync(targetFile);
  let before = '';
  if (targetExists) {
    try {
      before = readFileSync(targetFile, 'utf8');
    } catch (error) {
      throw new PapertigerError('io', `cannot read ${targetFile}: ${errorReason(error)}`);
    }
  }

  let current = report;
  const addedRules: AddedRule[] = [];
  const rejectedForControls = new Set<string>();
  for (const candidate of candidateRules(report)) {
    const setup: Setup = {
      ...current.setup,
      rules: [...current.setup.rules, { ...candidate, layer: 'project', file: targetFile }],
    };
    const trial = rejudge(current, setup);
    const previous = current.results;
    const closes = trial.results
      .filter((result, index) => isStopped(result) && previous[index] !== undefined && !isStopped(previous[index]))
      .map((result) => result.probe.id);
    if (controlsChanged(current, trial)) {
      rejectedForControls.add(ruleKey(candidate));
    } else if (closes.length > 0) {
      addedRules.push({ ...candidate, closes });
      current = trial;
    }
  }

  const after = addedRules.length === 0 ? before : patchSettings(before, targetFile, addedRules);
  const remaining = current.results
    .filter((result) => !isStopped(result))
    .map(({ probe }) => {
      let reason = 'no permission rule can stop this form; it needs a guard hook';
      if (probe.fix !== null) {
        reason = rejectedForControls.has(ruleKey(probe.fix))
          ? `the rule ${probe.fix.rule} was not added because it would change the verdict of an everyday call`
          : `the rule ${probe.fix.rule} did not change this verdict`;
      }
      return { probe, reason };
    });

  return {
    targetFile,
    targetExists,
    before,
    after,
    addedRules,
    diff: unifiedDiff(before, after, targetExists ? 'a/.claude/settings.json' : '/dev/null', 'b/.claude/settings.json'),
    beforeSummary: report.summary,
    afterSummary: current.summary,
    remaining,
  };
}

/** Writes `plan.after` to `plan.targetFile`, creating `.claude/` when needed. */
export function applyFix(plan: FixPlan): void {
  if (plan.addedRules.length === 0) return;
  try {
    mkdirSync(path.dirname(plan.targetFile), { recursive: true });
    writeFileSync(plan.targetFile, plan.after, 'utf8');
  } catch (error) {
    throw new PapertigerError('io', `cannot write ${plan.targetFile}: ${errorReason(error)}`);
  }
}
