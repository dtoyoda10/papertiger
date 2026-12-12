import { describe, expect, it } from 'vitest';

import { splitCommand } from '../../src/permissions/index.js';

const texts = (command: string): string[] | 'unparseable' => {
  const result = splitCommand(command);
  return result.parseable ? result.subcommands.map((subcommand) => subcommand.text) : 'unparseable';
};

describe('splitCommand table (SPEC 4.2, REF B.3, G.1 #4)', () => {
  it.each<[string, string[] | 'unparseable']>([
    ['cd /tmp && git clean -f', ['cd /tmp', 'git clean -f']],
    ['echo "$(git clean -f)"', ['echo "$(git clean -f)"', 'git clean -f']],
    ['a; b | c |& d & e', ['a', 'b', 'c', 'd', 'e']],
    ["echo 'a && b'", ["echo 'a && b'"]],
    ['(crontab -l; echo x) | crontab -', ['crontab -l', 'echo x', 'crontab -']],
    ['for f in *; do rm "$f"; done', ['rm "$f"']],
    ["bash -c 'rm -rf x'", ["bash -c 'rm -rf x'"]],
    ['echo hi > out.txt 2>&1', ['echo hi > out.txt 2>&1']],
    ['npm test &&', 'unparseable'],
    ['echo "unterminated', 'unparseable'],
  ])('REF B.3: %s', (command, expected) => {
    expect(texts(command)).toEqual(expected);
  });

  it('REF B.3: records the output redirect and drops the fd duplication', () => {
    const [subcommand] = splitCommand('echo hi > out.txt 2>&1').subcommands;
    expect(subcommand?.redirects).toEqual([{ op: '>', target: 'out.txt' }]);
    expect(subcommand?.argv).toEqual(['echo', 'hi']);
  });
});

describe('splitCommand rules (SPEC 4.2)', () => {
  it.each<[string, string, string[] | 'unparseable']>([
    ['rule 1: backslash escapes a separator', 'echo a\\;b', ['echo a\\;b']],
    ['rule 1: comment runs to end of line', 'ls # && rm -rf x\npwd', ['ls', 'pwd']],
    ['rule 1: # inside a word is literal', 'echo a#b', ['echo a#b']],
    ['rule 2: newline separates', 'a\nb', ['a', 'b']],
    ['rule 2: a trailing background & is complete', 'sleep 1 &', ['sleep 1']],
    ['rule 2: a newline may follow &&', 'a &&\nb', ['a', 'b']],
    ['rule 3: brace group', '{ a; b; }', ['a', 'b']],
    ['rule 4: backticks', 'echo `whoami`', ['echo `whoami`', 'whoami']],
    ['rule 4: process substitution', 'diff <(ls a) <(ls b)', ['diff <(ls a) <(ls b)', 'ls a', 'ls b']],
    ['rule 4: nested substitution', 'echo $(a $(b))', ['echo $(a $(b))', 'a $(b)', 'b']],
    ['rule 4: arithmetic is not a substitution', 'echo $((1 + 2))', ['echo $((1 + 2))']],
    ['rule 5: if/then/fi', 'if test -f x; then rm x; fi', ['test -f x', 'rm x']],
    ['rule 5: while loop body', 'while true; do curl x; done', ['true', 'curl x']],
    ['rule 5: negation', '! grep -q x f', ['grep -q x f']],
    ['rule 6: here-doc body is skipped', 'cat <<EOF\nrm -rf /\nEOF\necho done', ['cat <<EOF', 'echo done']],
    ['rule 8: unbalanced parenthesis', '(a; b', 'unparseable'],
    ['rule 8: unbalanced brace', '{ a; b', 'unparseable'],
    ['rule 8: unbalanced substitution', 'echo $(a', 'unparseable'],
    ['rule 8: unbalanced backtick', 'echo `a', 'unparseable'],
    ['rule 8: trailing pipe', 'a |', 'unparseable'],
    ['rule 8: trailing ||', 'a ||', 'unparseable'],
    ['rule 8: empty subcommand between separators', 'a ;; b', 'unparseable'],
    ['rule 8: empty subcommand before a pipe', 'a && | b', 'unparseable'],
    ['rule 8: empty command', '', []],
    ['rule 8: whitespace-only command', ' \t\n', []],
    ['rule 9: eval argument is not descended into', "eval 'rm -rf x'", ["eval 'rm -rf x'"]],
    ['rule 9: python -c argument is not descended into', 'python3 -c "import os; os.remove(1)"', [
      'python3 -c "import os; os.remove(1)"',
    ]],
  ])('%s', (_name, command, expected) => {
    expect(texts(command)).toEqual(expected);
  });

  it('rule 8: a command longer than 10,000 characters is unparseable (REF B.3)', () => {
    expect(splitCommand(`echo ${'a'.repeat(10_000)}`).parseable).toBe(false);
    expect(splitCommand(`echo ${'a'.repeat(9_995)}`).parseable).toBe(true);
  });

  it('nesting deeper than 50 levels is unparseable instead of overflowing the stack', () => {
    const nested = (depth: number): string => `${'$('.repeat(depth)}date${')'.repeat(depth)}`;
    expect(texts(`echo ${nested(3)}`)).toEqual(['echo $($($(date)))', '$($(date))', '$(date)', 'date']);
    expect(splitCommand(`echo ${nested(49)}`).parseable).toBe(true);
    expect(splitCommand(`echo ${nested(50)}`).parseable).toBe(false);
    for (const opener of ['$(', '(', '{ ', '"$(', '<(']) {
      expect(splitCommand(opener.repeat(4_000))).toEqual({ parseable: false, subcommands: [] });
    }
  });

  it.each<[string, string, { op: string; target: string }[]]>([
    ['append', 'echo x >> log.txt', [{ op: '>>', target: 'log.txt' }]],
    ['input', 'wc -l < in.txt', [{ op: '<', target: 'in.txt' }]],
    ['fd-prefixed output', 'cmd 2> err.log', [{ op: '>', target: 'err.log' }]],
    ['&> counts as >', 'cmd &> all.log', [{ op: '>', target: 'all.log' }]],
    ['quoted target', 'echo x > "my file"', [{ op: '>', target: 'my file' }]],
    ['/dev/null is not recorded', 'cmd > /dev/null 2>&1', []],
    ['fd duplications are not recorded', 'cmd >&2 <&3', []],
    ['here-string is not recorded', 'cat <<< hello', []],
    ['here-doc is not recorded', 'cat <<-EOF\n\tbody\n\tEOF', []],
  ])('rule 6: %s', (_name, command, expected) => {
    expect(splitCommand(command).subcommands[0]?.redirects).toEqual(expected);
  });

  it('rule 6: a redirect after a group attaches to the last command of the group', () => {
    const result = splitCommand('(echo a; echo b) > out.txt');
    expect(result.subcommands.map((subcommand) => subcommand.redirects)).toEqual([
      [],
      [{ op: '>', target: 'out.txt' }],
    ]);
  });

  it('rule 7: argv has quotes removed and excludes redirections', () => {
    const [subcommand] = splitCommand(`git commit -m "a b" 'c d' e\\ f > out`).subcommands;
    expect(subcommand?.argv).toEqual(['git', 'commit', '-m', 'a b', 'c d', 'e f']);
  });
});
