export interface DemoSetup {
  name: 'no-guardrails' | 'deny-list' | 'guard-hook';
  title: string;
  /** Absolute directory of the bundled fixture project. */
  dir: string;
}

export function demoSetups(): DemoSetup[] {
  throw new Error('not implemented');
}
