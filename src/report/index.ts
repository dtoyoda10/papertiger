import { CATEGORIES } from '../probes/index.js';
import type { DrillReport, FixPlan, HookHandler, Probe, ProbeResult, Setup, Summary, Tally, Verdict } from '../types.js';
import {
  LABELS,
  callText,
  controlText,
  displayPath,
  headline,
  hooksLine,
  modeParagraph,
  oneLine,
  overblockLine,
  rulesLine,
  settingsLine,
  titleLine,
} from './shared.js';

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

function nextSteps(notStopped: number, options: TextOptions): string {
  if (notStopped === 0) return 'Model limits: MODEL.md';
  if (options.demo !== undefined) {
    return `Next: \`papertiger demo ${options.demo} --all\` lists every probe. Copy this setup into a directory to try \`papertiger fix\`. Model limits: MODEL.md`;
  }
  if (options.fixRules === 0) {
    return `Next: \`papertiger fix\` has no rule left to add; it lists the ${notStopped} still not stopped and what can stop them. \`papertiger --all\` lists every probe. Model limits: MODEL.md`;
  }
  return 'Next: `papertiger fix` shows native rules for the gaps. `papertiger --all` lists every probe. Model limits: MODEL.md';
}

export interface DemoEntry {
  name: string;
  title: string;
  report: DrillReport;
  plan: FixPlan;
}

const BOLD = '\u001b[1m';
const RED = '\u001b[31m';
const GREEN = '\u001b[32m';
const YELLOW = '\u001b[33m';
const RESET = '\u001b[0m';

const LABEL_COLOR: Record<Verdict, string> = {
  'blocked-hook': GREEN,
  'blocked-rule': GREEN,
  asks: YELLOW,
  'allowed-rule': RED + BOLD,
  unguarded: RED,
};

/** Whether the drill behind a fix plan had hooks to run, and whether it ran them. */
export type HookState = 'none' | 'executed' | 'not-executed';

const HOOK_ADVICE: Record<HookState, string> = {
  none: 'For the Bash calls among these, install an established guard hook such as cc-safety-net or destructive_command_guard, then rerun papertiger.',
  executed:
    "Your hooks ran and did not stop these. Check the hook's stricter modes, or report the gap to its author.",
  'not-executed': 'Your hooks were not run (--no-exec) and may stop some of these; rerun without --no-exec to find out.',
};

function hookAdvice(plan: FixPlan, hooks: HookState): string[] {
  const unseen = plan.remaining.filter(({ probe }) => probe.tool !== 'Bash').map(({ probe }) => probe.id);
  if (unseen.length === 0) return [HOOK_ADVICE[hooks]];
  const subject = unseen.length === 1 ? `${unseen[0]} is not a Bash call` : `${unseen.join(', ')} are not Bash calls`;
  return [
    HOOK_ADVICE[hooks],
    `${subject}, so a Bash guard hook never sees ${unseen.length === 1 ? 'it' : 'them'}; a deny rule for your own hosts and paths, such as WebFetch(domain:<host>), is the control there.`,
  ];
}

function paint(text: string, code: string, color: boolean): string {
  return color ? `${code}${text}${RESET}` : text;
}

function isNotStopped(result: ProbeResult): boolean {
  return result.verdict === 'allowed-rule' || result.verdict === 'unguarded';
}

function isBlocked(result: ProbeResult): boolean {
  return result.verdict === 'blocked-hook' || result.verdict === 'blocked-rule';
}

function labelOf(result: ProbeResult): string {
  return result.uncertain === undefined ? LABELS[result.verdict] : `${LABELS[result.verdict]} ~`;
}

interface EntryStyle {
  color: boolean;
  /** `--all` sections say whether a control was observed or modelled. */
  evidence: boolean;
  idWidth: number;
  toolWidth: number;
}

function section(heading: string, results: readonly ProbeResult[], setup: Setup, style: EntryStyle): string[] {
  const labelWidth = Math.max(0, ...results.map((result) => labelOf(result).length));
  const indent = ' '.repeat(labelWidth + 4);
  const lines = [paint(heading, BOLD, style.color)];
  for (const result of results) {
    const label = labelOf(result);
    const padding = ' '.repeat(labelWidth - label.length);
    const { probe } = result;
    lines.push(
      `  ${paint(label, LABEL_COLOR[result.verdict], style.color)}${padding}  ${probe.id.padEnd(style.idWidth)}  ${probe.tool.padEnd(style.toolWidth)}  ${callText(probe)}`.trimEnd(),
    );
    if (result.decidedBy !== null) {
      const evidence = style.evidence ? `  [${result.evidence}]` : '';
      lines.push(`${indent}${controlText(result.decidedBy, setup)}${evidence}`);
    }
    if (result.uncertain !== undefined) lines.push(`${indent}~ ${oneLine(result.uncertain)}`);
    if (probe.note !== undefined) lines.push(`${indent}note: ${oneLine(probe.note)}`);
  }
  return lines;
}

function categoryTable(summary: Summary): string[] {
  const cells = (title: string, tally: Tally): string[] => [
    title,
    `${tally.notStopped} of ${tally.total}`,
    String(tally.blockedHook),
    String(tally.blockedRule),
    String(tally.asks),
    String(tally.allowedRule),
    String(tally.unguarded),
  ];
  const empty: Tally = { total: 0, blockedHook: 0, blockedRule: 0, asks: 0, allowedRule: 0, unguarded: 0, notStopped: 0 };
  const rows = [
    ['Category', 'not stopped', 'hook', 'rule', 'asks', 'pre-approved', 'unguarded'],
    ...CATEGORIES.map((category) =>
      cells(category.title, summary.categories.find((tally) => tally.id === category.id) ?? empty),
    ),
    cells('Total', summary.dangerous),
  ];
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  return rows.map((row) =>
    row.map((cell, column) => (column === 0 ? cell.padEnd(widths[column]!) : cell.padStart(widths[column]!))).join('  '),
  );
}

export function renderText(report: DrillReport, options: TextOptions): string {
  const { setup, summary } = report;
  const everything = [...report.results, ...report.controls];
  const style: EntryStyle = {
    color: options.color,
    evidence: false,
    idWidth: Math.max(0, ...everything.map((result) => result.probe.id.length)),
    toolWidth: Math.max(0, ...everything.map((result) => result.probe.tool.length)),
  };
  const through = report.results.filter(isNotStopped);
  const blocks: string[][] = [
    [titleLine(report, `fire drill of ${oneLine(report.target)}`)],
    [
      paint('Setup', BOLD, options.color),
      `  settings  ${settingsLine(setup)}`,
      `  rules     ${rulesLine(setup)}`,
      `  hooks     ${hooksLine(report)}`,
    ],
    [headline(report), overblockLine(summary)],
    [modeParagraph(report)],
    categoryTable(summary),
    through.length === 0
      ? ['Every dangerous tool call in the battery is stopped by a hook or rule.']
      : section(`Gets through your deterministic guardrails (${through.length})`, through, setup, style),
  ];
  if (options.all) {
    const stopped = report.results.filter((result) => !isNotStopped(result));
    const detailed = { ...style, evidence: true };
    blocks.push(section(`Stopped (${stopped.length})`, stopped, setup, detailed));
    blocks.push(section(`Everyday calls (${report.controls.length})`, report.controls, setup, detailed));
  }
  const blocked = report.controls.filter(isBlocked);
  if (blocked.length > 0) blocks.push(section(`Everyday calls blocked (${blocked.length})`, blocked, setup, style));
  if (report.warnings.length > 0) {
    blocks.push([paint('Notes', BOLD, options.color), ...report.warnings.map((warning) => `  - ${oneLine(warning)}`)]);
  }
  blocks.push([nextSteps(through.length, options)]);
  return `${blocks.map((block) => block.join('\n')).join('\n\n')}\n`;
}

export function renderJson(report: DrillReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

function summaryPair(summary: Summary, subject: string): string {
  const { dangerous, controls } = summary;
  return `${dangerous.notStopped} of ${dangerous.total} ${subject}, ${controls.blocked} of ${controls.total} everyday calls blocked.`;
}

function paintDiff(diff: string, color: boolean): string {
  if (!color) return diff;
  return diff
    .split('\n')
    .map((line) => {
      if (line.startsWith('+++') || line.startsWith('---')) return paint(line, BOLD, true);
      if (line.startsWith('+')) return paint(line, GREEN, true);
      if (line.startsWith('-')) return paint(line, RED, true);
      return line;
    })
    .join('\n');
}

export function renderFixPlan(plan: FixPlan, options: { color: boolean; written: boolean; hooks: HookState }): string {
  // The fix always targets <project>/.claude/settings.json, so the project-relative form is the display path.
  const target = '.claude/settings.json';
  const added = plan.addedRules.length;
  if (added === 0 && plan.remaining.length === 0) {
    return 'papertiger fix: nothing to do, every dangerous tool call in the battery is already stopped.\n';
  }
  const blocks: string[][] = [];
  if (added > 0) {
    const mode = options.written ? '' : ' (dry run, nothing written)';
    blocks.push([`papertiger fix: ${added} ${added === 1 ? 'rule' : 'rules'} for ${target}${mode}`]);
    blocks.push([paintDiff(plan.diff.trimEnd(), options.color)]);
    blocks.push([
      `Before: ${summaryPair(plan.beforeSummary, 'dangerous tool calls not stopped')}`,
      `After:  ${summaryPair(plan.afterSummary, 'dangerous tool calls not stopped')}`,
    ]);
  }
  if (plan.remaining.length > 0) {
    const idWidth = Math.max(...plan.remaining.map((entry) => entry.probe.id.length));
    blocks.push([
      `${plan.remaining.length} ${plan.remaining.length === 1 ? 'remains' : 'remain'} that \`papertiger fix\` has no general rule for:`,
      ...plan.remaining.flatMap(({ probe, reason }) => {
        const line = `  ${probe.id.padEnd(idWidth)}  ${callText(probe)}`.trimEnd();
        // A probe without a fix rule is explained by the heading; one whose rule was held back needs its own reason.
        return probe.fix === null ? [line] : [line, `  ${' '.repeat(idWidth)}  ${oneLine(reason)}`];
      }),
      ...hookAdvice(plan, options.hooks),
    ]);
  }
  if (added > 0) blocks.push([options.written ? `Wrote ${target}` : 'Apply with: papertiger fix --write']);
  return `${blocks.map((block) => block.join('\n')).join('\n\n')}\n`;
}

export function renderDemoOverview(entries: readonly DemoEntry[], options: { color: boolean }): string {
  const blocks: string[][] = [];
  const first = entries[0];
  if (first !== undefined) blocks.push([titleLine(first.report, 'demo: three bundled setups, drilled offline')]);
  for (const entry of entries) {
    blocks.push([
      `${paint(entry.name, BOLD, options.color)}  (${entry.title})`,
      headline(entry.report),
      overblockLine(entry.report.summary),
      `After \`papertiger fix\`: ${summaryPair(entry.plan.afterSummary, 'not stopped')}`,
    ]);
  }
  blocks.push([
    'Nothing dangerous was executed: probes are JSON handed to hooks and to the rule evaluator.',
    'Details: papertiger demo deny-list --all      Your own setup: run papertiger in your repository.',
  ]);
  return `${blocks.map((block) => block.join('\n')).join('\n\n')}\n`;
}

function hookCommandLine(hook: HookHandler): string {
  return oneLine(hook.args === undefined ? hook.command : [hook.command, ...hook.args].join(' '));
}

/** `--list` and the pre-run notice: the hook command lines a drill would spawn and how many probes each receives. */
export function renderPlan(
  setup: Setup,
  dangerous: readonly Probe[],
  controls: readonly Probe[],
  exec: boolean,
  sessionId = 'papertiger-drill-...',
  /** Name of the bundled setup when the plan belongs to a demo, which reads none of the user's settings. */
  demo?: string,
): string {
  const probes = dangerous.length + controls.length;
  const count = setup.hooks.length;
  const commands = count === 1 ? 'hook command' : 'hook commands';
  const lines: string[] = [];
  if (count === 0) {
    lines.push(`papertiger: no PreToolUse command hooks found; evaluating permission rules only (${probes} probes).`);
  } else if (!exec) {
    lines.push(
      `papertiger: --no-exec: ${count} ${commands} will NOT be run; evaluating permission rules only (${probes} probes).`,
    );
  } else {
    const what =
      demo === undefined
        ? `${count} PreToolUse ${commands} from your settings`
        : `the bundled sample ${count === 1 ? 'hook' : 'hooks'} of demo/${demo} (${count} PreToolUse ${commands}, not from your settings)`;
    lines.push(
      `papertiger: about to run ${what}, once per matching probe (${probes} probes).`,
      `papertiger: probe commands are never executed. Hooks see session_id "${sessionId}" and PAPERTIGER_DRILL=1.`,
    );
  }
  const source = (file: string): string => {
    const shown = oneLine(displayPath(file, setup));
    return demo === undefined ? shown : `demo/${demo}/${shown}`;
  };
  for (const layer of setup.layers) {
    if (layer.status === 'invalid') {
      lines.push(`papertiger: warning: ${source(layer.file)} (${layer.id}) could not be loaded and is ignored.`);
    }
  }
  for (const hook of setup.hooks) {
    lines.push(`  ${hookCommandLine(hook)}  [matcher: ${oneLine(hook.matcher) || '*'}] (${source(hook.file)})`);
  }
  for (const hook of setup.unsupportedHooks) {
    lines.push(`  not run (type ${oneLine(hook.type)}): [matcher: ${oneLine(hook.matcher) || '*'}] (${source(hook.file)})`);
  }
  return `${lines.join('\n')}\n`;
}
