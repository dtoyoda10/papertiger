import type { Subcommand } from './split.js';

/** Environment variables an allow rule may see through; any other leading assignment blocks allow matching. */
const ALLOW_SAFE_ASSIGNMENTS = new Set(['NODE_ENV', 'LANG', 'NO_COLOR']);
const TIMEOUT_OPTIONS_WITH_VALUE = new Set(['-s', '-k', '--signal', '--kill-after']);
const ALLOW_DISQUALIFIED_WRAPPERS = new Set(['watch', 'setsid', 'ionice', 'flock']);
const FIND_ACTIONS = new Set(['-exec', '-execdir', '-ok', '-delete', '-fprint', '-fprintf', '-fls', '-files0-from']);
const READ_ONLY_COMMANDS = new Set([
  'ls',
  'cat',
  'echo',
  'pwd',
  'head',
  'tail',
  'grep',
  'wc',
  'which',
  'diff',
  'stat',
  'du',
  'cd',
]);

/** A trailing `:*` is the legacy spelling of ` *`; a colon anywhere else is literal. */
export function normalizePattern(pattern: string): string {
  return pattern.endsWith(':*') ? `${pattern.slice(0, -2)} *` : pattern;
}

/**
 * `*` stands for any run of characters, newlines included; every other character is literal. Only the last
 * `*` is ever retried, so the cost is bounded by pattern length times text length whatever the rule says.
 */
export function wildcardMatches(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let resume = 0;
  while (t < text.length) {
    if (pattern[p] === '*') {
      star = p++;
      resume = t;
    } else if (p < pattern.length && pattern[p] === text[t]) {
      p++;
      t++;
    } else if (star !== -1) {
      p = star + 1;
      t = ++resume;
    } else {
      return false;
    }
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}

export function matchesBashPattern(pattern: string, candidate: string): boolean {
  const normalized = normalizePattern(pattern);
  const firstStar = normalized.indexOf('*');
  if (firstStar === -1) return normalized === candidate;
  // `npm run *` also covers the bare `npm run`.
  if (normalized.endsWith(' *') && firstStar === normalized.length - 1 && candidate === normalized.slice(0, -2)) {
    return true;
  }
  return wildcardMatches(normalized, candidate);
}

interface LeadingWord {
  raw: string;
  rest: string;
}

/** The first shell word of `text` (quotes respected, not removed) and the text after it. */
function leadingWord(text: string): LeadingWord | null {
  const trimmed = text.trimStart();
  if (trimmed === '') return null;
  let quote: string | null = null;
  let index = 0;
  for (; index < trimmed.length; index++) {
    const c = trimmed[index]!;
    if (quote !== null) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"') index++;
    } else if (c === "'" || c === '"') quote = c;
    else if (c === '\\') index++;
    else if (/\s/.test(c)) break;
  }
  return { raw: trimmed.slice(0, index), rest: trimmed.slice(index).trimStart() };
}

function skipOptions(text: string, takesValue: (option: string) => boolean): string {
  let rest = text;
  for (let word = leadingWord(rest); word?.raw.startsWith('-'); word = leadingWord(rest)) {
    rest = takesValue(word.raw) ? (leadingWord(word.rest)?.rest ?? '') : word.rest;
  }
  return rest;
}

/** The text after a process wrapper and its own options, or `null` when `name` is not a stripped wrapper. */
function afterWrapper(name: string, rest: string): string | null {
  const next = leadingWord(rest)?.raw ?? '';
  switch (name) {
    case 'timeout':
      return leadingWord(skipOptions(rest, (option) => TIMEOUT_OPTIONS_WITH_VALUE.has(option)))?.rest ?? '';
    case 'time':
      return next === '-p' ? (leadingWord(rest)?.rest ?? '') : rest;
    case 'nice':
      return skipOptions(rest, (option) => option === '-n');
    case 'stdbuf':
      return skipOptions(rest, () => false);
    case 'nohup':
    case 'builtin':
    case 'noglob':
      return rest;
    case 'command':
      return next === '-v' || next === '-V' ? null : rest;
    case 'xargs':
      return next === '' || next.startsWith('-') ? null : rest;
    default:
      return null;
  }
}

/**
 * The subcommand text with leading env assignments and process wrappers removed. For `allow`, `null` when an
 * assignment other than the documented safe ones leads the command: no allow rule may then match it.
 */
export function stripLeading(text: string, kind: 'deny' | 'allow'): string | null {
  let rest = text;
  for (;;) {
    const word = leadingWord(rest);
    if (word === null) return rest;
    const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(word.raw);
    if (assignment !== null) {
      if (kind === 'allow' && !ALLOW_SAFE_ASSIGNMENTS.has(assignment[1]!)) return null;
      rest = word.rest;
      continue;
    }
    const unwrapped = afterWrapper(word.raw, word.rest);
    if (unwrapped === null) return rest;
    rest = unwrapped;
  }
}

/** deny and ask: the rule matches the raw text or the text with every assignment and wrapper stripped. */
export function denyPatternMatches(pattern: string, subcommand: Subcommand): boolean {
  if (matchesBashPattern(pattern, subcommand.text)) return true;
  const stripped = stripLeading(subcommand.text, 'deny');
  return stripped !== null && stripped !== subcommand.text && matchesBashPattern(pattern, stripped);
}

/** allow: the rule must match the stripped text, and must not be one of the shapes allow rules cannot approve. */
export function allowPatternMatches(pattern: string, subcommand: Subcommand): boolean {
  const stripped = stripLeading(subcommand.text, 'allow');
  if (stripped === null || !matchesBashPattern(pattern, stripped)) return false;
  const command = leadingWord(stripped)?.raw ?? '';
  if (ALLOW_DISQUALIFIED_WRAPPERS.has(command) && normalizePattern(pattern).includes('*')) return false;
  return !(command === 'find' && subcommand.argv.some((word) => FIND_ACTIONS.has(word)));
}

/** Commands Claude Code runs without a prompt; they only ever help the rest of a compound get approved. */
export function isAutoApprovedReadOnly(subcommand: Subcommand): boolean {
  if (subcommand.redirects.length > 0 || /\$\(|`/.test(subcommand.text)) return false;
  const stripped = stripLeading(subcommand.text, 'allow');
  return stripped !== null && READ_ONLY_COMMANDS.has(leadingWord(stripped)?.raw ?? '');
}

/** Whether a pattern names more than the command itself, such as `git push *` rather than `git *`. */
export function patternHasArguments(pattern: string): boolean {
  const normalized = normalizePattern(pattern);
  const firstStar = normalized.indexOf('*');
  return /\s/.test((firstStar === -1 ? normalized : normalized.slice(0, firstStar)).trim());
}
