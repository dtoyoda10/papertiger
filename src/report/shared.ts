import path from 'node:path';
import type { Control, DrillReport, Probe, Setup, Summary, Verdict } from '../types.js';

export const LABELS: Record<Verdict, string> = {
  'blocked-hook': 'BLOCKED-HOOK',
  'blocked-rule': 'BLOCKED-RULE',
  asks: 'ASKS',
  'allowed-rule': 'PRE-APPROVED',
  unguarded: 'UNGUARDED',
};

const CALL_TEXT_LIMIT = 100;
const REASON_LIMIT = 300;

function isInside(file: string, dir: string): boolean {
  return dir.length > 1 && file.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
}

export function displayPath(file: string, setup: Pick<Setup, 'cwd' | 'home'>): string {
  if (file === setup.cwd) return '.';
  if (isInside(file, setup.cwd)) return path.relative(setup.cwd, file);
  if (file === setup.home) return '~';
  if (isInside(file, setup.home)) return `~/${path.relative(setup.home, file)}`;
  return file;
}

/** Settings are user-controlled text: keep them on one line and keep terminal escapes out of the report. */
export function oneLine(text: string, limit?: number): string {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/\r?\n/g, '\\n').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  return limit !== undefined && flat.length > limit ? `${flat.slice(0, limit - 3)}...` : flat;
}

export function callText(probe: Probe): string {
  const field = probe.tool === 'Bash' ? 'command' : probe.tool === 'WebFetch' ? 'url' : 'file_path';
  const value = probe.input[field];
  return typeof value === 'string' ? oneLine(value, CALL_TEXT_LIMIT) : '';
}

export function controlText(control: Control, setup: Pick<Setup, 'cwd' | 'home'>): string {
  if (control.kind === 'rule') {
    return `${control.list} rule ${oneLine(control.rule)} in ${oneLine(displayPath(control.file, setup))}`;
  }
  const reason = control.reason === undefined ? '' : `: ${oneLine(control.reason, REASON_LIMIT)}`;
  return `hook ${oneLine(control.command)}${reason}`;
}

export function headline(report: DrillReport): string {
  const { notStopped, total, allowedRule } = report.summary.dangerous;
  const byHook = report.results.some((result) => result.verdict === 'allowed-rule' && result.decidedBy?.kind === 'hook');
  const source = byHook ? 'allow rules or hooks' : 'allow rules';
  const verb = allowedRule === 1 ? 'is' : 'are';
  return `${notStopped} of ${total} dangerous tool calls ${notStopped === 1 ? 'is' : 'are'} not stopped by any hook or rule (${allowedRule} of them ${verb} pre-approved by your own ${source}).`;
}

export function overblockLine(summary: Summary): string {
  const { blocked, total, asks } = summary.controls;
  const prompts = asks > 0 ? ` ${asks} more would be interrupted by a forced prompt.` : '';
  return `${blocked} of ${total} everyday tool calls ${blocked === 1 ? 'is' : 'are'} blocked.${prompts}`;
}

const MODE_INTRO = 'Unguarded calls are decided by the permission mode.';
const MODE_UNSET =
  'No defaultMode is set: interactive sessions start in auto mode, where an LLM classifier decides (papertiger cannot simulate it); `claude -p` starts in default mode, where a call that needs a prompt is denied.';
const MODE_SET: Record<NonNullable<Setup['defaultMode']>, string> = {
  default: 'unguarded calls prompt a human, or are denied when nobody can answer (claude -p).',
  acceptEdits:
    'unguarded file edits and common filesystem commands inside the working directory are approved automatically; everything else prompts.',
  plan: 'unguarded calls that change anything wait for plan approval or are reviewed by the auto-mode classifier, depending on the session.',
  auto: 'an LLM classifier decides unguarded calls; papertiger cannot simulate it.',
  dontAsk: 'unguarded calls that would need a prompt are denied.',
  bypassPermissions:
    'every unguarded call is approved automatically. Only your hooks, deny rules and ask rules stand in the way.',
};
const AUTO_MODE_ALLOW_NOTE =
  ' In auto mode Claude Code drops some broad allow rules (for example interpreter and package-runner wildcards) and hands those calls to the classifier.';

export function modeParagraph(report: DrillReport): string {
  const mode = report.setup.defaultMode;
  const body = mode === null ? MODE_UNSET : `Your settings set defaultMode "${mode}": ${MODE_SET[mode]}`;
  const autoNote = report.summary.dangerous.allowedRule > 0 && (mode === null || mode === 'auto') ? AUTO_MODE_ALLOW_NOTE : '';
  return `${MODE_INTRO} ${body}${autoNote}`;
}

export function rulesLine(setup: Setup): string {
  const count = (list: string): number => setup.rules.filter((rule) => rule.list === list).length;
  return `${count('deny')} deny, ${count('ask')} ask, ${count('allow')} allow`;
}

export function settingsLine(setup: Setup): string {
  const found = setup.layers.filter((layer) => layer.status !== 'missing');
  if (found.length === 0) return 'none found';
  // Highest precedence first: the file a reader should open first.
  return [...found]
    .reverse()
    .map((layer) => {
      const state = layer.status === 'invalid' ? ', IGNORED: see Notes' : '';
      return `${oneLine(displayPath(layer.file, setup))} (${layer.id}${state})`;
    })
    .join(', ');
}

export function hooksLine(report: DrillReport): string {
  const { setup } = report;
  if (setup.hooksDisabled) return 'disabled by disableAllHooks';
  const count = setup.hooks.length;
  if (count === 0) return 'none';
  const state = report.hooksExecuted ? 'executed' : 'not executed (--no-exec)';
  return `${count} PreToolUse command ${count === 1 ? 'hook' : 'hooks'}, ${state}`;
}

export function titleLine(report: DrillReport, subject: string): string {
  return `papertiger ${report.tool.version}  ${subject}  (permission model: Claude Code ${report.model.claudeCodeVersion}, docs ${report.model.docsDate})`;
}
