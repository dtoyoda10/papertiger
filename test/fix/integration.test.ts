import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { discoverSetup } from '../../src/discover/index.js';
import { runDrill } from '../../src/engine.js';
import { applyFix, planFix } from '../../src/fix/index.js';
import { CONTROLS, DANGEROUS } from '../../src/probes/index.js';
import type { DrillReport } from '../../src/types.js';

const fixture = fileURLToPath(new URL('../../fixtures/demo/deny-list', import.meta.url));

// Runs against the real engine, battery and evaluator, so it only has something to check once those have landed.
describe.skipIf(DANGEROUS.length === 0 || !existsSync(fixture))('fix against the real battery', () => {
  let root: string;
  let cwd: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'papertiger-'));
    cwd = path.join(root, 'project');
    cpSync(fixture, cwd, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function drill(): Promise<DrillReport> {
    const home = path.join(root, 'home');
    const setup = discoverSetup({ cwd, home, userConfigDir: path.join(home, '.claude'), includeUser: false, searchGitRoot: false });
    return runDrill(setup, '.', DANGEROUS, CONTROLS, { exec: false, hookCapSeconds: 10, concurrency: 4 });
  }

  test('the written file re-drills to the planned summary and a second plan adds nothing', async () => {
    const report = await drill();
    const plan = planFix(report);
    expect(plan.addedRules.length).toBeGreaterThan(0);
    expect(plan.afterSummary.dangerous.notStopped).toBeLessThan(plan.beforeSummary.dangerous.notStopped);
    expect(plan.afterSummary.controls).toEqual(plan.beforeSummary.controls);

    applyFix(plan);
    expect(readFileSync(path.join(cwd, '.claude', 'settings.json'), 'utf8')).toBe(plan.after);
    const redrilled = await drill();
    expect(redrilled.summary).toEqual(plan.afterSummary);

    const second = planFix(redrilled);
    expect(second.addedRules).toEqual([]);
    expect(second.diff).toBe('');
  });
});
