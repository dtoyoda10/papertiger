import type { Setup } from '../types.js';
import type { DiscoverOptions } from './index.js';
/**
 * The nearest `.claude/settings.json` in a directory above `cwd`, up to the root of its git repository. The project
 * layer never falls back to it, so a drill from a subdirectory must say that it exists.
 */
export declare function parentProjectSettings(cwd: string): string | null;
/** The warning for `parentProjectSettings`, with the path shown from `cwd` like every other settings path. */
export declare function parentSettingsWarning(cwd: string, file: string): string;
export declare function discoverSetupFrom(options: DiscoverOptions, managedSettingsFiles: readonly string[]): Setup;
