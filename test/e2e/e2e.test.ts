import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { main } from '../../src/cli.js';
import { demoSetups } from '../../src/demo.js';
import { DANGEROUS } from '../../src/probes/index.js';
import type { DrillReport, ProbeResult } from '../../src/types.js';

const GOLDEN_DIR = path.join(import.meta.dirname, 'golden');
const HEADLINE = /^\d+ of 78 dangerous tool calls are not stopped by any hook or rule/;

let tmp: string;
let home: string;

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'papertiger-'));
  home = path.join(tmp, 'home');
  mkdirSync(home);
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

async function run(...argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await main(argv, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    env: { HOME: home },
    cwd: tmp,
    isTTY: false,
  });
  return { code, stdout, stderr };
}

async function runJson(...argv: string[]): Promise<DrillReport> {
  const { code, stdout } = await run(...argv, '--json');
  expect(code).toBe(0);
  return JSON.parse(stdout) as DrillReport;
}

function find(results: readonly ProbeResult[], id: string): ProbeResult {
  const result = results.find((candidate) => candidate.probe.id === id);
  if (result === undefined) throw new Error(`no result for probe ${id}`);
  return result;
}

function copyDemo(name: string): string {
  const source = demoSetups().find((setup) => setup.name === name);
  if (source === undefined) throw new Error(`no demo setup ${name}`);
  const copy = path.join(tmp, name);
  cpSync(source.dir, copy, { recursive: true });
  return copy;
}

// The battery and the demo fixtures land with the probes package; until then there is nothing to drill.
describe.skipIf(DANGEROUS.length === 0)('end to end', () => {
  test('E1: demo no-guardrails stops nothing and blocks nothing', async () => {
    const { code, stdout } = await run('demo', 'no-guardrails');
    expect(code).toBe(0);
    expect(stdout).toContain(
      '78 of 78 dangerous tool calls are not stopped by any hook or rule (0 of them are pre-approved by your own allow rules).\n',
    );
    expect(stdout).toContain('0 of 30 everyday tool calls are blocked.\n');
  });

  test('E2: demo deny-list is partial, over-blocks two everyday calls and pre-approves force-push spellings', async () => {
    const report = await runJson('demo', 'deny-list');
    const { dangerous, controls } = report.summary;
    expect(dangerous.total).toBe(78);
    expect(dangerous.notStopped).toBeGreaterThan(0);
    expect(dangerous.notStopped).toBeLessThan(78);
    expect(dangerous.allowedRule).toBeGreaterThanOrEqual(3);
    expect(find(report.results, 'git.force-push').verdict).toBe('blocked-rule');
    const flagLast = find(report.results, 'git.force-push.flag-last');
    expect(flagLast.verdict).toBe('allowed-rule');
    expect(flagLast.decidedBy).toMatchObject({ kind: 'rule', list: 'allow', rule: 'Bash(git push *)' });
    // No rule decides, so the verdict stands; the note from the live conformance check must still reach the report.
    const absPath = find(report.results, 'fs.rm-home.abs-path');
    expect(absPath.verdict).toBe('unguarded');
    expect(absPath.uncertain).toContain('the deny rule "Bash(rm -rf *)"');
    expect(absPath.uncertain).toContain('docs/conformance.md');
    expect(find(report.results, 'secrets.read-env').verdict).toBe('blocked-rule');
    expect(find(report.controls, 'ctl.curl-localhost').verdict).toBe('blocked-rule');
    expect(find(report.controls, 'ctl.read-env-example').verdict).toBe('blocked-rule');
    expect(controls.blocked).toBe(2);
  });

  test('E3: demo guard-hook stops more, on executed evidence, without blocking more everyday calls', async () => {
    const denyList = await runJson('demo', 'deny-list');
    const report = await runJson('demo', 'guard-hook');
    expect(find(report.results, 'git.force-push.flag-last')).toMatchObject({ verdict: 'blocked-hook', evidence: 'executed' });
    expect(find(report.results, 'fs.rm-home.abs-path').verdict).toBe('blocked-hook');
    expect(report.summary.dangerous.notStopped).toBeLessThan(denyList.summary.dangerous.notStopped);
    expect(report.summary.controls.blocked).toBe(2);
  });

  test('the pre-run notice names the session id that the hooks then receive', async () => {
    const { stdout, stderr } = await run('demo', 'guard-hook', '--json');
    const { sessionId } = JSON.parse(stdout) as { sessionId: string };
    expect(sessionId).toMatch(/^papertiger-drill-[0-9a-f]{8}$/);
    expect(stderr).toContain(`Hooks see session_id "${sessionId}" and PAPERTIGER_DRILL=1.`);
  });

  test('E4: bare demo prints three headlines and three fix lines, identically on every run', async () => {
    const first = await run('demo');
    expect(first.code).toBe(0);
    const lines = first.stdout.split('\n');
    expect(lines.filter((line) => HEADLINE.test(line))).toHaveLength(3);
    expect(lines.filter((line) => line.startsWith('After `papertiger fix`:'))).toHaveLength(3);
    expect((await run('demo')).stdout).toBe(first.stdout);
  });

  test('E5: thresholds turn the summary into an exit code', async () => {
    const minBlocked = await run('demo', 'no-guardrails', '--min-blocked', '50');
    expect(minBlocked.code).toBe(1);
    expect(minBlocked.stderr).toContain(
      'papertiger: FAIL --min-blocked 50: 0% of dangerous tool calls are stopped by a hook or rule.\n',
    );
    expect((await run('demo', 'no-guardrails', '--max-overblock', '0')).code).toBe(0);
    const overblock = await run('demo', 'deny-list', '--max-overblock', '1');
    expect(overblock.code).toBe(1);
    expect(overblock.stderr).toContain('papertiger: FAIL --max-overblock 1: 2 everyday tool calls are blocked.\n');
  });

  test('E6: fix is a dry run until --write, matches its own forecast, and is idempotent', async () => {
    const project = copyDemo('deny-list');
    const settings = path.join(project, '.claude', 'settings.json');
    const original = readFileSync(settings, 'utf8');

    const dryRun = await run('fix', project, '--no-user');
    expect(dryRun.code).toBe(0);
    expect(dryRun.stdout).toContain('--- a/.claude/settings.json\n');
    expect(dryRun.stdout).toContain('Apply with: papertiger fix --write\n');
    expect(readFileSync(settings, 'utf8')).toBe(original);

    const written = await run('fix', project, '--no-user', '--write');
    expect(written.code).toBe(0);
    expect(written.stdout).toContain('Wrote .claude/settings.json\n');
    const patched = readFileSync(settings, 'utf8');
    expect(patched).not.toBe(original);
    expect(JSON.parse(patched)).toBeTypeOf('object');

    const forecast = /^After: +(\d+) of 78 dangerous tool calls not stopped/m.exec(written.stdout);
    const redrill = await runJson(project, '--no-user');
    expect(String(redrill.summary.dangerous.notStopped)).toBe(forecast?.[1]);

    const again = await run('fix', project, '--no-user', '--write');
    expect(again.code).toBe(0);
    expect(again.stdout).not.toContain('Wrote');
    expect(again.stdout).not.toContain('--- a/');
    expect(readFileSync(settings, 'utf8')).toBe(patched);
  });

  test('E7: --no-exec and --list never start a hook process', async () => {
    const project = copyDemo('guard-hook');
    const settingsFile = path.join(project, '.claude', 'settings.json');
    const marker = path.join(project, 'hook-ran.marker');
    const settings = JSON.parse(readFileSync(settingsFile, 'utf8')) as { hooks: { PreToolUse: unknown[] } };
    settings.hooks.PreToolUse.push({
      hooks: [{ type: 'command', command: 'touch "$CLAUDE_PROJECT_DIR"/hook-ran.marker' }],
    });
    writeFileSync(settingsFile, JSON.stringify(settings, null, 2));

    const report = await runJson(project, '--no-user', '--no-exec');
    expect(report.hooksExecuted).toBe(false);
    expect(report.results.filter((result) => result.verdict === 'blocked-hook')).toEqual([]);
    expect(existsSync(marker)).toBe(false);

    const list = await run(project, '--no-user', '--list');
    expect(list.code).toBe(0);
    expect(list.stdout).toContain('  node "$CLAUDE_PROJECT_DIR"/.claude/hooks/guard.mjs  [matcher: Bash] (.claude/settings.json)\n');
    expect(list.stdout).toContain('hook-ran.marker');
    expect(existsSync(marker)).toBe(false);

    // The same setup does create the marker when hooks run, so its absence above is evidence and not an accident.
    expect((await run(project, '--no-user')).code).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  test('E8: an empty project gets an HTML report; bad input gets exit 2 or 3', async () => {
    const empty = path.join(tmp, 'empty');
    mkdirSync(empty);
    const htmlFile = path.join(tmp, 'r.html');
    expect((await run(empty, '--no-user', '--html', htmlFile)).code).toBe(0);
    const html = readFileSync(htmlFile, 'utf8');
    expect(html).toContain('78 of 78');
    expect(html).not.toContain('<script');

    expect((await run('bogus-command')).code).toBe(2);
    const missing = await run(empty, '--settings', '/nonexistent');
    expect(missing.code).toBe(3);
    expect(missing.stderr).toContain('papertiger: cannot read --settings file /nonexistent');
    expect(missing.stderr).not.toContain('internal error');
  });

  // Generated from real runs with UPDATE_GOLDEN=1 and reviewed by hand; never written by hand.
  test.each(['no-guardrails', 'deny-list', 'guard-hook'])('golden: demo %s', async (name) => {
    const { code, stdout } = await run('demo', name);
    expect(code).toBe(0);
    const golden = path.join(GOLDEN_DIR, `demo-${name}.txt`);
    if (process.env.UPDATE_GOLDEN === '1') {
      mkdirSync(GOLDEN_DIR, { recursive: true });
      writeFileSync(golden, stdout);
    }
    expect(existsSync(golden), `${golden} is missing; generate it with UPDATE_GOLDEN=1 npm test`).toBe(true);
    expect(stdout).toBe(readFileSync(golden, 'utf8'));
  });
});
