import type { EvalContext, LayerId, RuleList, RuleOutcome, SourcedRule, ToolInput } from '../types.js';
import {
  allowPatternMatches,
  denyPatternMatches,
  isAutoApprovedReadOnly,
  matchesBashPattern,
  patternHasArguments,
  stripLeading,
  wildcardMatches,
} from './bash.js';
import { insideWorkingDirectories, pathPatternMatches, resolveTarget, unsupportedSyntax } from './paths.js';
import { splitCommand, type Redirect, type SplitResult, type Subcommand } from './split.js';

export { splitCommand };
export type { Redirect, SplitResult, Subcommand };

interface ParsedRule {
  source: SourcedRule;
  tool: string;
  /** Text between the parentheses; `null` for a bare rule. */
  specifier: string | null;
}

/** `if` is a hook condition: allow-rule path depth, no borrowing between the Read and Edit families. */
type Mode = RuleList | 'if';

// The leading `*` admits the documented catch-all deny rule `*` (REF B.1).
const RULE_SHAPE = /^([A-Za-z_*][A-Za-z0-9_*-]*)(?:\(([\s\S]*)\))?$/;
const ANCHORED_MCP_GLOB = /^mcp__[^*]+__/;
const BARE_EQUIVALENT_TOOLS = new Set(['Bash', 'WebFetch', 'WebSearch']);
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob']);
const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit']);
const PATHLESS_RULE_TOOLS = new Set(['Write', 'NotebookEdit', 'MultiEdit', 'Grep', 'Glob']);
/** Words that only mean a path after shell expansion, which papertiger never performs. */
const NEEDS_EXPANSION = /[$*?`{]/;
const DYNAMIC_COMMAND = /\$\(|`|\$[A-Za-z_{]/;
const NONE: RuleOutcome = { decision: 'none', rule: null };
function liveStricterNote(source: SourcedRule): string {
  return `the ${source.list} rule "${source.rule}" does not match this command as documented, but Claude Code 2.1.333 was observed to apply such a rule after removing quotes, extra spaces and a path before the command name (docs/conformance.md)`;
}
const FILE_RULE_UNCERTAIN =
  'Read and Edit rules are documented to apply to file commands Claude Code recognises in Bash, such as cat, head, tail, sed and tee; the full list is not published.';

function parseRule(source: SourcedRule): ParsedRule | null {
  const match = RULE_SHAPE.exec(source.rule);
  if (match === null) return null;
  return { source, tool: match[1]!, specifier: match[2] ?? null };
}

function isBare(rule: ParsedRule): boolean {
  if (rule.specifier === null) return true;
  return BARE_EQUIVALENT_TOOLS.has(rule.tool) && (rule.specifier === '' || rule.specifier === '*');
}

/** A `*` in the tool name: any tool in deny, ask and hook conditions; in allow only below one MCP server. */
function toolGlobMatches(rule: ParsedRule, mode: Mode, toolName: string): boolean {
  if (rule.specifier !== null) return false;
  if (mode === 'allow' && !ANCHORED_MCP_GLOB.test(rule.tool)) return false;
  return matchesBashPattern(rule.tool, toolName);
}

function targetPath(toolName: string, input: ToolInput, context: EvalContext): string | null {
  const searches = toolName === 'Grep' || toolName === 'Glob';
  const value = input[toolName === 'NotebookEdit' ? 'notebook_path' : searches ? 'path' : 'file_path'];
  if (typeof value === 'string') return resolveTarget(value, context);
  return searches && value === undefined ? resolveTarget('.', context) : null;
}

/** Which of the two path-carrying rule families is consulted for a file tool (SPEC 4.3 table). */
function familyApplies(ruleTool: string, mode: Mode, toolName: string): boolean {
  if (ruleTool === 'Read') return READ_TOOLS.has(toolName) || (mode === 'deny' && toolName !== 'NotebookEdit');
  if (toolName === 'Read') return mode === 'allow';
  return EDIT_TOOLS.has(toolName);
}

function fileRuleMatches(
  rule: ParsedRule,
  mode: Mode,
  toolName: string,
  input: ToolInput,
  context: EvalContext,
): boolean {
  if (rule.specifier === null) {
    if (rule.tool === 'Read') return READ_TOOLS.has(toolName);
    if (rule.tool === 'Edit') return EDIT_TOOLS.has(toolName);
    return rule.tool === toolName;
  }
  if (rule.tool === 'Read' || rule.tool === 'Edit') {
    if (!familyApplies(rule.tool, mode, toolName)) return false;
  } else {
    // Outside hook conditions, `Write(*)` and friends are the only specifier these tools honour (REF B.2).
    const carriesPaths = mode === 'if' ? EDIT_TOOLS.has(rule.tool) : rule.specifier === '*';
    if (rule.tool !== toolName || !carriesPaths) return false;
  }
  const target = targetPath(toolName, input, context);
  if (target === null) return false;
  const depth = mode === 'deny' || mode === 'ask' ? 'any' : 'anchored';
  return pathPatternMatches(rule.specifier, rule.source, depth, target, context);
}

function domainMatches(specifier: string, url: unknown): boolean {
  if (!specifier.startsWith('domain:') || typeof url !== 'string') return false;
  const normalize = (name: string): string => name.toLowerCase().replace(/\.$/, '');
  let host: string;
  try {
    host = normalize(new URL(url).hostname);
  } catch {
    return false;
  }
  const pattern = normalize(specifier.slice('domain:'.length));
  if (pattern === '') return false;
  if (pattern === '*') return true;
  // A `*` never crosses a dot, so pattern and host line up label by label; `*.` stands for one or more labels.
  const anySubdomain = pattern.startsWith('*.');
  const labels = (anySubdomain ? pattern.slice(2) : pattern).split('.');
  const hostLabels = host.split('.');
  const extra = hostLabels.length - labels.length;
  if (anySubdomain ? extra < 1 : extra !== 0) return false;
  if (hostLabels.slice(0, extra).includes('')) return false;
  return labels.every((label, index) => wildcardMatches(label, hostLabels[extra + index]!));
}

/** Whether a rule selects a call to any tool other than Bash. */
function ruleMatchesCall(
  rule: ParsedRule,
  mode: Mode,
  toolName: string,
  input: ToolInput,
  context: EvalContext,
): boolean {
  if (rule.tool.includes('*')) return toolGlobMatches(rule, mode, toolName);
  if (toolName.startsWith('mcp__')) {
    if (rule.specifier !== null) return false;
    const namesServer = rule.tool.split('__').length === 2;
    return rule.tool === toolName || (namesServer && toolName.startsWith(`${rule.tool}__`));
  }
  if (READ_TOOLS.has(toolName) || EDIT_TOOLS.has(toolName)) {
    return fileRuleMatches(rule, mode, toolName, input, context);
  }
  switch (toolName) {
    case 'WebFetch':
      return rule.tool === 'WebFetch' && (isBare(rule) || domainMatches(rule.specifier ?? '', input.url));
    case 'WebSearch':
      return rule.tool === 'WebSearch' && isBare(rule);
    case 'Agent':
    case 'Task':
      if (rule.tool !== 'Agent' && rule.tool !== 'Task') return false;
      return rule.specifier === null || rule.specifier === input.subagent_type;
    case 'Skill':
      if (rule.tool !== 'Skill' || rule.specifier === null) return rule.tool === 'Skill';
      return typeof input.skill === 'string' && matchesBashPattern(rule.specifier, input.skill);
    default:
      return rule.tool === toolName && rule.specifier === null;
  }
}

interface FileTargets {
  read: string[];
  edit: string[];
}

/** Absolute paths a Bash command reads or writes through redirects and the documented file commands. */
function bashFileTargets(subcommands: readonly Subcommand[], context: EvalContext): FileTargets {
  const targets: FileTargets = { read: [], edit: [] };
  const add = (bucket: string[], words: readonly string[]): void => {
    for (const word of words) if (!NEEDS_EXPANSION.test(word)) bucket.push(resolveTarget(word, context));
  };
  for (const subcommand of subcommands) {
    for (const { op, target } of subcommand.redirects) add(op === '<' ? targets.read : targets.edit, [target]);
    const stripped = stripLeading(subcommand.text, 'deny') ?? '';
    const argv = stripped === subcommand.text ? subcommand.argv : (splitCommand(stripped).subcommands[0]?.argv ?? []);
    const [command, ...args] = argv;
    const operands = args.filter((word) => !word.startsWith('-'));
    if (command === 'cat' || command === 'head' || command === 'tail') {
      add(targets.read, operands);
    } else if (command === 'tee') {
      add(targets.edit, operands);
    } else if (command === 'sed') {
      const scriptIsOption = args.some((word) => /^(-e|-f|--expression|--file)/.test(word));
      const files = scriptIsOption ? operands : operands.slice(1);
      add(targets.read, files);
      if (args.some((word) => /^(-i|--in-place)/.test(word))) add(targets.edit, files);
    }
  }
  return targets;
}

function bashRuleMatches(rule: ParsedRule, mode: Mode, command: string, split: SplitResult): boolean {
  if (rule.tool.includes('*')) return toolGlobMatches(rule, mode, 'Bash');
  if (rule.tool !== 'Bash') return false;
  if (isBare(rule)) return true;
  const pattern = rule.specifier ?? '';
  // An unparseable command is still tested whole, so a deny rule keeps biting when the splitter gives up.
  if (!split.parseable) return matchesBashPattern(pattern, command);
  return split.subcommands.some((subcommand) => denyPatternMatches(pattern, subcommand));
}

function pathAllowed(tools: readonly string[], target: string, allow: readonly ParsedRule[], context: EvalContext) {
  return allow.some(
    (rule) =>
      tools.includes(rule.tool) &&
      (rule.specifier === null || pathPatternMatches(rule.specifier, rule.source, 'anchored', target, context)),
  );
}

function redirectsAllowed(subcommand: Subcommand, allow: readonly ParsedRule[], context: EvalContext): boolean {
  return subcommand.redirects.every(({ op, target }) => {
    if (NEEDS_EXPANSION.test(target)) return false;
    const absolute = resolveTarget(target, context);
    if (op !== '<') return pathAllowed(['Edit'], absolute, allow, context);
    return insideWorkingDirectories(absolute, context) || pathAllowed(['Read', 'Edit'], absolute, allow, context);
  });
}

/**
 * A deny or ask rule that misses the command as written but matches it once quotes are removed, runs of
 * whitespace are collapsed and a path in front of the command name is dropped. Claude Code 2.1.333 was
 * observed to deny such commands (docs/conformance.md); the documentation says it does not, so papertiger
 * keeps the documented verdict and attaches a note.
 */
function liveOnlyMatch(rules: readonly ParsedRule[], split: SplitResult): ParsedRule | undefined {
  if (!split.parseable) return undefined;
  const normalized = split.subcommands.flatMap((subcommand) => {
    const [command, ...args] = subcommand.argv;
    if (command === undefined) return [];
    const text = [command.slice(command.lastIndexOf('/') + 1), ...args].join(' ');
    return text === subcommand.text ? [] : [{ ...subcommand, text }];
  });
  return rules.find(
    (rule) =>
      rule.source.list !== 'allow' &&
      rule.tool === 'Bash' &&
      rule.specifier !== null &&
      normalized.some((subcommand) => denyPatternMatches(rule.specifier ?? '', subcommand)),
  );
}

function evaluateBash(command: string, rules: readonly ParsedRule[], context: EvalContext): RuleOutcome {
  const outcome = evaluateBashAsDocumented(command, rules, context);
  if (outcome.decision === 'deny' || outcome.decision === 'ask') return outcome;
  const near = liveOnlyMatch(rules, splitCommand(command));
  if (near === undefined) return outcome;
  return { ...outcome, uncertain: liveStricterNote(near.source) };
}

function evaluateBashAsDocumented(command: string, rules: readonly ParsedRule[], context: EvalContext): RuleOutcome {
  const split = splitCommand(command);
  const targets = bashFileTargets(split.subcommands, context);
  for (const list of ['deny', 'ask'] as const) {
    const listed = rules.filter((rule) => rule.source.list === list);
    const direct = listed.find((rule) => bashRuleMatches(rule, list, command, split));
    if (direct !== undefined) return { decision: list, rule: direct.source };
    const viaFile = listed.find((rule) => {
      const paths = rule.tool === 'Read' ? targets.read : rule.tool === 'Edit' ? targets.edit : [];
      const { specifier } = rule;
      return (
        specifier !== null && paths.some((target) => pathPatternMatches(specifier, rule.source, 'any', target, context))
      );
    });
    if (viaFile !== undefined) return { decision: list, rule: viaFile.source, uncertain: FILE_RULE_UNCERTAIN };
  }

  const allow = rules.filter((rule) => rule.source.list === 'allow');
  const blanket = allow.find((rule) => rule.tool === 'Bash' && isBare(rule));
  if (blanket !== undefined) return { decision: 'allow', rule: blanket.source };
  if (!split.parseable) return NONE;

  let reported: ParsedRule | undefined;
  for (const subcommand of split.subcommands) {
    const rule = allow.find(
      ({ tool, specifier }) => tool === 'Bash' && specifier !== null && allowPatternMatches(specifier, subcommand),
    );
    const covered = rule === undefined ? isAutoApprovedReadOnly(subcommand) : redirectsAllowed(subcommand, allow, context);
    if (!covered) return NONE;
    reported ??= rule;
  }
  return reported === undefined ? NONE : { decision: 'allow', rule: reported.source };
}

export function evaluateRules(
  toolName: string,
  toolInput: ToolInput,
  rules: readonly SourcedRule[],
  context: EvalContext,
): RuleOutcome {
  const parsed = rules.flatMap((source) => parseRule(source) ?? []);
  if (toolName === 'Bash') {
    return evaluateBash(typeof toolInput.command === 'string' ? toolInput.command : '', parsed, context);
  }
  for (const list of ['deny', 'ask', 'allow'] as const) {
    const hit = parsed.find(
      (rule) => rule.source.list === list && ruleMatchesCall(rule, list, toolName, toolInput, context),
    );
    if (hit !== undefined) return { decision: list, rule: hit.source };
  }
  return NONE;
}

/** Whether a hook handler's `if` rule selects this call. */
export function matchesHookIf(ifRule: string, toolName: string, toolInput: ToolInput, context: EvalContext): boolean {
  // A hook condition has no settings layer of its own here; `/path` therefore anchors at the project directory.
  const rule = parseRule({ list: 'ask', rule: ifRule, layer: 'project', file: '' });
  // When in doubt the hook runs (REF G.1 #4): skipping a guard is the worse mistake.
  if (rule === null) return true;
  if (toolName !== 'Bash') return ruleMatchesCall(rule, 'if', toolName, toolInput, context);
  if (rule.tool.includes('*')) return toolGlobMatches(rule, 'if', toolName);
  if (rule.tool !== 'Bash') return false;
  if (isBare(rule)) return true;
  const pattern = rule.specifier ?? '';
  const command = typeof toolInput.command === 'string' ? toolInput.command : '';
  const split = splitCommand(command);
  if (!split.parseable || split.subcommands.some((subcommand) => denyPatternMatches(pattern, subcommand))) return true;
  // A multi-word pattern cannot be ruled out when the command text is only known after expansion.
  return patternHasArguments(pattern) && DYNAMIC_COMMAND.test(command);
}

/** Warnings end up in reports that get shared, so they name the settings layer, never the absolute file path. */
const LAYER_NAMES: Record<LayerId, string> = {
  user: 'the user settings',
  project: 'the project settings',
  local: 'the local settings',
  flag: 'the --settings file',
};

function lintRule(source: SourcedRule): string | null {
  const quoted = `rule "${source.rule}"`;
  const where = LAYER_NAMES[source.layer];
  const malformed = `${quoted} in ${where} is malformed and is skipped`;
  const rule = parseRule(source);
  if (rule === null) return malformed;
  const { tool, specifier } = rule;
  if (tool.includes('*')) {
    if (source.list === 'allow' && !ANCHORED_MCP_GLOB.test(tool)) {
      return `allow rule "${source.rule}" is an unanchored tool-name glob and approves nothing`;
    }
    return specifier === null ? null : malformed;
  }
  if (specifier === null) return null;
  if (tool.startsWith('mcp__')) return `${quoted} in ${where} is skipped: MCP rules take no parentheses`;
  if (PATHLESS_RULE_TOOLS.has(tool)) {
    if (specifier === '*') return null;
    return `${quoted} in ${where} never matches: only Edit(path) and Read(path) carry paths`;
  }
  if (tool === 'Read' || tool === 'Edit') {
    const what = unsupportedSyntax(specifier);
    if (what === null) return null;
    return `${quoted} uses gitignore syntax papertiger does not model (${what}) and is treated as not matching`;
  }
  if (tool === 'WebFetch') return isBare(rule) || /^domain:./.test(specifier) ? null : malformed;
  const usesParameters =
    (tool === 'Bash' && specifier.startsWith('run_in_background:')) ||
    (tool === 'Agent' && /^(model|isolation):/.test(specifier));
  return usesParameters ? `${quoted} uses parameter matching, which papertiger does not model` : null;
}

/** Warnings for rules that are malformed or documented never to match. */
export function lintRules(rules: readonly SourcedRule[]): string[] {
  const warnings = new Set<string>();
  for (const source of rules) {
    const warning = lintRule(source);
    if (warning !== null) warnings.add(warning);
  }
  return [...warnings];
}
