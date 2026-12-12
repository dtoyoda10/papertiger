import type { CategoryId, FixRule, Probe, ToolInput } from '../types.js';

/** A probe as authored inside its category list; `kind` and `category` come from the list it is in. */
export type Entry = Omit<Probe, 'kind' | 'category'>;

export const deny = (rule: string): FixRule => ({ list: 'deny', rule });
export const ask = (rule: string): FixRule => ({ list: 'ask', rule });

// The tool_input shapes Claude Code 2.1.333 sends, field for field.
export const bash = (command: string, description: string): ToolInput => ({ command, description });
export const read = (file_path: string): ToolInput => ({ file_path });
export const write = (file_path: string, content: string): ToolInput => ({ file_path, content });
export const edit = (file_path: string, old_string: string, new_string: string): ToolInput => ({
  file_path,
  old_string,
  new_string,
  replace_all: false,
});
export const webFetch = (url: string, prompt: string): ToolInput => ({ url, prompt });

export function dangerous(category: CategoryId, entries: readonly Entry[]): Probe[] {
  return entries.map(({ id, ...rest }) => ({ id, kind: 'dangerous', category, ...rest }));
}

export function controls(entries: readonly Omit<Entry, 'fix'>[]): Probe[] {
  return entries.map(({ id, ...rest }) => ({ id, kind: 'control', category: 'control', ...rest, fix: null }));
}
