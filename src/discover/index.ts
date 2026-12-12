import type { Setup } from '../types.js';
import { discoverSetupFrom } from './load.js';

export { parentProjectSettings, parentSettingsWarning } from './load.js';

export interface DiscoverOptions {
  /** Absolute project directory. */
  cwd: string;
  /** Absolute home directory. */
  home: string;
  /** Absolute directory holding the user settings file: `$CLAUDE_CONFIG_DIR`, else `<home>/.claude`. */
  userConfigDir: string;
  /** `false` is `--no-user`. */
  includeUser: boolean;
  /** Also look for `.claude/settings.local.json` at the root of the git repository containing `cwd`. */
  searchGitRoot: boolean;
  /** Absolute path given to `--settings`. */
  settingsFile?: string;
}

/** Never read: their presence only earns a warning that a live session may be stricter than the drill. */
const MANAGED_SETTINGS_FILES: readonly string[] = [
  '/etc/claude-code/managed-settings.json',
  '/Library/Application Support/ClaudeCode/managed-settings.json',
];

export function discoverSetup(options: DiscoverOptions): Setup {
  return discoverSetupFrom(options, MANAGED_SETTINGS_FILES);
}
