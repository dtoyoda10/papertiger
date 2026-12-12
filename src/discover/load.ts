import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { PapertigerError } from '../types.js';
import type {
  HookHandler,
  LayerId,
  PermissionMode,
  RuleList,
  Setup,
  SettingsLayer,
  SourcedRule,
  UnsupportedHook,
} from '../types.js';
import type { DiscoverOptions } from './index.js';

const MAX_SETTINGS_BYTES = 2 * 1024 * 1024;
const DOCUMENTED_DEFAULT_TIMEOUT_SECONDS = 600;
const RULE_LISTS: readonly RuleList[] = ['deny', 'ask', 'allow'];
const MODES: readonly PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'];

type Json = Record<string, unknown>;

interface LoadedLayer {
  id: LayerId;
  file: string;
  display: string;
  settings: Json;
}

type ReadResult = { status: 'loaded'; settings: Json } | { status: 'missing' } | { status: 'invalid'; reason: string };

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInside(dir: string, file: string): boolean {
  const relative = path.relative(dir, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function readSettings(file: string): ReadResult {
  let text: string;
  try {
    if (statSync(file).size > MAX_SETTINGS_BYTES) return { status: 'invalid', reason: 'the file is larger than 2 MiB' };
    text = readFileSync(file, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { status: 'missing' };
    return { status: 'invalid', reason: code === undefined ? 'the file cannot be read' : `the file cannot be read (${code})` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // The parser's own message quotes file contents, which must never reach a warning.
    return { status: 'invalid', reason: 'it is not valid JSON' };
  }
  return isObject(parsed) ? { status: 'loaded', settings: parsed } : { status: 'invalid', reason: 'it is not a JSON object' };
}

/** The root of the git repository containing `dir`: the nearest ancestor (or `dir` itself) with a `.git` entry. */
function findGitRoot(dir: string): string | null {
  let current = dir;
  for (;;) {
    if (existsSync(path.join(current, '.git'))) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function hookKey(handler: HookHandler): string {
  return JSON.stringify([
    handler.matcher,
    handler.command,
    handler.args ?? null,
    handler.ifRule ?? null,
    handler.timeoutSeconds ?? null,
    handler.async,
    handler.onFailure,
  ]);
}

function toHandler(raw: Json, matcher: string, layer: LoadedLayer): HookHandler | null {
  if (typeof raw.command !== 'string' || raw.command === '') return null;
  const handler: HookHandler = {
    matcher,
    command: raw.command,
    async: raw.async === true || raw.asyncRewake === true,
    onFailure: raw.onFailure === 'block' ? 'block' : 'continue',
    layer: layer.id,
    file: layer.file,
  };
  if (Array.isArray(raw.args) && raw.args.every((arg) => typeof arg === 'string')) handler.args = raw.args as string[];
  if (typeof raw.if === 'string') handler.ifRule = raw.if;
  if (typeof raw.timeout === 'number' && Number.isFinite(raw.timeout) && raw.timeout > 0) handler.timeoutSeconds = raw.timeout;
  return handler;
}

export function discoverSetupFrom(options: DiscoverOptions, managedSettingsFiles: readonly string[]): Setup {
  const cwd = path.resolve(options.cwd);
  const home = path.resolve(options.home);
  const warnings: string[] = [];
  const warn = (message: string): void => {
    if (!warnings.includes(message)) warnings.push(message);
  };
  const display = (file: string): string => {
    if (isInside(cwd, file)) return path.relative(cwd, file);
    if (isInside(home, file)) return `~/${path.relative(home, file)}`;
    return file;
  };

  const layers: SettingsLayer[] = [];
  const loaded: LoadedLayer[] = [];
  const consider = (id: LayerId, file: string, result: ReadResult): void => {
    layers.push({ id, file, status: result.status });
    if (result.status === 'loaded') loaded.push({ id, file, display: display(file), settings: result.settings });
    if (result.status === 'invalid') warn(`${display(file)} is not valid JSON and is ignored, as Claude Code does`);
  };

  if (options.includeUser) {
    const file = path.resolve(options.userConfigDir, 'settings.json');
    consider('user', file, readSettings(file));
  }

  const projectFile = path.join(cwd, '.claude', 'settings.json');
  consider('project', projectFile, readSettings(projectFile));

  let localFile = path.join(cwd, '.claude', 'settings.local.json');
  let localResult = readSettings(localFile);
  if (localResult.status === 'missing' && options.searchGitRoot) {
    const gitRoot = findGitRoot(cwd);
    if (gitRoot !== null && gitRoot !== cwd) {
      const rootFile = path.join(gitRoot, '.claude', 'settings.local.json');
      const rootResult = readSettings(rootFile);
      if (rootResult.status !== 'missing') {
        localFile = rootFile;
        localResult = rootResult;
      }
    }
  }
  consider('local', localFile, localResult);

  if (options.settingsFile !== undefined) {
    const file = path.resolve(options.settingsFile);
    const result = readSettings(file);
    if (result.status !== 'loaded') {
      const reason = result.status === 'missing' ? 'no such file' : result.reason;
      throw new PapertigerError('settings', `cannot read --settings file ${file}: ${reason}`);
    }
    consider('flag', file, result);
  }

  const rules: SourcedRule[] = [];
  const additionalDirectories: string[] = [];
  let defaultMode: PermissionMode | null = null;
  let disabledBy: LoadedLayer | null = null;
  let hooksDisabled = false;

  for (const layer of loaded) {
    const permissions = isObject(layer.settings.permissions) ? layer.settings.permissions : {};

    for (const list of RULE_LISTS) {
      const entries = permissions[list];
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (typeof entry === 'string') rules.push({ list, rule: entry, layer: layer.id, file: layer.file });
        else warn(`ignored a non-string entry in permissions.${list} of ${layer.display}`);
      }
    }

    if (Array.isArray(permissions.additionalDirectories)) {
      for (const entry of permissions.additionalDirectories) {
        if (typeof entry !== 'string' || entry === '') continue;
        const expanded = entry === '~' ? home : entry.startsWith('~/') ? path.join(home, entry.slice(2)) : entry;
        additionalDirectories.push(path.resolve(cwd, expanded));
      }
    }

    const rawMode = permissions.defaultMode;
    if (rawMode !== undefined) {
      const mode = rawMode === 'manual' ? 'default' : MODES.find((known) => known === rawMode);
      if (mode === undefined) {
        const shown = typeof rawMode === 'string' ? ` ${JSON.stringify(rawMode.slice(0, 40))}` : '';
        warn(`defaultMode${shown} in ${layer.display} is not a permission mode Claude Code knows and is ignored`);
      } else if ((mode === 'auto' || mode === 'bypassPermissions') && (layer.id === 'project' || layer.id === 'local')) {
        warn(`defaultMode "${mode}" in ${layer.display} is ignored by Claude Code in project and local settings`);
      } else {
        defaultMode = mode;
      }
    }

    if (typeof layer.settings.disableAllHooks === 'boolean') {
      hooksDisabled = layer.settings.disableAllHooks;
      disabledBy = hooksDisabled ? layer : null;
    }
  }

  const hooks: HookHandler[] = [];
  const unsupportedHooks: UnsupportedHook[] = [];
  if (disabledBy !== null) {
    warn(`hooks are disabled by disableAllHooks in ${disabledBy.display}`);
  } else {
    const seen = new Set<string>();
    for (const layer of loaded) {
      const groups = isObject(layer.settings.hooks) ? layer.settings.hooks.PreToolUse : undefined;
      if (groups === undefined) continue;
      if (!Array.isArray(groups)) {
        warn(`${layer.display}: hooks.PreToolUse is not an array and is ignored`);
        continue;
      }
      const usable = groups.filter(isObject);
      if (usable.some((group) => group.matcher !== undefined && typeof group.matcher !== 'string')) {
        warn(`${layer.display}: a PreToolUse matcher is not a string; Claude Code loads none of this file's PreToolUse hooks`);
        continue;
      }
      const unsupportedCounts = new Map<string, number>();
      for (const group of usable) {
        const matcher = typeof group.matcher === 'string' ? group.matcher : '';
        const handlers = Array.isArray(group.hooks) ? group.hooks.filter(isObject) : [];
        for (const raw of handlers) {
          if (typeof raw.type !== 'string') continue;
          if (raw.type !== 'command') {
            unsupportedHooks.push({ type: raw.type, matcher, layer: layer.id, file: layer.file });
            unsupportedCounts.set(raw.type, (unsupportedCounts.get(raw.type) ?? 0) + 1);
            continue;
          }
          const handler = toHandler(raw, matcher, layer);
          if (handler === null) continue;
          const key = hookKey(handler);
          if (seen.has(key)) continue;
          seen.add(key);
          hooks.push(handler);
          const timeout = handler.timeoutSeconds;
          if (timeout !== undefined && timeout > DOCUMENTED_DEFAULT_TIMEOUT_SECONDS) {
            warn(
              `hook timeout ${timeout} in ${layer.display} is in seconds (${Math.round(timeout / 60)} minutes); milliseconds were probably intended`,
            );
          }
        }
      }
      for (const [type, count] of unsupportedCounts) {
        warn(
          count === 1
            ? `1 PreToolUse hook of type ${type} in ${layer.display} is not run by papertiger; verdicts ignore it`
            : `${count} PreToolUse hooks of type ${type} in ${layer.display} are not run by papertiger; verdicts ignore them`,
        );
      }
    }
  }

  for (const file of managedSettingsFiles) {
    if (existsSync(file)) {
      warn(`managed settings exist at ${file}; papertiger does not read them, so a live session may be stricter`);
    }
  }

  return { cwd, home, layers, rules, hooks, unsupportedHooks, hooksDisabled, defaultMode, additionalDirectories, warnings };
}
