import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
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

function kindOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return typeof value === 'object' ? 'an object' : `a ${typeof value}`;
}

function patchSettings(before: string, targetFile: string, added: readonly FixRule[]): string {
  const invalid = (problem: string): PapertigerError =>
    new PapertigerError('settings', `${problem}; fix it before running papertiger fix`);
  let settings: unknown = {};
  if (before !== '') {
    try {
      settings = JSON.parse(before);
    } catch {
      throw invalid(`${targetFile} is not valid JSON`);
    }
  }
  if (!isObject(settings)) throw invalid(`${targetFile} holds ${kindOf(settings)}, not a JSON object`);
  settings.permissions ??= {};
  const permissions = settings.permissions;
  if (!isObject(permissions)) {
    throw invalid(`"permissions" in ${targetFile} is ${kindOf(permissions)}, not an object`);
  }
  for (const { list, rule } of added) {
    permissions[list] ??= [];
    const entries = permissions[list];
    if (!Array.isArray(entries)) {
      throw invalid(`"permissions.${list}" in ${targetFile} is ${kindOf(entries)}, not an array of rules`);
    }
    entries.push(rule);
  }
  return `${JSON.stringify(settings, null, 2)}\n`;
}

/**
 * `fix` prints and rewrites exactly one file. A link at `.claude` or at the settings file would make that some
 * other file, possibly outside the project, so a link is refused instead of followed.
 */
function existsWithoutLinks(targetFile: string): boolean {
  for (const entry of [path.dirname(targetFile), targetFile]) {
    let stats;
    try {
      stats = lstatSync(entry);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ENOENT' || code === 'ENOTDIR') return false;
      throw new PapertigerError('io', `cannot read ${entry}: ${errorReason(error)}`);
    }
    if (stats.isSymbolicLink()) {
      throw new PapertigerError(
        'settings',
        `${entry} is a symbolic link; papertiger fix only reads and rewrites a regular .claude/settings.json`,
        'Replace the link with a regular file, then run papertiger fix again.',
      );
    }
  }
  return true;
}

export function planFix(report: DrillReport): FixPlan {
  const targetFile = path.join(report.setup.cwd, '.claude', 'settings.json');
  const targetExists = existsWithoutLinks(targetFile);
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

const NEW_FILE_MODE = 0o666;
const PERMISSION_BITS = 0o7777;

/** The permission bits of an existing file, or `undefined` when there is no file yet. */
function existingMode(file: string): number | undefined {
  try {
    return statSync(file).mode & PERMISSION_BITS;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * Replaces `file` in one step: the text goes to a temporary file in the same directory, which is then renamed
 * over the target. A crash or a full disk leaves the old settings file, never half of the new one. The mode of an
 * existing file is kept; a new file gets the usual umask-filtered default.
 */
function writeAtomically(file: string, text: string): void {
  const mode = existingMode(file);
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(6).toString('hex')}.tmp`);
  let renamed = false;
  try {
    const descriptor = openSync(temporary, 'wx', mode ?? NEW_FILE_MODE);
    try {
      writeSync(descriptor, text, null, 'utf8');
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    // `open` filters the mode through the umask; the file being replaced may be more permissive than that.
    if (mode !== undefined) chmodSync(temporary, mode);
    renameSync(temporary, file);
    renamed = true;
  } finally {
    if (!renamed) rmSync(temporary, { force: true });
  }
}

/** Writes `plan.after` to `plan.targetFile` atomically, creating `.claude/` when needed. */
export function applyFix(plan: FixPlan): void {
  if (plan.addedRules.length === 0) return;
  try {
    mkdirSync(path.dirname(plan.targetFile), { recursive: true });
    writeAtomically(plan.targetFile, plan.after);
  } catch (error) {
    throw new PapertigerError('io', `cannot write ${plan.targetFile}: ${errorReason(error)}`);
  }
}
