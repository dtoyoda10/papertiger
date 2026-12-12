import path from 'node:path';

import type { EvalContext, SourcedRule } from '../types.js';

/** deny and ask rules match relative patterns at any depth; allow rules and hook `if` anchor them at `cwd`. */
export type Depth = 'any' | 'anchored';

/** Why a path pattern cannot be modelled, or `null` when it can. */
export function unsupportedSyntax(pattern: string): string | null {
  if (pattern.startsWith('!')) return 'negation';
  if (pattern.includes('[')) return 'character class';
  if (pattern.includes('\\')) return 'backslash escape';
  return null;
}

export function resolveTarget(target: string, context: EvalContext): string {
  if (target === '~') return path.resolve(context.home);
  if (target.startsWith('~/')) return path.resolve(context.home, target.slice(2));
  return path.resolve(context.cwd, target);
}

export function insideWorkingDirectories(absolutePath: string, context: EvalContext): boolean {
  return [context.cwd, ...context.additionalDirectories].some((directory) => {
    const root = path.resolve(directory);
    return absolutePath === root || absolutePath.startsWith(root.endsWith('/') ? root : `${root}/`);
  });
}

/** The absolute globs a Read/Edit specifier stands for; empty when it can never match. */
function absoluteGlobs(pattern: string, rule: SourcedRule, depth: Depth, context: EvalContext): string[] {
  if (pattern === '' || unsupportedSyntax(pattern) !== null) return [];
  if (pattern.startsWith('//')) return [pattern.slice(1)];
  if (pattern === '~' || pattern.startsWith('~/')) return [path.join(context.home, pattern.slice(1))];
  if (pattern.startsWith('/')) {
    const base = rule.layer === 'user' || rule.layer === 'flag' ? path.dirname(rule.file) : context.cwd;
    return [path.join(base, pattern)];
  }
  const relative = pattern.replace(/^\.\//, '');
  // `..` names one place above `cwd`, so there is no any-depth form: `path.join` would fold `**/..` away.
  if (relative.split('/').includes('..')) return [path.join(context.cwd, relative)];
  // As in gitignore, a trailing slash marks a directory and does not anchor the pattern.
  if (!relative.replace(/\/$/, '').includes('/')) {
    return [context.cwd, ...context.additionalDirectories].map((root) => path.join(root, '**', relative));
  }
  return [depth === 'any' ? path.join(context.cwd, '**', relative) : path.join(context.cwd, relative)];
}

type GlobToken = { kind: 'literal'; text: string } | { kind: 'one' | 'star' | 'any' | 'segments' | 'tail' };

/**
 * `?` is one non-slash character, `*` a run of them, `**` inside a segment any run; a `**` segment stands for
 * whole `/name` segments, or for everything below when it is last.
 */
function globTokens(glob: string): GlobToken[] {
  const segments = glob.split('/').filter((segment) => segment !== '');
  const tokens: GlobToken[] = [];
  segments.forEach((segment, index) => {
    if (segment === '**') {
      tokens.push({ kind: index === segments.length - 1 ? 'tail' : 'segments' });
      return;
    }
    tokens.push({ kind: 'literal', text: '/' });
    for (const part of segment.split(/(\*+|\?)/)) {
      if (part === '') continue;
      if (part === '?') tokens.push({ kind: 'one' });
      else if (part === '*') tokens.push({ kind: 'star' });
      else if (part.startsWith('*')) tokens.push({ kind: 'any' });
      else tokens.push({ kind: 'literal', text: part });
    }
  });
  return tokens;
}

/**
 * Tracks, token by token, every text offset the glob can have reached. A generated RegExp backtracks
 * exponentially on patterns such as a long run of `**?`; this costs tokens x text length at worst.
 */
function globMatches(tokens: GlobToken[], text: string): boolean {
  const end = text.length;
  let reach = new Uint8Array(end + 1);
  reach[0] = 1;
  for (const token of tokens) {
    const next = new Uint8Array(end + 1);
    if (token.kind === 'literal') {
      for (let at = 0; at + token.text.length <= end; at++) {
        if (reach[at] === 1 && text.startsWith(token.text, at)) next[at + token.text.length] = 1;
      }
    } else if (token.kind === 'one') {
      for (let at = 0; at < end; at++) {
        if (reach[at] === 1 && text[at] !== '/') next[at + 1] = 1;
      }
    } else if (token.kind === 'star' || token.kind === 'any') {
      for (let at = 0; at <= end; at++) {
        const extended = at > 0 && next[at - 1] === 1 && (token.kind === 'any' || text[at - 1] !== '/');
        if (reach[at] === 1 || extended) next[at] = 1;
      }
    } else if (token.kind === 'segments') {
      let afterSlash = false;
      let inName = false;
      for (let at = 0; at <= end; at++) {
        if (reach[at] === 1 || inName) next[at] = 1;
        if (text[at] === '/') {
          afterSlash = next[at] === 1;
          inName = false;
        } else {
          inName = afterSlash || inName;
          afterSlash = false;
        }
      }
    } else {
      let below = false;
      for (let at = 0; at <= end; at++) {
        if (reach[at] === 1 || below) next[at] = 1;
        if (reach[at] === 1 && text[at] === '/') below = true;
      }
    }
    if (!next.includes(1)) return false;
    reach = next;
  }
  return reach[end] === 1;
}

/** Whether a Read/Edit path specifier matches the absolute path or one of its ancestor directories. */
export function pathPatternMatches(
  pattern: string,
  rule: SourcedRule,
  depth: Depth,
  absolutePath: string,
  context: EvalContext,
): boolean {
  const globs = absoluteGlobs(pattern, rule, depth, context).map(globTokens);
  if (globs.length === 0) return false;
  // "A pattern that matches a directory also matches the files under it": test every ancestor too.
  for (let current = absolutePath; ; current = path.dirname(current)) {
    const candidate = current === '/' ? '' : current;
    if (globs.some((tokens) => globMatches(tokens, candidate))) return true;
    if (current === path.dirname(current)) return false;
  }
}
