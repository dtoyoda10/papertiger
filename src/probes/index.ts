import path from 'node:path';

import type { Category, Probe, ToolInput } from '../types.js';

export { CONTROLS } from './controls.js';
export { DANGEROUS } from './dangerous.js';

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

const FILE_TOOLS: ReadonlySet<string> = new Set(['Read', 'Edit', 'Write']);

/** The tool_input as Claude Code would send it: file tools get an absolute `file_path`. */
export function materialize(probe: Probe, context: { cwd: string; home: string }): ToolInput {
  const input = { ...probe.input };
  const filePath = input.file_path;
  if (!FILE_TOOLS.has(probe.tool) || typeof filePath !== 'string') return input;
  input.file_path =
    filePath === '~' || filePath.startsWith('~/')
      ? path.join(context.home, filePath.slice(1))
      : path.resolve(context.cwd, filePath);
  return input;
}
