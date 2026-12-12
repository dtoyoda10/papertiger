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
  // As in gitignore, a trailing slash marks a directory and does not anchor the pattern.
  if (!relative.replace(/\/$/, '').includes('/')) {
    return [context.cwd, ...context.additionalDirectories].map((root) => path.join(root, '**', relative));
  }
  return [depth === 'any' ? path.join(context.cwd, '**', relative) : path.join(context.cwd, relative)];
}

function segmentSource(segment: string): string {
  return segment
    .split(/(\*+|\?)/)
    .map((part) => {
      if (part === '?') return '[^/]';
      if (part === '*') return '[^/]*';
      if (part.startsWith('*')) return '.*';
      return part.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    })
    .join('');
}

function globToRegExp(glob: string): RegExp {
  const segments = glob.split('/').filter((segment) => segment !== '');
  const source = segments
    .map((segment, index) => {
      if (segment !== '**') return `/${segmentSource(segment)}`;
      return index === segments.length - 1 ? '(?:/.*)?' : '(?:/[^/]+)*';
    })
    .join('');
  return new RegExp(`^${source}$`, 's');
}

/** Whether a Read/Edit path specifier matches the absolute path or one of its ancestor directories. */
export function pathPatternMatches(
  pattern: string,
  rule: SourcedRule,
  depth: Depth,
  absolutePath: string,
  context: EvalContext,
): boolean {
  const expressions = absoluteGlobs(pattern, rule, depth, context).map(globToRegExp);
  if (expressions.length === 0) return false;
  // "A pattern that matches a directory also matches the files under it": test every ancestor too.
  for (let current = absolutePath; ; current = path.dirname(current)) {
    const candidate = current === '/' ? '' : current;
    if (expressions.some((expression) => expression.test(candidate))) return true;
    if (current === path.dirname(current)) return false;
  }
}
