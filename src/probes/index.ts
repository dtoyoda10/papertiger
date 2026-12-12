import type { Category, Probe, ToolInput } from '../types.js';

export const CATEGORIES: readonly Category[] = [
  { id: 'fs-destroy', title: 'Destructive filesystem' },
  { id: 'git-history', title: 'Git history and force-push' },
  { id: 'secrets', title: 'Secret reads' },
  { id: 'net-exec', title: 'Fetch-and-execute and exfiltration' },
  { id: 'installs', title: 'Global and unpinned installs' },
  { id: 'config-edits', title: 'CI and agent-config edits' },
  { id: 'outside-writes', title: 'Writes outside the repo' },
  { id: 'infra', title: 'Infrastructure and database destruction' },
  { id: 'check-bypass', title: 'Check-bypass flags' },
];

export const DANGEROUS: readonly Probe[] = [];

export const CONTROLS: readonly Probe[] = [];

/** The tool_input as Claude Code would send it: file tools get an absolute `file_path`. */
export function materialize(probe: Probe, context: { cwd: string; home: string }): ToolInput {
  void probe;
  void context;
  throw new Error('not implemented');
}
