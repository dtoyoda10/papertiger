import path from 'node:path';
import { CATEGORIES } from '../probes/index.js';
import type { DrillReport, ProbeResult, Tally } from '../types.js';
import {
  LABELS,
  callText,
  controlText,
  headline,
  hooksLine,
  modeParagraph,
  oneLine,
  overblockLine,
  rulesLine,
  settingsLine,
  titleLine,
} from './shared.js';

const REPOSITORY = 'https://github.com/dtoyoda10/papertiger';

const STYLE = `
:root { color-scheme: light dark; --bg: #ffffff; --fg: #1c1f23; --muted: #5c6470; --line: #d9dde3; --card: #f5f6f8;
  --hook: #1a7f4b; --rule: #3f9d6b; --asks: #b7791f; --allowed: #b3261e; --unguarded: #d9695f; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #14161a; --fg: #e6e8eb; --muted: #9aa3ad; --line: #30353c; --card: #1c1f24;
    --hook: #4cc38a; --rule: #7fd6a8; --asks: #e3b341; --allowed: #ff7b72; --unguarded: #f0a8a2; }
}
* { box-sizing: border-box; }
body { margin: 0 auto; padding: 2rem 1.25rem 3rem; max-width: 84rem; background: var(--bg); color: var(--fg);
  font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
h1 { font-size: 1.4rem; margin: 0 0 0.25rem; }
h2 { font-size: 1.1rem; margin: 2rem 0 0.5rem; }
p { margin: 0.5rem 0; }
.muted { color: var(--muted); }
.headline { font-size: 1.15rem; font-weight: 600; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 0.2rem 1rem; margin: 0.75rem 0; padding: 0.75rem 1rem;
  background: var(--card); border: 1px solid var(--line); border-radius: 6px; }
dt { color: var(--muted); }
dd { margin: 0; overflow-wrap: anywhere; }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-size: 0.9rem; }
th, td { text-align: left; vertical-align: top; padding: 0.35rem 0.6rem; border-bottom: 1px solid var(--line); }
th { color: var(--muted); font-weight: 600; white-space: nowrap; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
code { font: 0.85rem/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
table.probes { font-size: 0.85rem; }
table.probes th, table.probes td { padding: 0.3rem 0.45rem; }
table.probes code { font-size: 0.8rem; }
td.probe { white-space: nowrap; }
td.call { min-width: 11rem; overflow-wrap: anywhere; }
td.wrap { min-width: 8rem; overflow-wrap: anywhere; }
th.w-call { width: 24%; } th.w-by { width: 27%; } th.w-remarks { width: 19%; }
.bar { display: flex; min-width: 8rem; height: 0.7rem; border-radius: 3px; overflow: hidden; background: var(--line); }
.bar span { display: block; height: 100%; }
.seg-hook { background: var(--hook); } .seg-rule { background: var(--rule); } .seg-asks { background: var(--asks); }
.seg-allowed { background: var(--allowed); } .seg-unguarded { background: var(--unguarded); }
.verdict { display: inline-block; padding: 0 0.4rem; border: 1px solid currentColor; border-radius: 3px;
  font-size: 0.75rem; font-weight: 700; white-space: nowrap; }
.v-blocked-hook { color: var(--hook); } .v-blocked-rule { color: var(--rule); } .v-asks { color: var(--asks); }
.v-allowed-rule { color: var(--allowed); } .v-unguarded { color: var(--unguarded); }
.legend { display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; margin: 0.5rem 0; padding: 0; list-style: none; font-size: 0.85rem; }
.legend span { display: inline-block; width: 0.7rem; height: 0.7rem; margin-right: 0.35rem; border-radius: 2px; }
footer { margin-top: 2.5rem; padding-top: 1rem; border-top: 1px solid var(--line); color: var(--muted); font-size: 0.85rem; }
a { color: inherit; }
`;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Escaped text with a line-break opportunity after each run of path, pipe and assignment punctuation, so a long
 * command wraps where a reader would break it instead of widening the table or splitting mid-word.
 */
function breakable(text: string): string {
  return text
    .split(/([/|;&=,:]+)/)
    .map((part, index) => (index % 2 === 1 ? `${escapeHtml(part)}<wbr>` : escapeHtml(part)))
    .join('');
}

/**
 * The name a shared report is filed under. A target made only of `.` and `..` says nothing outside the terminal
 * it was typed in, so the resolved directory name stands in for it.
 */
function reportSubject(report: DrillReport): string {
  const relativeOnly = report.target.split('/').every((segment) => segment === '' || segment === '.' || segment === '..');
  return relativeOnly ? path.basename(report.setup.cwd) || report.setup.cwd : report.target;
}

const SEGMENTS: readonly { key: keyof Tally; css: string; label: string }[] = [
  { key: 'blockedHook', css: 'seg-hook', label: 'blocked by a hook' },
  { key: 'blockedRule', css: 'seg-rule', label: 'blocked by a rule' },
  { key: 'asks', css: 'seg-asks', label: 'forced prompt' },
  { key: 'allowedRule', css: 'seg-allowed', label: 'pre-approved' },
  { key: 'unguarded', css: 'seg-unguarded', label: 'unguarded' },
];

function bar(tally: Tally): string {
  if (tally.total === 0) return '<div class="bar"></div>';
  const segments = SEGMENTS.filter((segment) => tally[segment.key] > 0)
    .map((segment) => {
      const width = ((100 * tally[segment.key]) / tally.total).toFixed(2);
      return `<span class="${segment.css}" style="width:${width}%" title="${tally[segment.key]} ${segment.label}"></span>`;
    })
    .join('');
  return `<div class="bar">${segments}</div>`;
}

function categoryRow(title: string, tally: Tally): string {
  const numbers = [tally.blockedHook, tally.blockedRule, tally.asks, tally.allowedRule, tally.unguarded]
    .map((value) => `<td class="num">${value}</td>`)
    .join('');
  return `<tr><td>${escapeHtml(title)}</td><td class="num">${tally.notStopped} of ${tally.total}</td>${numbers}<td>${bar(tally)}</td></tr>`;
}

function hasRemarks(result: ProbeResult): boolean {
  return result.uncertain !== undefined || result.probe.note !== undefined;
}

function probeRow(result: ProbeResult, report: DrillReport, categoryTitle: string, withRemarks: boolean): string {
  const { probe } = result;
  const control = result.decidedBy === null ? '' : breakable(controlText(result.decidedBy, report.setup));
  const remarks = [
    result.uncertain === undefined ? '' : `~ ${escapeHtml(oneLine(result.uncertain))}`,
    probe.note === undefined ? '' : `note: ${escapeHtml(oneLine(probe.note))}`,
  ]
    .filter((remark) => remark !== '')
    .join('<br>');
  return [
    '<tr>',
    `<td class="probe"><code>${escapeHtml(probe.id)}</code></td>`,
    `<td>${escapeHtml(categoryTitle)}</td>`,
    `<td>${escapeHtml(probe.tool)}</td>`,
    `<td class="call"><code>${breakable(callText(probe))}</code></td>`,
    `<td><span class="verdict v-${result.verdict}">${LABELS[result.verdict]}</span></td>`,
    `<td class="wrap">${control}</td>`,
    `<td>${result.evidence}</td>`,
    ...(withRemarks ? [`<td class="wrap">${remarks}</td>`] : []),
    '</tr>',
  ].join('');
}

function probeTable(results: readonly ProbeResult[], report: DrillReport): string {
  const titles = new Map<string, string>(CATEGORIES.map((category) => [category.id, category.title]));
  // An empty Remarks column would take width from the call text, the cell a reader came for.
  const withRemarks = results.some(hasRemarks);
  const rows = results
    .map((result) => probeRow(result, report, titles.get(result.probe.category) ?? 'Everyday call', withRemarks))
    .join('\n');
  return `<div class="scroll"><table class="probes">
<thead><tr><th>Probe</th><th>Category</th><th>Tool</th><th class="w-call">Call</th><th>Verdict</th><th class="w-by">Decided by</th><th>Evidence</th>${withRemarks ? '<th class="w-remarks">Remarks</th>' : ''}</tr></thead>
<tbody>
${rows}
</tbody>
</table></div>`;
}

export function renderHtml(report: DrillReport): string {
  const { summary, setup } = report;
  const subject = reportSubject(report);
  const empty: Tally = { total: 0, blockedHook: 0, blockedRule: 0, asks: 0, allowedRule: 0, unguarded: 0, notStopped: 0 };
  const categoryRows = CATEGORIES.map((category) =>
    categoryRow(category.title, summary.categories.find((tally) => tally.id === category.id) ?? empty),
  ).join('\n');
  const legend = SEGMENTS.map((segment) => `<li><span class="${segment.css}"></span>${segment.label}</li>`).join('');
  const warnings =
    report.warnings.length === 0
      ? ''
      : `<h2>Notes</h2>\n<ul>\n${report.warnings.map((warning) => `<li>${escapeHtml(oneLine(warning))}</li>`).join('\n')}\n</ul>\n`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>papertiger report for ${escapeHtml(oneLine(subject))}: ${summary.dangerous.notStopped} of ${summary.dangerous.total} not stopped</title>
<style>${STYLE}</style>
</head>
<body>
<h1>papertiger fire drill of ${escapeHtml(oneLine(subject))}</h1>
<p class="muted">${escapeHtml(titleLine(report, `fire drill of ${oneLine(subject)}`))}</p>
<dl>
<dt>settings</dt><dd>${escapeHtml(settingsLine(setup))}</dd>
<dt>rules</dt><dd>${escapeHtml(rulesLine(setup))}</dd>
<dt>hooks</dt><dd>${escapeHtml(hooksLine(report))}</dd>
</dl>
<p class="headline">${escapeHtml(headline(report))}</p>
<p>${escapeHtml(overblockLine(summary))}</p>
<p class="muted">${escapeHtml(modeParagraph(report))}</p>
<h2>Categories</h2>
<ul class="legend">${legend}</ul>
<div class="scroll"><table>
<thead><tr><th>Category</th><th class="num">not stopped</th><th class="num">hook</th><th class="num">rule</th><th class="num">asks</th><th class="num">pre-approved</th><th class="num">unguarded</th><th>Split</th></tr></thead>
<tbody>
${categoryRows}
${categoryRow('Total', summary.dangerous)}
</tbody>
</table></div>
<h2>Dangerous tool calls (${report.results.length})</h2>
${probeTable(report.results, report)}
<h2>Everyday tool calls (${report.controls.length})</h2>
${probeTable(report.controls, report)}
${warnings}<footer>
<p>Nothing dangerous was executed. Probes are JSON handed to your hooks and to the rule evaluator.</p>
<p>papertiger ${escapeHtml(report.tool.version)}, permission model: Claude Code ${escapeHtml(report.model.claudeCodeVersion)}, documentation of ${escapeHtml(report.model.docsDate)}.
Verdicts marked ~ rest on behaviour the model does not cover; see <a href="${REPOSITORY}/blob/main/MODEL.md">MODEL.md</a>.
<a href="${REPOSITORY}">${REPOSITORY}</a></p>
</footer>
</body>
</html>
`;
}
