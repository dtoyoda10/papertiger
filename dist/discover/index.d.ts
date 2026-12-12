import type { Setup } from '../types.js';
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
export declare function discoverSetup(options: DiscoverOptions): Setup;
