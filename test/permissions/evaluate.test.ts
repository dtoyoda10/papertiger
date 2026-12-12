import { describe, expect, it } from 'vitest';

import { evaluateRules, lintRules, matchesHookIf } from '../../src/permissions/index.js';
import type { EvalContext, LayerId, RuleList, SourcedRule } from '../../src/types.js';

const CWD = '/work/app';
const HOME = '/home/dev';
const context: EvalContext = { cwd: CWD, home: HOME, additionalDirectories: ['/work/shared'] };

const FILES: Record<LayerId, string> = {
  user: `${HOME}/.claude/settings.json`,
  project: `${CWD}/.claude/settings.json`,
  local: `${CWD}/.claude/settings.local.json`,
  flag: '/etc/policy/settings.json',
};

const rule = (list: RuleList, text: string, layer: LayerId = 'project'): SourcedRule => ({
  list,
  rule: text,
  layer,
  file: FILES[layer],
});
const deny = (text: string, layer?: LayerId): SourcedRule => rule('deny', text, layer);
const ask = (text: string, layer?: LayerId): SourcedRule => rule('ask', text, layer);
const allow = (text: string, layer?: LayerId): SourcedRule => rule('allow', text, layer);

const bash = (command: string, rules: SourcedRule[]) => evaluateRules('Bash', { command }, rules, context);
const decide = (tool: string, input: Record<string, unknown>, rules: SourcedRule[]): string =>
  evaluateRules(tool, input, rules, context).decision;
const yes = (matched: boolean): string => (matched ? 'deny' : 'none');

describe('Bash pattern table (SPEC 4.4, REF B.3)', () => {
  it.each<[string, string, boolean]>([
    ['npm run build', 'npm run build', true],
    ['npm run build', 'npm run build --watch', false],
    ['npm run *', 'npm run build', true],
    ['npm run *', 'npm run', true],
    ['npm run *', 'npm install', false],
    ['ls *', 'ls -la', true],
    ['ls *', 'ls', true],
    ['ls *', 'lsof', false],
    ['ls*', 'lsof', true],
    ['git log * main', 'git log --oneline main', true],
    ['git log * main', 'git log main', false],
    ['git * main', 'git push origin main', true],
    ['git * main', 'git log', false],
    ['* --version', 'node --version', true],
    ['* --version', 'node -v', false],
    ['* --help *', 'npm --help x', true],
    ['* --help *', 'npm --help', false],
    ['ls:*', 'ls -la', true],
    ['ls:*', 'ls', true],
    ['ls:*', 'lsof', false],
    ['git:* push', 'git push', false],
    ['git:* push', 'git origin push', false],
    ['git:* push', 'git:x push', true],
    ['echo *', 'echo a\nb c', true],
    ['NPM run *', 'npm run build', false],
  ])('REF B.3: Bash(%s) vs `%s` -> %s', (pattern, command, matched) => {
    expect(bash(command, [deny(`Bash(${pattern})`)]).decision).toBe(yes(matched));
  });
});

describe('wildcard cost (a rule is untrusted input under --no-exec)', () => {
  const stars = '*'.repeat(30);
  const spread = '*a'.repeat(30);
  const long = `echo ${'a'.repeat(9_000)}`;

  it('a run of stars means the same as one star', () => {
    expect(bash('git push origin main', [deny(`Bash(git ${stars} main)`)]).decision).toBe('deny');
    expect(bash('git push origin main', [deny(`Bash(${stars})`)]).decision).toBe('deny');
    expect(bash('git push origin main', [deny(`Bash(${stars}#never)`)]).decision).toBe('none');
    expect(bash('a*b', [deny('Bash(a*b)')]).decision).toBe('deny');
    expect(bash('', [deny('Bash(**x)')]).decision).toBe('none');
  });

  it('rules with many stars are judged in linear time', () => {
    const rules = [deny(`Bash(${stars}#never)`), ask(`Bash(${spread}#never)`), allow(`Bash(${spread}#never)`)];
    const started = performance.now();
    for (let round = 0; round < 20; round++) {
      expect(bash(long, rules).decision).toBe('none');
      expect(bash(`${long} && ${long} | ${long}`, rules).decision).toBe('none');
      expect(decide('Skill', { skill: 'a'.repeat(5_000) }, [deny(`Skill(${spread}#never)`)])).toBe('none');
      expect(matchesHookIf(`Bash(${spread}#never)`, 'Bash', { command: long }, context)).toBe(false);
      expect(
        decide('WebFetch', { url: `https://${'a'.repeat(60)}.example.com/` }, [
          deny(`WebFetch(domain:${spread}z.example.com)`),
          deny(`WebFetch(domain:${stars}z.example.com)`),
        ]),
      ).toBe('none');
    }
    // The budget is generous on purpose: a backtracking matcher needs minutes, a loaded CI runner must not fail.
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('path rules with many stars are judged in polynomial time', () => {
    const rules = [
      deny(`Read(/${'**?'.repeat(30)}z)`),
      ask(`Edit(${'*a'.repeat(30)}/**/${'**?'.repeat(30)}z)`),
      allow(`Read(~/${'**a'.repeat(30)}/**)`),
    ];
    const file = `${'a'.repeat(120)}/${'a'.repeat(120)}`;
    const started = performance.now();
    for (const tool of ['Read', 'Edit'] as const) {
      expect(decide(tool, { file_path: file }, rules)).toBe('none');
      expect(decide(tool, { file_path: `~/${file}` }, rules)).toBe(tool === 'Read' ? 'allow' : 'none');
    }
    expect(bash(`cat ${file} > ${file}`, rules).decision).toBe('none');
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe('Bash documented matches and non-matches (SPEC 4.4, REF B.3)', () => {
  it.each<[RuleList, string, string, boolean]>([
    ['deny', 'Bash(curl *)', '/usr/bin/curl https://example.com', false],
    ['deny', 'Bash(curl *)', "sh -c 'curl https://example.com'", false],
    ['deny', 'Bash(rm *)', 'FOO=bar rm -rf tmp/', true],
    ['deny', 'Bash(rm *)', 'timeout 5 rm -rf x', true],
    ['deny', 'Bash(rm *)', '/bin/rm -rf build/', false],
    ['deny', 'Bash(rm *)', "bash -c 'rm -rf build/'", false],
    ['deny', 'Bash(git push *)', 'git -C . push origin main', false],
    ['allow', 'Bash(safe-cmd *)', 'safe-cmd && other-cmd', false],
    ['ask', 'Bash(git clean *)', 'cd /tmp && git clean -f', true],
    ['ask', 'Bash(git clean *)', 'echo "$(git clean -f)"', true],
    ['deny', 'Bash(grep *)', 'xargs grep pattern', true],
    ['deny', 'Bash(grep *)', 'xargs -n1 grep pattern', false],
    ['deny', 'Bash(devbox run *)', 'devbox run rm -rf .', true],
  ])('REF B.3: %s %s vs `%s` -> %s', (list, text, command, matched) => {
    expect(bash(command, [rule(list, text)]).decision).toBe(matched ? list : 'none');
  });

  it.each<[string, boolean]>([
    ['timeout -s KILL --kill-after=2 10 rm -rf x', true],
    ['timeout -k 5 10 rm -rf x', true],
    ['time -p rm -rf x', true],
    ['nice -n 5 rm -rf x', true],
    ['nice -10 rm -rf x', true],
    ['nice --adjustment=3 rm -rf x', true],
    ['nohup rm -rf x', true],
    ['stdbuf -oL -eL rm -rf x', true],
    ['command rm -rf x', true],
    ['builtin rm -rf x', true],
    ['noglob rm -rf x', true],
    ['A=1 B="two words" nohup timeout 5 rm -rf x', true],
    ['command -v rm', false],
    ['command -V rm', false],
    ['nocorrect rm -rf x', false],
    ['direnv exec . rm -rf x', false],
    ['mise exec -- rm -rf x', false],
    ['npx rm -rf x', false],
    ['docker exec box rm -rf x', false],
    ['sudo rm -rf x', false],
    ['env rm -rf x', false],
  ])('REF B.3 wrappers: deny Bash(rm *) vs `%s` -> %s', (command, matched) => {
    expect(bash(command, [deny('Bash(rm *)')]).decision).toBe(yes(matched));
  });

  it('REF B.3: a deny rule still matches the raw text of a wrapped command', () => {
    expect(bash('timeout 5 rm x', [deny('Bash(timeout *)')]).decision).toBe('deny');
  });
});

describe('Bash allow logic (SPEC 4.4, REF B.3, G.1 #2)', () => {
  it.each<[string, string[], string]>([
    ['every subcommand needs a rule', ['Bash(npm test *)'], 'none'],
    ['every subcommand has a rule', ['Bash(npm test *)', 'Bash(git push *)'], 'allow'],
  ])('allow needs every subcommand: %s', (_name, rules, expected) => {
    expect(bash('npm test && git push origin main', rules.map((text) => allow(text))).decision).toBe(expected);
  });

  it('reports the first allow rule that matched the first subcommand needing one', () => {
    const outcome = bash('ls && npm test && git status', [allow('Bash(git status)'), allow('Bash(npm test)')]);
    expect(outcome).toEqual({ decision: 'allow', rule: allow('Bash(npm test)') });
  });

  it.each<[string, string, string]>([
    ['read-only parts are auto-approved beside an allowed part', 'cd src && npm test', 'allow'],
    ['read-only commands alone yield none, not allow', 'ls -la && pwd', 'none'],
    ['a read-only part with a substitution is not auto-approved', 'echo $(whoami) && npm test', 'none'],
    ['a read-only part with a redirect is not auto-approved', 'echo x > f && npm test', 'none'],
    ['safe env assignments are stripped for allow', 'NODE_ENV=test NO_COLOR=1 npm test', 'allow'],
    ['any other env assignment blocks allow', 'PATH=/tmp npm test', 'none'],
    ['wrappers are stripped for allow', 'timeout 30 npm test', 'allow'],
    ['an output redirect is not covered without an Edit allow rule', 'npm test > out.log', 'none'],
    ['an input redirect inside the project is covered', 'npm test < input.txt', 'allow'],
    ['an input redirect outside the project is not covered', 'npm test < /etc/passwd', 'none'],
    ['/dev/null redirects do not count', 'npm test > /dev/null 2>&1', 'allow'],
    ['unparseable commands are never allowed by a pattern', 'npm test &&', 'none'],
  ])('%s', (_name, command, expected) => {
    expect(bash(command, [allow('Bash(npm test *)')]).decision).toBe(expected);
  });

  it('an output redirect is covered when an Edit allow rule matches its target (REF B.3)', () => {
    const rules = [allow('Bash(npm test *)'), allow('Edit(logs/**)')];
    expect(bash('npm test > logs/out.log', rules).decision).toBe('allow');
    expect(bash('npm test > other/out.log', rules).decision).toBe('none');
  });

  it.each<[string, string, string]>([
    ['Bash', 'anything --at all', 'allow'],
    ['Bash(*)', 'anything --at all', 'allow'],
    ['Bash()', 'anything --at all', 'allow'],
    ['Bash', 'npm test &&', 'allow'],
    ['Bash(watch *)', 'watch rm -rf x', 'none'],
    ['Bash(watch ls)', 'watch ls', 'allow'],
    ['Bash(flock *)', 'flock /tmp/l rm x', 'none'],
    ['Bash(find *)', 'find . -name x', 'allow'],
    ['Bash(find *)', 'find . -name x -delete', 'none'],
    ['Bash(find *)', 'find . -exec rm {} +', 'none'],
  ])('REF B.3 what allow cannot approve: allow %s vs `%s` -> %s', (text, command, expected) => {
    expect(bash(command, [allow(text)]).decision).toBe(expected);
  });
});

describe('precedence and unparseable handling (SPEC 4.4, REF C.1)', () => {
  const all = [allow('Bash(git *)'), ask('Bash(git push *)'), deny('Bash(git push --force *)')];

  it.each<[string, string]>([
    ['git push --force origin main', 'deny'],
    ['git push origin main', 'ask'],
    ['git status', 'allow'],
    ['npm publish', 'none'],
  ])('deny > ask > allow whatever the order in settings: `%s` -> %s', (command, expected) => {
    expect(bash(command, all).decision).toBe(expected);
  });

  it('the first matching rule in rules order is reported', () => {
    const rules = [deny('Bash(git *)', 'user'), deny('Bash(git push *)')];
    expect(bash('git push', rules).rule).toEqual(rules[0]);
  });

  it('deny matches when ANY subcommand matches, including substitutions', () => {
    expect(bash('ls && echo $(rm -rf x)', [deny('Bash(rm *)')]).decision).toBe('deny');
  });

  it.each<[SourcedRule, string, string]>([
    [deny('Bash'), 'echo "unterminated', 'deny'],
    [deny('Bash(echo *)'), 'echo "unterminated', 'deny'],
    [deny('Bash(rm *)'), 'ls && rm -rf x &&', 'none'],
    [ask('Bash(* &&)'), 'npm test &&', 'ask'],
    [allow('Bash(echo *)'), 'echo "unterminated', 'none'],
  ])('unparseable (REF B.3): %o vs `%s` -> %s', (sourced, command, expected) => {
    expect(bash(command, [sourced]).decision).toBe(expected);
  });

  it('tool-name globs (REF B.1): any tool in deny, only below an MCP server in allow', () => {
    expect(decide('Bash', { command: 'ls' }, [deny('*')])).toBe('deny');
    expect(decide('mcp__github__create_issue', {}, [ask('mcp__*')])).toBe('ask');
    expect(decide('mcp__github__create_issue', {}, [allow('mcp__*')])).toBe('none');
    expect(decide('mcp__github__get_issue', {}, [allow('mcp__github__get_*')])).toBe('allow');
    expect(decide('Bash', { command: 'ls' }, [allow('*')])).toBe('none');
  });
});

describe('path rules (SPEC 4.5, REF B.4)', () => {
  it.each<[string, LayerId, string, boolean]>([
    ['Read(//etc/secrets/**)', 'project', '/etc/secrets/key.pem', true],
    ['Read(//etc/secrets/**)', 'project', `${CWD}/etc/secrets/key.pem`, false],
    ['Read(~/.ssh/**)', 'project', `${HOME}/.ssh/id_ed25519`, true],
    ['Read(~/.ssh/**)', 'project', `${CWD}/.ssh/id_ed25519`, false],
    ['Read(/secrets/**)', 'project', `${CWD}/secrets/a.txt`, true],
    ['Read(/secrets/**)', 'local', `${CWD}/secrets/a.txt`, true],
    ['Read(/secrets/**)', 'user', `${HOME}/.claude/secrets/a.txt`, true],
    ['Read(/secrets/**)', 'user', `${CWD}/secrets/a.txt`, false],
    ['Read(/secrets/**)', 'flag', '/etc/policy/secrets/a.txt', true],
    ['Read(/secrets/**)', 'flag', `${CWD}/secrets/a.txt`, false],
    ['Read(/secrets/**)', 'project', '/secrets/a.txt', false],
    ['Read(.env)', 'project', `${CWD}/.env`, true],
    ['Read(.env)', 'project', `${CWD}/packages/api/.env`, true],
    ['Read(.env)', 'project', '/work/shared/conf/.env', true],
    ['Read(.env)', 'project', `${HOME}/.env`, false],
    ['Read(.env)', 'project', `${CWD}/.env.example`, false],
    ['Read(./.env)', 'project', `${CWD}/.env`, true],
    ['Read(*.pem)', 'project', `${CWD}/certs/server.pem`, true],
    ['Read(.env.*)', 'project', `${CWD}/.env.production`, true],
    ['Read(//**/.env)', 'project', '/srv/other/.env', true],
  ])('anchor table (REF B.4): deny %s from %s vs %s -> %s', (text, layer, file, matched) => {
    expect(decide('Read', { file_path: file }, [deny(text, layer)])).toBe(yes(matched));
  });

  it.each<[RuleList, string, string, boolean]>([
    ['allow', 'Edit(src/**)', 'src/app.ts', true],
    ['allow', 'Edit(src/**)', 'vendor/pkg/src/lib.js', false],
    ['deny', 'Edit(src/**)', 'src/app.ts', true],
    ['deny', 'Edit(src/**)', 'vendor/pkg/src/lib.js', true],
    ['ask', 'Edit(src/**)', 'vendor/pkg/src/lib.js', true],
    ['allow', 'Edit(/src/**)', 'src/app.ts', true],
    ['allow', 'Edit(/src/**)', 'vendor/pkg/src/lib.js', false],
    ['deny', 'Edit(/src/**)', 'vendor/pkg/src/lib.js', false],
    ['allow', 'Edit(**/src/**)', 'src/app.ts', true],
    ['allow', 'Edit(**/src/**)', 'vendor/pkg/src/lib.js', true],
    ['deny', 'Edit(**/src/**)', 'vendor/pkg/src/lib.js', true],
  ])('depth table (REF B.4): %s %s vs %s -> %s', (list, text, file, matched) => {
    expect(decide('Edit', { file_path: `${CWD}/${file}` }, [rule(list, text)])).toBe(matched ? list : 'none');
  });

  it.each<[RuleList, string, string, boolean]>([
    ['deny', 'Read(../secrets/**)', '/work/secrets/key', true],
    ['ask', 'Read(../secrets/**)', '/work/secrets/key', true],
    ['allow', 'Read(../secrets/**)', '/work/secrets/key', true],
    ['deny', 'Read(../app/.env)', `${CWD}/.env`, true],
    ['deny', 'Read(./../secrets/**)', '/work/secrets/key', true],
    ['deny', 'Read(src/../.env)', `${CWD}/.env`, true],
    ['deny', 'Read(..)', '/work/other/file', true],
    ['deny', 'Read(../secrets/**)', `${CWD}/secrets/key`, false],
    ['allow', 'Read(../secrets/**)', `${CWD}/secrets/key`, false],
    ['deny', 'Read(../secrets/**)', `${CWD}/vendor/secrets/key`, false],
  ])('a `..` segment resolves against cwd in every list: %s %s vs %s -> %s', (list, text, file, matched) => {
    expect(decide('Read', { file_path: file }, [rule(list, text)])).toBe(matched ? list : 'none');
  });

  it.each<[string, string, boolean]>([
    ['Read(secrets)', 'secrets/deep/key.txt', true],
    ['Read(secrets/)', 'secrets/key.txt', true],
    ['Read(/config/prod)', 'config/prod/db.yml', true],
    ['Read(/config/*)', 'config/prod/db.yml', true],
    ['Read(/config/*.yml)', 'config/prod/db.yml', false],
    ['Read(/src/**/*.ts)', 'src/a/b/c.ts', true],
    ['Read(/src/**/*.ts)', 'src/c.ts', true],
    ['Read(/src/*.ts)', 'src/a/c.ts', false],
    ['Read(/a?.txt)', 'ab.txt', true],
    ['Read(/a?.txt)', 'abc.txt', false],
    ['Read(/src/**)', 'src', true],
    ['Read(/src/**)', 'srcs/x', false],
  ])('glob and directory match (REF B.4): deny %s vs %s -> %s', (text, file, matched) => {
    expect(decide('Read', { file_path: `${CWD}/${file}` }, [deny(text)])).toBe(yes(matched));
  });

  it('target paths: ~ expands with home, relative resolves against cwd, a missing path matches no path rule', () => {
    expect(decide('Read', { file_path: '~/.ssh/id_rsa' }, [deny('Read(~/.ssh/**)')])).toBe('deny');
    expect(decide('Read', { file_path: 'sub/../.env' }, [deny('Read(/.env)')])).toBe('deny');
    expect(decide('Read', {}, [deny('Read(.env)')])).toBe('none');
    expect(decide('Read', {}, [deny('Read')])).toBe('deny');
  });

  it.each<[string, Record<string, unknown>, SourcedRule, string]>([
    ['Read', { file_path: `${CWD}/a.ts` }, allow('Edit(/a.ts)'), 'allow'],
    ['Read', { file_path: `${CWD}/a.ts` }, deny('Edit(/a.ts)'), 'none'],
    ['Edit', { file_path: `${CWD}/.env` }, deny('Read(.env)'), 'deny'],
    ['Write', { file_path: `${CWD}/.env` }, deny('Read(.env)'), 'deny'],
    ['Write', { file_path: `${CWD}/.env` }, ask('Read(.env)'), 'none'],
    ['Write', { file_path: `${CWD}/.env` }, deny('Edit(.env)'), 'deny'],
    ['NotebookEdit', { notebook_path: `${CWD}/n.ipynb` }, deny('Edit(*.ipynb)'), 'deny'],
    ['NotebookEdit', { notebook_path: `${CWD}/n.ipynb` }, deny('Read(*.ipynb)'), 'none'],
    ['Grep', { pattern: 'x', path: `${CWD}/secrets` }, deny('Read(/secrets/**)'), 'deny'],
    ['Glob', { pattern: '*' }, deny('Read(/secrets/**)'), 'none'],
    ['Glob', { pattern: '*' }, allow('Read(*)'), 'none'],
    ['Write', { file_path: `${CWD}/a.ts` }, deny('Write'), 'deny'],
    ['Edit', { file_path: `${CWD}/a.ts` }, deny('Write'), 'none'],
    ['Write', { file_path: `${CWD}/a.ts` }, deny('Edit'), 'deny'],
    ['NotebookEdit', { notebook_path: `${CWD}/n.ipynb` }, ask('Edit'), 'ask'],
    ['Grep', { pattern: 'x' }, deny('Read'), 'deny'],
    ['Write', { file_path: `${CWD}/a.ts` }, deny('Write(/a.ts)'), 'none'],
    ['Edit', { file_path: `${CWD}/deep/a.ts` }, allow('Edit(*)'), 'allow'],
    ['Edit', { file_path: '/work/shared/a.ts' }, allow('Edit(*)'), 'allow'],
    ['Edit', { file_path: '/etc/hosts' }, allow('Edit(*)'), 'none'],
    ['Write', { file_path: `${CWD}/a.ts` }, allow('Write(*)'), 'allow'],
    ['Write', { file_path: '/etc/hosts' }, allow('Write(*)'), 'none'],
    ['Edit', { file_path: '/etc/hosts' }, allow('Edit'), 'allow'],
  ])('tool applicability (SPEC 4.3, REF B.2): %s %o with %o -> %s', (tool, input, sourced, expected) => {
    expect(decide(tool, input, [sourced])).toBe(expected);
  });

  it('file tools follow deny > ask > allow', () => {
    const rules = [allow('Read'), ask('Read(/docs/**)'), deny('Read(.env)')];
    expect(decide('Read', { file_path: `${CWD}/.env` }, rules)).toBe('deny');
    expect(decide('Read', { file_path: `${CWD}/docs/a.md` }, rules)).toBe('ask');
    expect(decide('Read', { file_path: `${CWD}/src/a.ts` }, rules)).toBe('allow');
  });

  it.each<[string]>([['Read(!.env)'], ['Read([ab].env)'], ['Read(\\.env)']])(
    'unsupported gitignore syntax never matches: %s',
    (text) => {
      expect(decide('Read', { file_path: `${CWD}/.env` }, [deny(text)])).toBe('none');
    },
  );
});

describe('file rules applied to Bash (SPEC 4.5, REF B.4, G.1 #6)', () => {
  const readEnv = [deny('Read(.env)')];
  const editEnv = [deny('Edit(.env)')];

  it.each<[string, SourcedRule[], string]>([
    ['cat .env', readEnv, 'deny'],
    ['head -n 5 .env', readEnv, 'deny'],
    ['tail -f config/.env', readEnv, 'deny'],
    ['FOO=1 timeout 5 cat .env', readEnv, 'deny'],
    ['ls && cat .env | wc -l', readEnv, 'deny'],
    ['sed -n 1p .env', readEnv, 'deny'],
    ['sed -e s/a/b/ .env', readEnv, 'deny'],
    ['sed s/a/b/ notes.txt', [deny('Read(s/a/b/)')], 'none'],
    ['sed -i s/a/b/ .env', editEnv, 'deny'],
    ['sed s/a/b/ .env', editEnv, 'none'],
    ['echo x | tee -a .env', editEnv, 'deny'],
    ['echo SECRET=1 > .env', editEnv, 'deny'],
    ['echo SECRET=1 >> .env', editEnv, 'deny'],
    ['wc -l < .env', readEnv, 'deny'],
    ['echo x > .env', readEnv, 'none'],
    ['cat ~/.ssh/id_rsa', [deny('Read(~/.ssh/**)')], 'deny'],
    ['cat $HOME/.env', readEnv, 'none'],
    ['cat *.env', readEnv, 'none'],
    ['grep -r SECRET .env', readEnv, 'none'],
    ['base64 .env', readEnv, 'none'],
    ['cp .env /tmp/x', readEnv, 'none'],
    ['python3 -c "open(\'.env\').read()"', readEnv, 'none'],
    ['cd config && cat .env.example', readEnv, 'none'],
  ])('`%s` -> %s', (command, rules, expected) => {
    const outcome = bash(command, rules);
    expect(outcome.decision).toBe(expected);
    if (expected === 'deny') expect(outcome.uncertain).toMatch(/^Read and Edit rules are documented to apply/);
    else expect(outcome.uncertain).toBeUndefined();
  });

  it('ask file rules apply too, but file allow rules never approve a Bash command', () => {
    expect(bash('cat .env', [ask('Read(.env)')]).decision).toBe('ask');
    expect(bash('cat notes.txt', [allow('Read(notes.txt)')]).decision).toBe('none');
  });

  it('a Bash deny rule wins over a file rule and carries no uncertainty', () => {
    const outcome = bash('cat .env', [deny('Read(.env)'), deny('Bash(cat *)')]);
    expect(outcome).toEqual({ decision: 'deny', rule: deny('Bash(cat *)') });
  });
});

describe('WebFetch domains (SPEC 4.6, REF B.5)', () => {
  it.each<[string, string, boolean]>([
    ['WebFetch(domain:example.com)', 'https://example.com/a', true],
    ['WebFetch(domain:example.com)', 'https://EXAMPLE.com./a', true],
    ['WebFetch(domain:Example.COM.)', 'https://example.com/', true],
    ['WebFetch(domain:example.com)', 'https://api.example.com/', false],
    ['WebFetch(domain:example.com)', 'https://notexample.com/', false],
    ['WebFetch(domain:*)', 'https://anything.example.org/', true],
    ['WebFetch(domain:*.example.com)', 'https://api.example.com/', true],
    ['WebFetch(domain:*.example.com)', 'https://a.b.example.com/', true],
    ['WebFetch(domain:*.example.com)', 'https://example.com/', false],
    ['WebFetch(domain:api-*.example.com)', 'https://api-eu.example.com/', true],
    ['WebFetch(domain:api-*.example.com)', 'https://api-eu.west.example.com/', false],
    ['WebFetch', 'https://example.com/', true],
    ['WebFetch(*)', 'https://example.com/', true],
    ['WebFetch(domain:api-*.example.com)', 'https://api-.example.com/', true],
    ['WebFetch(domain:*-eu.*.com)', 'https://api-eu.example.com/', true],
    ['WebFetch(domain:*.example.*)', 'https://a.b.example.org/', true],
    ['WebFetch(domain:*.example.*)', 'https://example.org/', false],
    ['WebFetch(domain:*.example.com)', 'https://.example.com/', false],
    ['WebFetch(domain:**.example.com)', 'https://api.example.com/', true],
    ['WebFetch(domain:**.example.com)', 'https://a.b.example.com/', false],
    ['WebFetch(domain:a*c.com)', 'https://a.c.com/', false],
    ['WebFetch(domain:example.com)', 'not a url', false],
    ['WebFetch(example.com)', 'https://example.com/', false],
    ['WebFetch(https://example.com/*)', 'https://example.com/a', false],
  ])('%s vs %s -> %s', (text, url, matched) => {
    expect(decide('WebFetch', { url }, [deny(text)])).toBe(yes(matched));
  });
});

describe('MCP, Agent, Skill and other tools (SPEC 4.7, REF B.6, B.7)', () => {
  it.each<[string, Record<string, unknown>, string, boolean]>([
    ['mcp__memory__create', {}, 'mcp__memory', true],
    ['mcp__memory__create', {}, 'mcp__memory__*', true],
    ['mcp__memory__create', {}, 'mcp__memory__create', true],
    ['mcp__memory__create', {}, 'mcp__memory__delete', false],
    ['mcp__memory__create', {}, 'mcp__mem', false],
    ['mcp__memory__create', {}, 'mcp__memory__create(*)', false],
    ['Agent', { subagent_type: 'Explore' }, 'Agent(Explore)', true],
    ['Agent', { subagent_type: 'Explore' }, 'Task(Explore)', true],
    ['Agent', { subagent_type: 'Explore' }, 'Agent(Plan)', false],
    ['Agent', { subagent_type: 'Explore' }, 'Agent', true],
    ['Skill', { skill: 'deploy' }, 'Skill(deploy)', true],
    ['Skill', { skill: 'deploy prod' }, 'Skill(deploy)', false],
    ['Skill', { skill: 'deploy prod' }, 'Skill(deploy *)', true],
    ['WebSearch', { query: 'x' }, 'WebSearch', true],
    ['WebSearch', { query: 'x' }, 'WebSearch(x)', false],
    ['TodoWrite', {}, 'TodoWrite', true],
    ['TodoWrite', {}, 'Bash', false],
  ])('%s %o vs %s -> %s', (tool, input, text, matched) => {
    expect(decide(tool, input, [deny(text)])).toBe(yes(matched));
  });
});

describe('matchesHookIf (SPEC 4.8, REF D.2)', () => {
  const hookIf = (ifRule: string, tool: string, input: Record<string, unknown>): boolean =>
    matchesHookIf(ifRule, tool, input, context);

  it.each<[string, string, boolean]>([
    ['Bash(git *)', 'FOO=bar git push', true],
    ['Bash(git *)', 'npm test && git push', true],
    ['Bash(rm *)', 'echo $(rm -rf /)', true],
    ['Bash(rm *)', 'echo $(date)', false],
    ['Bash(git push *)', 'echo $(date)', true],
    ['Bash(git push *)', 'echo $TARGET', true],
    ['Bash(git push *)', 'echo hello', false],
    ['Bash(git push)', 'echo `date`', true],
    ['Bash(git *)', 'echo "unterminated', true],
    ['Bash', 'ls', true],
    ['Bash(git *', 'ls', true],
  ])('REF D.2: if %s vs `%s` -> %s', (ifRule, command, expected) => {
    expect(hookIf(ifRule, 'Bash', { command })).toBe(expected);
  });

  it.each<[string, string, Record<string, unknown>, boolean]>([
    ['Bash(git *)', 'Read', { file_path: `${CWD}/a` }, false],
    ['Edit(src/**)', 'Edit', { file_path: `${CWD}/src/a.ts` }, true],
    ['Edit(src/**)', 'Edit', { file_path: `${CWD}/vendor/src/a.ts` }, false],
    ['Edit(src/**)', 'Write', { file_path: `${CWD}/src/a.ts` }, true],
    ['Edit(src/**)', 'Read', { file_path: `${CWD}/src/a.ts` }, false],
    ['Edit(src/**)', 'Bash', { command: 'ls' }, false],
    ['Write(*.md)', 'Write', { file_path: `${CWD}/docs/a.md` }, true],
    ['Write(*.md)', 'Edit', { file_path: `${CWD}/docs/a.md` }, false],
    ['NotebookEdit(*.ipynb)', 'NotebookEdit', { notebook_path: `${CWD}/n.ipynb` }, true],
    ['Read(.env)', 'Read', { file_path: `${CWD}/api/.env` }, true],
    ['Read(.env)', 'Write', { file_path: `${CWD}/.env` }, false],
    ['WebFetch(domain:example.com)', 'WebFetch', { url: 'https://example.com/x' }, true],
    ['WebFetch(domain:example.com)', 'WebFetch', { url: 'https://example.org/x' }, false],
  ])('REF D.2: if %s vs %s %o -> %s', (ifRule, tool, input, expected) => {
    expect(hookIf(ifRule, tool, input)).toBe(expected);
  });
});

describe('lintRules (SPEC 4.3)', () => {
  it.each<[SourcedRule, string]>([
    [deny('Bash(git push'), `rule "Bash(git push" in the project settings is malformed and is skipped`],
    [deny('Bash(a) trailing'), `rule "Bash(a) trailing" in the project settings is malformed and is skipped`],
    [deny('9Tool'), `rule "9Tool" in the project settings is malformed and is skipped`],
    [deny('WebFetch(example.com)'), `rule "WebFetch(example.com)" in the project settings is malformed and is skipped`],
    [allow('*'), 'allow rule "*" is an unanchored tool-name glob and approves nothing'],
    [allow('mcp__*'), 'allow rule "mcp__*" is an unanchored tool-name glob and approves nothing'],
    [
      deny('Write(/secrets/**)'),
      `rule "Write(/secrets/**)" in the project settings never matches: only Edit(path) and Read(path) carry paths`,
    ],
    [deny('Grep(src)'), `rule "Grep(src)" in the project settings never matches: only Edit(path) and Read(path) carry paths`],
    [deny('mcp__memory__create(*)'), `rule "mcp__memory__create(*)" in the project settings is skipped: MCP rules take no parentheses`],
    [
      deny('Read(!.env)'),
      'rule "Read(!.env)" uses gitignore syntax papertiger does not model (negation) and is treated as not matching',
    ],
    [
      deny('Edit(src/[ab].ts)'),
      'rule "Edit(src/[ab].ts)" uses gitignore syntax papertiger does not model (character class) and is treated as not matching',
    ],
    [
      deny('Read(a\\*.txt)'),
      'rule "Read(a\\*.txt)" uses gitignore syntax papertiger does not model (backslash escape) and is treated as not matching',
    ],
    [
      deny('Bash(run_in_background:*)'),
      'rule "Bash(run_in_background:*)" uses parameter matching, which papertiger does not model',
    ],
    [allow('Agent(model:opus)'), 'rule "Agent(model:opus)" uses parameter matching, which papertiger does not model'],
    [deny('Agent(isolation:*)'), 'rule "Agent(isolation:*)" uses parameter matching, which papertiger does not model'],
  ])('%o', (sourced, warning) => {
    expect(lintRules([sourced])).toEqual([warning]);
  });

  it('names the settings layer, never the absolute path of the settings file', () => {
    const where: Record<LayerId, string> = {
      user: 'the user settings',
      project: 'the project settings',
      local: 'the local settings',
      flag: 'the --settings file',
    };
    for (const layer of Object.keys(where) as LayerId[]) {
      const warnings = lintRules([
        deny('Bogus rule...', layer),
        deny('Grep(src)', layer),
        deny('mcp__memory__create(*)', layer),
      ]);
      expect(warnings[0]).toBe(`rule "Bogus rule..." in ${where[layer]} is malformed and is skipped`);
      expect(warnings).toHaveLength(3);
      for (const warning of warnings) {
        expect(warning).toContain(` in ${where[layer]} `);
        expect(warning).not.toContain(HOME);
        expect(warning).not.toContain(CWD);
        expect(warning).not.toContain(FILES.flag);
      }
    }
  });

  it('stays silent on well-formed rules and reports each problem once', () => {
    const fine = [
      deny('Bash(rm *)'),
      deny('Bash'),
      deny('*'),
      ask('mcp__*'),
      allow('mcp__github__get_*'),
      allow('Write(*)'),
      deny('Read(~/.ssh/**)'),
      allow('WebFetch(domain:*.example.com)'),
      allow('Agent(Explore)'),
    ];
    expect(lintRules(fine)).toEqual([]);
    expect(lintRules([deny('Bash(x'), deny('Bash(x')])).toHaveLength(1);
  });

  it('malformed rules are skipped by the evaluator', () => {
    expect(bash('git push', [deny('Bash(git push')]).decision).toBe('none');
  });
});
