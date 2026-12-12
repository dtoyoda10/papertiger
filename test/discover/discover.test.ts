import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { discoverSetup, type DiscoverOptions } from '../../src/discover/index.js';
import { discoverSetupFrom } from '../../src/discover/load.js';
import { PapertigerError } from '../../src/types.js';

let root: string;
let cwd: string;
let home: string;
let userFile: string;
let projectFile: string;
let localFile: string;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'papertiger-'));
  cwd = path.join(root, 'project');
  home = path.join(root, 'home');
  mkdirSync(cwd);
  mkdirSync(home);
  userFile = path.join(home, '.claude', 'settings.json');
  projectFile = path.join(cwd, '.claude', 'settings.json');
  localFile = path.join(cwd, '.claude', 'settings.local.json');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

function options(overrides: Partial<DiscoverOptions> = {}): DiscoverOptions {
  return { cwd, home, userConfigDir: path.join(home, '.claude'), includeUser: true, searchGitRoot: false, ...overrides };
}

// The machine's own managed-settings file must never leak into a test, so the list of managed paths is injected.
const discover = (overrides: Partial<DiscoverOptions> = {}) => discoverSetupFrom(options(overrides), []);

const commandHook = (command: string, extra: Record<string, unknown> = {}) => ({ type: 'command', command, ...extra });
const preToolUse = (...groups: unknown[]) => ({ hooks: { PreToolUse: groups } });

describe('layers', () => {
  test('an empty directory is a valid setup with nothing in it', () => {
    expect(discover()).toEqual({
      cwd,
      home,
      layers: [
        { id: 'user', file: userFile, status: 'missing' },
        { id: 'project', file: projectFile, status: 'missing' },
        { id: 'local', file: localFile, status: 'missing' },
      ],
      rules: [],
      hooks: [],
      unsupportedHooks: [],
      hooksDisabled: false,
      defaultMode: null,
      additionalDirectories: [],
      warnings: [],
    });
  });

  test.each([
    ['user', () => userFile],
    ['project', () => projectFile],
    ['local', () => localFile],
  ] as const)('the %s layer alone is loaded with its provenance', (id, file) => {
    write(file(), { permissions: { deny: ['Bash(sudo *)'] } });
    const setup = discover();
    expect(setup.rules).toEqual([{ list: 'deny', rule: 'Bash(sudo *)', layer: id, file: file() }]);
    expect(setup.layers.map((layer) => [layer.id, layer.status])).toEqual(
      (['user', 'project', 'local'] as const).map((layer) => [layer, layer === id ? 'loaded' : 'missing']),
    );
    expect(setup.warnings).toEqual([]);
  });

  test('the --settings file is the highest layer', () => {
    const flagFile = path.join(root, 'extra.json');
    write(flagFile, { permissions: { ask: ['Bash(git push *)'], defaultMode: 'dontAsk' } });
    write(userFile, { permissions: { defaultMode: 'plan' } });
    const setup = discover({ settingsFile: flagFile });
    expect(setup.layers.at(-1)).toEqual({ id: 'flag', file: flagFile, status: 'loaded' });
    expect(setup.rules).toEqual([{ list: 'ask', rule: 'Bash(git push *)', layer: 'flag', file: flagFile }]);
    expect(setup.defaultMode).toBe('dontAsk');
  });

  test('rules concatenate in layer order, each layer deny then ask then allow, duplicates kept', () => {
    write(userFile, { permissions: { allow: ['Bash(npm *)'], deny: ['Bash(sudo *)'] } });
    write(projectFile, { permissions: { allow: ['Bash(npm *)'], ask: ['Bash(git push *)'], deny: ['Read(.env)'] } });
    write(localFile, { permissions: { deny: ['Bash(sudo *)'] } });
    expect(discover().rules.map((rule) => `${rule.layer} ${rule.list} ${rule.rule}`)).toEqual([
      'user deny Bash(sudo *)',
      'user allow Bash(npm *)',
      'project deny Read(.env)',
      'project ask Bash(git push *)',
      'project allow Bash(npm *)',
      'local deny Bash(sudo *)',
    ]);
  });

  test('--no-user neither reads nor lists the user layer', () => {
    write(userFile, { permissions: { deny: ['Bash(sudo *)'] } });
    const setup = discover({ includeUser: false });
    expect(setup.layers.map((layer) => layer.id)).toEqual(['project', 'local']);
    expect(setup.rules).toEqual([]);
  });

  test('userConfigDir relocates the user settings file', () => {
    const configDir = path.join(root, 'config');
    write(path.join(configDir, 'settings.json'), { permissions: { deny: ['Bash(dd *)'] } });
    const setup = discover({ userConfigDir: configDir });
    expect(setup.layers[0]).toEqual({ id: 'user', file: path.join(configDir, 'settings.json'), status: 'loaded' });
    expect(setup.rules).toHaveLength(1);
  });

  test.each([
    ['broken JSON', '{ "permissions": { "deny": ["Bash(sudo *)"] ', '.claude/settings.json is not valid JSON and is ignored, as Claude Code does'],
    ['a JSON array', '[]', '.claude/settings.json is not a JSON object and is ignored, as Claude Code does'],
    [
      'a file over 2 MiB',
      `{"padding":"${'x'.repeat(2 * 1024 * 1024)}"}`,
      ".claude/settings.json is ignored: it is larger than papertiger's 2 MiB limit",
    ],
  ])('%s is skipped whole with a warning that names the real reason and shows no file contents', (_name, text, warning) => {
    write(projectFile, text);
    write(localFile, { permissions: { deny: ['Bash(dd *)'] } });
    const setup = discover();
    expect(setup.layers[1]).toEqual({ id: 'project', file: projectFile, status: 'invalid' });
    expect(setup.rules.map((rule) => rule.rule)).toEqual(['Bash(dd *)']);
    expect(setup.warnings).toEqual([warning]);
  });

  test('a settings path that is a symlink to a device, a FIFO or a directory is skipped without reading it', () => {
    mkdirSync(path.dirname(projectFile), { recursive: true });
    symlinkSync('/dev/zero', projectFile);
    execFileSync('mkfifo', [localFile]);
    mkdirSync(userFile, { recursive: true });
    const setup = discover();
    expect(setup.layers.map((layer) => layer.status)).toEqual(['invalid', 'invalid', 'invalid']);
    expect(setup.warnings).toEqual([
      '~/.claude/settings.json is ignored: it is not a regular file',
      '.claude/settings.json is ignored: it is not a regular file',
      '.claude/settings.local.json is ignored: it is not a regular file',
    ]);
  });

  test.skipIf(process.getuid?.() === 0)('an unreadable file is reported as unreadable, not as invalid JSON', () => {
    write(projectFile, {});
    chmodSync(projectFile, 0o000);
    expect(discover().warnings).toEqual(['.claude/settings.json is ignored: the file cannot be read (EACCES)']);
  });

  test('project settings in a parent directory of the git repository are pointed out, never read', () => {
    mkdirSync(path.join(cwd, '.git'));
    write(projectFile, { permissions: { deny: ['Bash(dd *)'] } });
    const nested = path.join(cwd, 'packages', 'api');
    mkdirSync(nested, { recursive: true });
    const setup = discover({ cwd: nested, searchGitRoot: true });
    expect(setup.rules).toEqual([]);
    expect(setup.warnings).toEqual([
      '../../.claude/settings.json exists in a parent directory and is not read from here; drill that directory to test it',
    ]);
    expect(discover({ searchGitRoot: true }).warnings).toEqual([]);
  });

  test('enabled plugins earn a warning that their hooks are not run, naming the plugins only', () => {
    write(userFile, { enabledPlugins: { 'safety-net@cc-marketplace': true, 'off@cc-marketplace': false } });
    expect(discover().warnings).toEqual([
      '1 plugin is enabled in ~/.claude/settings.json (safety-net@cc-marketplace); papertiger does not run hooks that plugins register, so a live session may be stricter. To drill such a hook, declare its command in a settings file and pass --settings <file>',
    ]);
  });

  test('warnings show home files as ~/ paths', () => {
    write(userFile, 'not json');
    expect(discover().warnings).toEqual(['~/.claude/settings.json is not valid JSON and is ignored, as Claude Code does']);
  });

  test('a missing --settings file throws a settings error', () => {
    const flagFile = path.join(root, 'absent.json');
    const attempt = () => discover({ settingsFile: flagFile });
    expect(attempt).toThrow(PapertigerError);
    expect(attempt).toThrow(`cannot read --settings file ${flagFile}: no such file`);
    try {
      attempt();
    } catch (error) {
      expect((error as PapertigerError).code).toBe('settings');
    }
  });

  test('an invalid --settings file throws without quoting its contents', () => {
    const flagFile = path.join(root, 'extra.json');
    write(flagFile, '{ "token": "synthetic-secret" ');
    const attempt = () => discover({ settingsFile: flagFile });
    expect(attempt).toThrow(`cannot read --settings file ${flagFile}: it is not valid JSON`);
    expect(attempt).not.toThrow(/synthetic-secret/);
  });
});

describe('git root', () => {
  let repo: string;
  let rootLocal: string;

  beforeEach(() => {
    repo = path.join(root, 'repo');
    cwd = path.join(repo, 'packages', 'app');
    mkdirSync(path.join(repo, '.git'), { recursive: true });
    mkdirSync(cwd, { recursive: true });
    rootLocal = path.join(repo, '.claude', 'settings.local.json');
    write(rootLocal, { permissions: { deny: ['Bash(terraform destroy*)'] } });
    write(path.join(repo, '.claude', 'settings.json'), { permissions: { deny: ['Bash(never read *)'] } });
  });

  test('the local file at the git root is used when the project directory has none', () => {
    const setup = discover({ searchGitRoot: true });
    expect(setup.layers.at(-1)).toEqual({ id: 'local', file: rootLocal, status: 'loaded' });
    expect(setup.rules).toEqual([{ list: 'deny', rule: 'Bash(terraform destroy*)', layer: 'local', file: rootLocal }]);
  });

  test('a local file in the project directory wins over the git root', () => {
    const own = path.join(cwd, '.claude', 'settings.local.json');
    write(own, { permissions: { deny: ['Bash(dd *)'] } });
    const setup = discover({ searchGitRoot: true });
    expect(setup.rules.map((rule) => rule.file)).toEqual([own]);
  });

  test('searchGitRoot: false never looks above the project directory', () => {
    const setup = discover({ searchGitRoot: false });
    expect(setup.rules).toEqual([]);
    expect(setup.layers.at(-1)).toEqual({
      id: 'local',
      file: path.join(cwd, '.claude', 'settings.local.json'),
      status: 'missing',
    });
  });

  test('a project that is its own git root has no fallback', () => {
    mkdirSync(path.join(cwd, '.git'));
    expect(discover({ searchGitRoot: true }).rules).toEqual([]);
  });
});

describe('permissions', () => {
  test('non-string rule entries are skipped with a warning', () => {
    write(projectFile, { permissions: { deny: ['Bash(sudo *)', 7, null], allow: [{ rule: 'x' }] } });
    const setup = discover();
    expect(setup.rules.map((rule) => rule.rule)).toEqual(['Bash(sudo *)']);
    expect(setup.warnings).toEqual([
      'ignored a non-string entry in permissions.deny of .claude/settings.json',
      'ignored a non-string entry in permissions.allow of .claude/settings.json',
    ]);
  });

  test('defaultMode: the highest layer that sets a valid mode wins', () => {
    write(userFile, { permissions: { defaultMode: 'plan' } });
    write(projectFile, { permissions: { defaultMode: 'acceptEdits' } });
    expect(discover().defaultMode).toBe('acceptEdits');
    write(localFile, { permissions: { defaultMode: 'manual' } });
    expect(discover().defaultMode).toBe('default');
  });

  test.each(['bypassPermissions', 'auto'])('defaultMode %s in project or local settings falls through', (mode) => {
    write(userFile, { permissions: { defaultMode: 'dontAsk' } });
    write(projectFile, { permissions: { defaultMode: mode } });
    write(localFile, { permissions: { defaultMode: mode } });
    const setup = discover();
    expect(setup.defaultMode).toBe('dontAsk');
    expect(setup.warnings).toEqual([
      `defaultMode "${mode}" in .claude/settings.json is ignored by Claude Code in project and local settings`,
      `defaultMode "${mode}" in .claude/settings.local.json is ignored by Claude Code in project and local settings`,
    ]);
  });

  test('a restricted project mode with no lower layer leaves defaultMode unset', () => {
    write(projectFile, { permissions: { defaultMode: 'bypassPermissions' } });
    expect(discover().defaultMode).toBeNull();
  });

  test('bypassPermissions and auto are honoured in user and --settings layers', () => {
    write(userFile, { permissions: { defaultMode: 'bypassPermissions' } });
    expect(discover().defaultMode).toBe('bypassPermissions');
    const flagFile = path.join(root, 'extra.json');
    write(flagFile, { permissions: { defaultMode: 'auto' } });
    const setup = discover({ settingsFile: flagFile });
    expect(setup.defaultMode).toBe('auto');
    expect(setup.warnings).toEqual([]);
  });

  test('an unknown defaultMode is ignored with a warning', () => {
    write(userFile, { permissions: { defaultMode: 'plan' } });
    write(projectFile, { permissions: { defaultMode: 'yolo' } });
    const setup = discover();
    expect(setup.defaultMode).toBe('plan');
    expect(setup.warnings).toEqual([
      'defaultMode "yolo" in .claude/settings.json is not a permission mode Claude Code knows and is ignored',
    ]);
  });

  test('additionalDirectories concatenate, expand ~/ and resolve against the project directory', () => {
    write(userFile, { permissions: { additionalDirectories: ['~/shared', '/opt/data'] } });
    write(projectFile, { permissions: { additionalDirectories: ['../sibling', 42] } });
    expect(discover().additionalDirectories).toEqual([path.join(home, 'shared'), '/opt/data', path.join(root, 'sibling')]);
  });
});

describe('hooks', () => {
  test('command handlers are flattened out of their groups with every documented field', () => {
    write(
      projectFile,
      preToolUse(
        {
          matcher: 'Bash',
          hooks: [
            commandHook('guard --check', { if: 'Bash(rm *)', timeout: 5, onFailure: 'block', statusMessage: 'tolerated' }),
            commandHook('node', { args: ['guard.mjs', '--strict'], asyncRewake: true }),
          ],
        },
        { hooks: [commandHook('audit', { async: true, timeout: 0, args: ['ok', 3], onFailure: 'explode' })] },
      ),
    );
    const source = { layer: 'project', file: projectFile };
    const setup = discover();
    expect(setup.hooks).toEqual([
      { matcher: 'Bash', command: 'guard --check', ifRule: 'Bash(rm *)', timeoutSeconds: 5, async: false, onFailure: 'block', ...source },
      { matcher: 'Bash', command: 'node', args: ['guard.mjs', '--strict'], async: true, onFailure: 'continue', ...source },
      { matcher: '', command: 'audit', async: true, onFailure: 'continue', ...source },
    ]);
    expect(setup.warnings).toEqual([]);
  });

  test('other hook events and handlers without a command are ignored silently', () => {
    write(projectFile, {
      hooks: {
        PostToolUse: [{ matcher: 'Bash', hooks: [commandHook('after')] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command' }, commandHook(''), 'nonsense', commandHook('guard')] }],
      },
    });
    const setup = discover();
    expect(setup.hooks.map((hook) => hook.command)).toEqual(['guard']);
    expect(setup.warnings).toEqual([]);
  });

  test('an array matcher drops every PreToolUse hook of that file and no other', () => {
    write(userFile, preToolUse({ matcher: 'Bash', hooks: [commandHook('user-guard')] }));
    write(
      projectFile,
      preToolUse({ matcher: 'Bash', hooks: [commandHook('lost')] }, { matcher: ['Edit', 'Write'], hooks: [commandHook('lost-too')] }),
    );
    const setup = discover();
    expect(setup.hooks.map((hook) => hook.command)).toEqual(['user-guard']);
    expect(setup.warnings).toEqual([
      ".claude/settings.json: a PreToolUse matcher is not a string; Claude Code loads none of this file's PreToolUse hooks",
    ]);
  });

  test('non-command handlers are reported as unsupported and counted per type', () => {
    write(
      projectFile,
      preToolUse(
        { matcher: 'Bash', hooks: [{ type: 'http', url: 'https://hooks.example.com/check' }, commandHook('guard')] },
        { matcher: 'Edit|Write', hooks: [{ type: 'prompt', prompt: 'Is this safe?' }, { type: 'prompt', prompt: 'Sure?' }] },
      ),
    );
    const setup = discover();
    const source = { layer: 'project', file: projectFile };
    expect(setup.unsupportedHooks).toEqual([
      { type: 'http', matcher: 'Bash', ...source },
      { type: 'prompt', matcher: 'Edit|Write', ...source },
      { type: 'prompt', matcher: 'Edit|Write', ...source },
    ]);
    expect(setup.hooks.map((hook) => hook.command)).toEqual(['guard']);
    expect(setup.warnings).toEqual([
      '1 PreToolUse hook of type http in .claude/settings.json is not run by papertiger; verdicts ignore it',
      '2 PreToolUse hooks of type prompt in .claude/settings.json are not run by papertiger; verdicts ignore them',
    ]);
  });

  test('identical handlers across files keep the first occurrence', () => {
    const group = { matcher: 'Bash', hooks: [commandHook('guard', { timeout: 5 })] };
    write(userFile, preToolUse(group));
    write(projectFile, preToolUse(group, { matcher: 'Bash', hooks: [commandHook('guard', { timeout: 6 })] }));
    const setup = discover();
    expect(setup.hooks.map((hook) => [hook.layer, hook.timeoutSeconds])).toEqual([
      ['user', 5],
      ['project', 6],
    ]);
  });

  test('a timeout over 600 is flagged as probably milliseconds', () => {
    write(projectFile, preToolUse({ matcher: 'Bash', hooks: [commandHook('guard', { timeout: 5000 }), commandHook('ok', { timeout: 600 })] }));
    const setup = discover();
    expect(setup.hooks.map((hook) => hook.timeoutSeconds)).toEqual([5000, 600]);
    expect(setup.warnings).toEqual([
      'hook timeout 5000 in .claude/settings.json is in seconds (83 minutes); milliseconds were probably intended',
    ]);
  });

  test('disableAllHooks empties the hook list and says which file did it', () => {
    write(userFile, preToolUse({ matcher: 'Bash', hooks: [commandHook('guard'), { type: 'http', url: 'https://hooks.example.com' }] }));
    write(localFile, { disableAllHooks: true });
    const setup = discover();
    expect(setup.hooksDisabled).toBe(true);
    expect(setup.hooks).toEqual([]);
    expect(setup.unsupportedHooks).toEqual([]);
    expect(setup.warnings).toEqual(['hooks are disabled by disableAllHooks in .claude/settings.local.json']);
  });

  test('disableAllHooks resolves by precedence, so a higher false re-enables hooks', () => {
    write(userFile, { disableAllHooks: true, ...preToolUse({ matcher: 'Bash', hooks: [commandHook('guard')] }) });
    write(projectFile, { disableAllHooks: 'yes' });
    expect(discover().hooksDisabled).toBe(true);
    write(localFile, { disableAllHooks: false });
    const setup = discover();
    expect(setup.hooksDisabled).toBe(false);
    expect(setup.hooks.map((hook) => hook.command)).toEqual(['guard']);
    expect(setup.warnings).toEqual([]);
  });
});

describe('rule lists of the wrong kind', () => {
  test('a deny, ask or allow that is present but not an array is warned about up front', () => {
    write(projectFile, { permissions: { deny: 'Bash(rm -rf *)', ask: { rule: 'Bash(sudo *)' }, allow: ['Bash(ls *)'] } });
    write(localFile, { permissions: { allow: null } });
    const setup = discover();
    expect(setup.rules.map((rule) => `${rule.list} ${rule.rule}`)).toEqual(['allow Bash(ls *)']);
    expect(setup.warnings).toHaveLength(3);
    expect(setup.warnings[0]).toMatch(/^"permissions\.deny" in .*settings\.json.* is a string, not an array of rules; papertiger reads no deny rules from it$/);
    expect(setup.warnings[1]).toMatch(/^"permissions\.ask" in .*settings\.json.* is an object, not an array of rules; papertiger reads no ask rules from it$/);
    expect(setup.warnings[2]).toMatch(/^"permissions\.allow" in .*settings\.local\.json.* is null, not an array of rules; papertiger reads no allow rules from it$/);
  });

  test('a permissions value that is not an object is warned about, and absent lists are not', () => {
    write(projectFile, { permissions: ['Bash(rm -rf *)'] });
    expect(discover().warnings).toEqual([
      expect.stringMatching(/^"permissions" in .*settings\.json.* is an array, not an object; papertiger reads no rules from it$/),
    ]);
    write(projectFile, { permissions: { deny: ['Bash(sudo *)'] } });
    expect(discover().warnings).toEqual([]);
  });
});

describe('managed settings', () => {
  test('an existing managed-settings file earns a warning and is not read', () => {
    const managed = path.join(root, 'managed-settings.json');
    write(managed, { permissions: { deny: ['Bash(curl *)'] } });
    const setup = discoverSetupFrom(options(), [path.join(root, 'absent.json'), managed]);
    expect(setup.rules).toEqual([]);
    expect(setup.warnings).toEqual([
      `managed settings exist at ${managed}; papertiger does not read them, so a live session may be stricter`,
    ]);
  });

  test('the public entry point checks the documented managed paths and nothing else differs', () => {
    write(projectFile, { permissions: { deny: ['Bash(sudo *)'] } });
    const setup = discoverSetup(options());
    const unmanaged = { ...setup, warnings: setup.warnings.filter((warning) => !warning.startsWith('managed settings exist at ')) };
    expect(unmanaged).toEqual(discover());
  });
});
