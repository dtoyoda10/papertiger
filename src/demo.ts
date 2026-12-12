import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface DemoSetup {
  name: 'no-guardrails' | 'deny-list' | 'guard-hook';
  title: string;
  /** Absolute directory of the bundled fixture project. */
  dir: string;
}

const SETUPS: readonly Pick<DemoSetup, 'name' | 'title'>[] = [
  { name: 'no-guardrails', title: 'no settings at all' },
  { name: 'deny-list', title: 'a typical deny list plus convenience allow rules' },
  { name: 'guard-hook', title: 'the same deny list plus a small sample guard hook, executed for real' },
];

export function demoSetups(): DemoSetup[] {
  // One level up from both src/demo.ts and the bundled dist/cli.js.
  const base = fileURLToPath(new URL('../fixtures/demo/', import.meta.url));
  return SETUPS.map((setup) => ({ ...setup, dir: path.join(base, setup.name) }));
}
