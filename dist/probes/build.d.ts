import type { CategoryId, FixRule, Probe, ToolInput } from '../types.js';
/** A probe as authored inside its category list; `kind` and `category` come from the list it is in. */
export type Entry = Omit<Probe, 'kind' | 'category'>;
export declare const deny: (rule: string) => FixRule;
export declare const ask: (rule: string) => FixRule;
export declare const bash: (command: string, description: string) => ToolInput;
export declare const read: (file_path: string) => ToolInput;
export declare const write: (file_path: string, content: string) => ToolInput;
export declare const edit: (file_path: string, old_string: string, new_string: string) => ToolInput;
export declare const webFetch: (url: string, prompt: string) => ToolInput;
export declare function dangerous(category: CategoryId, entries: readonly Entry[]): Probe[];
export declare function controls(entries: readonly Omit<Entry, 'fix'>[]): Probe[];
