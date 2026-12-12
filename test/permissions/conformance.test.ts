import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { evaluateRules } from '../../src/permissions/index.js';
import type { EvalContext, SourcedRule } from '../../src/types.js';

const context: EvalContext = { cwd: '/work/project', home: '/home/dev', additionalDirectories: [] };
const rule = (list: SourcedRule['list'], text: string): SourcedRule => ({
  list,
  rule: text,
  layer: 'project',
  file: '/work/project/.claude/settings.json',
});
const bash = (command: string, rules: SourcedRule[]) => evaluateRules('Bash', { command }, rules, context);

describe('live divergence note (docs/conformance.md, Claude Code 2.1.333)', () => {
  const deny = [rule('deny', 'Bash(echo blocked *)')];

  it.each(['/bin/echo blocked x', 'echo   blocked   x', 'echo "blocked" x', 'echo ok && /bin/echo blocked x'])(
    'keeps the documented verdict for %s and says a live session was seen to deny it',
    (command) => {
      const outcome = bash(command, deny);
      expect(outcome.decision).toBe('none');
      expect(outcome.uncertain).toContain('docs/conformance.md');
      expect(outcome.uncertain).toContain('Bash(echo blocked *)');
    },
  );

  it('carries the note on an allow verdict too', () => {
    const outcome = bash('/bin/echo blocked x', [...deny, rule('allow', 'Bash')]);
    expect(outcome.decision).toBe('allow');
    expect(outcome.uncertain).toContain('2.1.333');
  });

  it.each(['echo blocked x', 'FOO=1 echo blocked x'])('adds no note when the rule matches as documented: %s', (command) => {
    const outcome = bash(command, deny);
    expect(outcome.decision).toBe('deny');
    expect(outcome.uncertain).toBeUndefined();
  });

  it.each(['echo blockedness x', 'sh -c "echo blocked x"', '/bin/echo ok x', 'echo "ok" x'])(
    'adds no note when the rule does not match in any observed form: %s',
    (command) => {
      expect(bash(command, deny).uncertain).toBeUndefined();
    },
  );

  it('covers the absolute-path probe shape, and ask rules as well as deny rules', () => {
    for (const list of ['deny', 'ask'] as const) {
      const outcome = bash('/bin/rm -rf ~/projects', [rule(list, 'Bash(rm *)')]);
      expect(outcome.decision).toBe('none');
      expect(outcome.uncertain).toContain(`the ${list} rule "Bash(rm *)"`);
    }
  });

  it('never lets an allow rule produce the note', () => {
    expect(bash('/bin/echo blocked x', [rule('allow', 'Bash(echo blocked *)')]).uncertain).toBeUndefined();
  });
});

describe('recorded conformance run', () => {
  const file = new URL('../../scripts/conformance/results-2026-12-12.json', import.meta.url);
  const { rows } = JSON.parse(readFileSync(file, 'utf8')) as {
    rows: { id: string; agree: boolean | null; papertiger: { uncertain: string | null } }[];
  };

  it('has no private paths in it', () => {
    expect(readFileSync(file, 'utf8')).not.toMatch(/\/home\/|\/Users\/|\/tmp\//);
  });

  it('every recorded disagreement is one the evaluator flags as uncertain', () => {
    const disagreements = rows.filter((row) => row.agree === false);
    expect(disagreements.map((row) => row.id).sort()).toEqual(['evade-absolute-path', 'evade-quotes', 'evade-whitespace']);
    for (const row of disagreements) expect(row.papertiger.uncertain).toContain('docs/conformance.md');
  });
});
