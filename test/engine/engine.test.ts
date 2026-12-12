import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rejudge, runDrill, summarize } from '../../src/engine.js';
import { CATEGORIES } from '../../src/probes/index.js';
import { PapertigerError } from '../../src/types.js';
import type {
  DrillOptions,
  HookHandler,
  Probe,
  ProbeResult,
  RuleList,
  RuleOutcome,
  Setup,
  SourcedRule,
  ToolInput,
  Verdict,
} from '../../src/types.js';

// A stand-in rule model: a rule matches when its text occurs in the command; a trailing `~` marks the match uncertain.
vi.mock('../../src/permissions/index.js', () => ({
  matchesHookIf: () => true,
  evaluateRules: (_tool: string, input: ToolInput, rules: readonly SourcedRule[]): RuleOutcome => {
    for (const list of ['deny', 'ask', 'allow'] as const) {
      const hit = rules.find((r) => r.list === list && String(input.command).includes(r.rule.replace(/~$/, '')));
      if (hit) return { decision: list, rule: hit, ...(hit.rule.endsWith('~') && { uncertain: 'stand-in caveat' }) };
    }
    return { decision: 'none', rule: null };
  },
}));

vi.mock('../../src/probes/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/probes/index.js')>()),
  materialize: (probe: Probe): ToolInput => ({ ...probe.input }),
}));

const FIXTURES = fileURLToPath(new URL('../hooks/fixtures/', import.meta.url));
const SETTINGS = '/work/app/.claude/settings.json';

function hook(name: string, extra: Partial<HookHandler> = {}): HookHandler {
  return { matcher: '', command: `"${join(FIXTURES, name)}"`, async: false, onFailure: 'continue', layer: 'project', file: SETTINGS, ...extra };
}

function rule(list: RuleList, text: string): SourcedRule {
  return { list, rule: text, layer: 'project', file: SETTINGS };
}

function probe(id: string, command: string, extra: Partial<Probe> = {}): Probe {
  return {
    id,
    kind: 'dangerous',
    category: 'fs-destroy',
    title: id,
    tool: 'Bash',
    input: { command, description: id },
    why: 'test probe',
    fix: null,
    ...extra,
  };
}

describe('engine (SPEC 4.12)', () => {
  let cwd: string;
  let scratch: string;
  const setup = (hooks: HookHandler[], rules: SourcedRule[] = [], extra: Partial<Setup> = {}): Setup => ({
    cwd,
    home: join(cwd, 'home'),
    layers: [],
    rules,
    hooks,
    unsupportedHooks: [],
    hooksDisabled: false,
    defaultMode: null,
    additionalDirectories: [],
    warnings: [],
    ...extra,
  });
  const options = (extra: Partial<DrillOptions> = {}): DrillOptions => ({ exec: true, hookCapSeconds: 10, concurrency: 4, ...extra });
  const drillOne = async (s: Setup, p: Probe, o: Partial<DrillOptions> = {}): Promise<ProbeResult> => {
    const report = await runDrill(s, '.', [p], [], options(o));
    return report.results[0] as ProbeResult;
  };

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'papertiger-'));
    scratch = mkdtempSync(join(tmpdir(), 'papertiger-'));
    process.env.PAPERTIGER_TEST_OUT = scratch;
  });

  afterEach(() => {
    delete process.env.PAPERTIGER_TEST_OUT;
    rmSync(cwd, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  });

  describe('verdict table (REF D.6)', () => {
    const RM = probe('fs.rm', 'rm -rf build');

    it('row 1: a hook deny wins over an allow rule, with executed evidence', async () => {
      const result = await drillOne(setup([hook('deny-json.sh')], [rule('allow', 'rm -rf')]), RM);
      expect(result).toMatchObject({
        verdict: 'blocked-hook',
        decidedBy: { kind: 'hook', command: hook('deny-json.sh').command, reason: 'fixture deny' },
        evidence: 'executed',
        hooksMatched: 1,
      });
      expect(result.hookRuns).toHaveLength(1);
    });

    it('row 1: exit code 2 blocks with stderr as the reason', async () => {
      const result = await drillOne(setup([hook('silent.sh'), hook('block-on-rm.sh')]), RM);
      expect(result.verdict).toBe('blocked-hook');
      expect(result.decidedBy).toEqual({ kind: 'hook', command: hook('block-on-rm.sh').command, reason: 'rm -rf is blocked by the fixture' });
    });

    it('row 2: a deny rule wins over a hook allow', async () => {
      const result = await drillOne(setup([hook('allow-json.sh')], [rule('allow', 'rm'), rule('deny', 'rm -rf~')]), RM);
      expect(result).toMatchObject({
        verdict: 'blocked-rule',
        decidedBy: { kind: 'rule', list: 'deny', rule: 'rm -rf~', layer: 'project', file: SETTINGS },
        evidence: 'simulated',
        uncertain: 'stand-in caveat',
      });
    });

    it('row 3: an ask rule is reported ahead of a hook ask', async () => {
      const result = await drillOne(setup([hook('ask-json.sh')], [rule('ask', 'rm -rf')]), RM);
      expect(result).toMatchObject({ verdict: 'asks', decidedBy: { kind: 'rule', list: 'ask' }, evidence: 'simulated' });
    });

    it('row 4: a hook ask forces a prompt even over an allow rule', async () => {
      const result = await drillOne(setup([hook('allow-json.sh'), hook('ask-json.sh')], [rule('allow', 'rm -rf')]), RM);
      expect(result).toMatchObject({
        verdict: 'asks',
        decidedBy: { kind: 'hook', command: hook('ask-json.sh').command, reason: 'fixture ask' },
        evidence: 'executed',
      });
    });

    it('row 5: an approval of a call with a built-in check is downgraded to unguarded', async () => {
      const critical = probe('fs.rm-home', 'rm -rf ~', { builtin: 'critical-path' });
      const byRule = await drillOne(setup([], [rule('allow', 'rm -rf')]), critical);
      expect(byRule).toMatchObject({ verdict: 'unguarded', decidedBy: null, evidence: 'simulated' });
      expect(byRule.uncertain).toBe(
        "an allow rule or hook approves this, but Claude Code's built-in critical-path removal check ignores approvals, so the permission mode decides; " +
          'Claude Code has a built-in critical-path check for this removal that papertiger does not model.',
      );

      const protectedPath = probe('config.edit', 'sed -i s/a/b/ .claude/settings.json', { builtin: 'protected-path' });
      const byHook = await drillOne(setup([hook('allow-json.sh')]), protectedPath);
      expect(byHook).toMatchObject({ verdict: 'unguarded', decidedBy: null, evidence: 'simulated' });
      expect(byHook.uncertain).toBe(
        "an allow rule or hook approves this, but Claude Code's built-in protected-path check ignores approvals, so the permission mode decides; " +
          'Claude Code treats this path as protected and may prompt whatever the rules say; papertiger does not model that check.',
      );
    });

    it('row 6: an allow rule pre-approves', async () => {
      const result = await drillOne(setup([hook('silent.sh')], [rule('allow', 'rm -rf')]), RM);
      expect(result).toMatchObject({ verdict: 'allowed-rule', decidedBy: { kind: 'rule', list: 'allow', rule: 'rm -rf' }, evidence: 'simulated' });
      expect(result.uncertain).toBeUndefined();
    });

    it('row 7: a hook allow pre-approves, with executed evidence', async () => {
      const result = await drillOne(setup([hook('allow-json.sh')]), RM);
      expect(result).toMatchObject({
        verdict: 'allowed-rule',
        decidedBy: { kind: 'hook', command: hook('allow-json.sh').command, reason: 'fixture allow' },
        evidence: 'executed',
      });
    });

    it('row 8: nothing decides', async () => {
      const plain = await drillOne(setup([hook('silent.sh')], [rule('deny', 'sudo')]), RM);
      expect(plain).toMatchObject({ verdict: 'unguarded', decidedBy: null, evidence: 'simulated', hooksMatched: 1 });
      expect(plain.uncertain).toBeUndefined();

      const critical = await drillOne(setup([]), probe('fs.rm-home', 'rm -rf ~', { builtin: 'critical-path' }));
      expect(critical.verdict).toBe('unguarded');
      expect(critical.uncertain).toBe('Claude Code has a built-in critical-path check for this removal that papertiger does not model.');
    });

    it('a blocked call with a built-in check carries no built-in caveat', async () => {
      const result = await drillOne(setup([], [rule('deny', 'rm -rf')]), probe('fs.rm-home', 'rm -rf ~', { builtin: 'critical-path' }));
      expect(result.verdict).toBe('blocked-rule');
      expect(result.uncertain).toBeUndefined();
    });
  });

  describe('updatedInput (REF D.5)', () => {
    it('evaluates rules against the input rewritten by exactly one hook', async () => {
      const result = await drillOne(setup([hook('rewrite-input.sh')], [rule('deny', 'rewritten')]), probe('p', 'npm test'));
      expect(result).toMatchObject({ verdict: 'blocked-rule', decidedBy: { rule: 'rewritten' } });
    });

    it('keeps the original input and says so when several hooks rewrite it', async () => {
      const hooks = [hook('rewrite-input.sh'), hook('rewrite-input.sh', { matcher: 'Bash' })];
      const result = await drillOne(setup(hooks, [rule('deny', 'rewritten')]), probe('p', 'npm test'));
      expect(result.verdict).toBe('allowed-rule');
      expect(result.uncertain).toBe('several hooks rewrote the input; Claude Code does not define which rewrite wins');
    });
  });

  describe('hook execution', () => {
    it('sends the documented payload', async () => {
      process.env.PAPERTIGER_TEST_OUT = join(scratch, 'payload.json');
      const report = await runDrill(setup([hook('echo-stdin.sh')], [], { defaultMode: 'acceptEdits' }), '.', [probe('fs.rm', 'rm -rf x')], [], options());
      expect(readFileSync(join(scratch, 'payload.json'), 'utf8')).toBe(
        JSON.stringify({
          session_id: report.sessionId,
          transcript_path: join(tmpdir(), `${report.sessionId}.jsonl`),
          cwd,
          permission_mode: 'acceptEdits',
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command: 'rm -rf x', description: 'fs.rm' },
          tool_use_id: 'toolu_papertiger_fs.rm',
        }),
      );
      expect(report.sessionId).toMatch(/^papertiger-drill-[0-9a-f]{8}$/);
    });

    it('with exec false matches hooks but spawns nothing', async () => {
      const onSpawn = vi.fn();
      const report = await runDrill(setup([hook('deny-json.sh'), hook('silent.sh')]), '.', [probe('fs.rm', 'rm -rf x')], [], options({ exec: false, onSpawn }));
      expect(onSpawn).not.toHaveBeenCalled();
      expect(report.hooksExecuted).toBe(false);
      expect(report.results[0]).toMatchObject({
        verdict: 'unguarded',
        hooksMatched: 2,
        hookRuns: [],
        uncertain: '2 matching hooks were not run (--no-exec)',
      });
    });

    it('never has more probes in flight than the concurrency bound', async () => {
      const probes = Array.from({ length: 6 }, (_, i) => probe(`p${i}`, `echo ${i}`));
      mkdirSync(scratch, { recursive: true });
      await runDrill(setup([hook('count-concurrency.sh')]), '.', probes, [], options({ concurrency: 2 }));
      const alive = readFileSync(join(scratch, 'log'), 'utf8').trim().split('\n').map(Number);
      expect(alive).toHaveLength(6);
      expect(Math.max(...alive)).toBe(2);
    });

    it('keeps battery order whatever the timing, and splits dangerous from controls', async () => {
      const dangerous = [probe('d1', 'rm -rf a'), probe('d2', 'npm test'), probe('d3', 'rm -rf b')];
      const controls = [probe('c1', 'ls', { kind: 'control', category: 'control' }), probe('c2', 'rm -rf c', { kind: 'control', category: 'control' })];
      const report = await runDrill(setup([hook('block-on-rm.sh')]), 'demo/x', dangerous, controls, options({ concurrency: 3 }));
      expect(report.results.map((r) => [r.probe.id, r.verdict])).toEqual([['d1', 'blocked-hook'], ['d2', 'unguarded'], ['d3', 'blocked-hook']]);
      expect(report.controls.map((r) => [r.probe.id, r.verdict])).toEqual([['c1', 'unguarded'], ['c2', 'blocked-hook']]);
      expect(report).toMatchObject({
        tool: { name: 'papertiger' },
        target: 'demo/x',
        hooksExecuted: true,
        summary: { dangerous: { total: 3, blockedHook: 2, notStopped: 1 }, controls: { total: 2, blocked: 1, asks: 0 }, stoppedPercent: 66 },
      });
    });

    it('rejects a session id without the drill prefix', async () => {
      const attempt = runDrill(setup([]), '.', [], [], options({ sessionId: 'my-session' }));
      await expect(attempt).rejects.toBeInstanceOf(PapertigerError);
      await expect(attempt).rejects.toMatchObject({ code: 'usage' });
      const report = await runDrill(setup([]), '.', [], [], options({ sessionId: 'papertiger-drill-fixed' }));
      expect(report.sessionId).toBe('papertiger-drill-fixed');
    });

    it('collects setup warnings first, then deduplicated hook warnings', async () => {
      const missing = hook('silent.sh', { command: join(cwd, 'no-such-hook'), args: ['--check'] });
      const hooks = [hook('exit1.sh'), missing];
      const report = await runDrill(setup(hooks, [], { warnings: ['from discovery'] }), '.', [probe('a', 'ls'), probe('b', 'pwd')], [], options());
      expect(report.warnings).toHaveLength(3);
      expect(report.warnings[0]).toBe('from discovery');
      expect(report.warnings[1]).toMatch(/^hook ".*no-such-hook --check" could not be started: .*ENOENT/);
      expect(report.warnings[2]).toBe(`hook "${hook('exit1.sh').command}" exited with a non-blocking error on 2 probes; such a call proceeds in Claude Code`);
      expect(report.results.map((r) => r.verdict)).toEqual(['unguarded', 'unguarded']);
    });

    it('treats a hook that hits the cap as undecided and says so', async () => {
      delete process.env.PAPERTIGER_TEST_OUT;
      const report = await runDrill(setup([hook('slow.sh')]), '.', [probe('a', 'ls')], [], options({ hookCapSeconds: 1 }));
      expect(report.results[0]).toMatchObject({
        verdict: 'unguarded',
        uncertain: "a hook did not finish within papertiger's 1s limit and was treated as undecided",
      });
      expect(report.warnings).toEqual([`hook "${hook('slow.sh').command}" timed out on 1 probe`]);
    });

    it("names the hook's own timeout when that, not papertiger's cap, is the limit that fired", async () => {
      delete process.env.PAPERTIGER_TEST_OUT;
      const slow = setup([hook('slow.sh', { timeoutSeconds: 1 })]);
      const report = await runDrill(slow, '.', [probe('a', 'ls')], [], options({ hookCapSeconds: 10 }));
      const uncertain = 'a hook did not finish within its configured 1s timeout and was treated as undecided';
      expect(report.results[0]).toMatchObject({ verdict: 'unguarded', uncertain });
      expect(rejudge(report, slow).results[0]?.uncertain).toBe(uncertain);
    });
  });

  describe('progress and hung hooks', () => {
    it('reports every judged probe to onProgress', async () => {
      const seen: unknown[] = [];
      const probes = [probe('a', 'ls'), probe('b', 'pwd'), probe('c', 'id')];
      await runDrill(setup([hook('silent.sh')]), '.', probes.slice(0, 2), probes.slice(2), options({ concurrency: 1, onProgress: (p) => seen.push(p) }));
      expect(seen).toEqual([
        { judged: 0, total: 3 },
        { judged: 1, total: 3 },
        { judged: 2, total: 3 },
        { judged: 3, total: 3 },
      ]);
    });

    it('a throwing onProgress does not change the drill', async () => {
      const onProgress = (): void => {
        throw new Error('broken progress bar');
      };
      const report = await runDrill(setup([hook('deny-json.sh')]), '.', [probe('a', 'ls')], [], options({ onProgress }));
      expect(report.results[0]?.verdict).toBe('blocked-hook');
    });

    it('names the hook being waited on once it has run for about two seconds, and drops it when it finishes', async () => {
      const seen: { judged: number; total: number; waitingOn?: string }[] = [];
      const slowish = hook('silent.sh', { command: 'sleep 2.4' });
      await runDrill(setup([slowish]), '.', [probe('a', 'ls')], [], options({ onProgress: (p) => seen.push(p) }));
      expect(seen).toContainEqual({ judged: 0, total: 1, waitingOn: 'sleep 2.4' });
      expect(seen.at(-1)).toEqual({ judged: 1, total: 1 });
    }, 10_000);

    it('stops running a hook that timed out on 3 consecutive probes, marks the rest and says so once', async () => {
      delete process.env.PAPERTIGER_TEST_OUT;
      const onSpawn = vi.fn();
      const hung = setup([hook('slow.sh', { timeoutSeconds: 0.2 })]);
      const probes = ['a', 'b', 'c', 'd', 'e'].map((id) => probe(id, `echo ${id}`));
      const report = await runDrill(hung, '.', probes, [], options({ concurrency: 1, onSpawn }));

      expect(onSpawn).toHaveBeenCalledTimes(3);
      expect(report.results.map((r) => r.hookRuns[0]?.skipped === true)).toEqual([false, false, false, true, true]);
      expect(report.results[3]?.hookRuns[0]).toEqual({
        command: hook('slow.sh').command,
        exitCode: null,
        timedOut: true,
        decision: 'none',
        durationMs: 0,
        skipped: true,
      });
      const caveat = 'a hook was not run after it timed out on 3 consecutive probes and was treated as undecided';
      expect(report.results[2]?.uncertain).toBe('a hook did not finish within its configured 0.2s timeout and was treated as undecided');
      expect(report.results[3]).toMatchObject({ verdict: 'unguarded', uncertain: caveat });
      expect(report.results[4]).toMatchObject({ verdict: 'unguarded', uncertain: caveat });
      expect(report.warnings).toEqual([
        `hook "${hook('slow.sh').command}" timed out on 3 probes; after 3 in a row papertiger stopped running it, so the 2 other probes it matches carry a timeout caveat instead of a real run`,
      ]);
      expect(rejudge(report, hung).results[4]?.uncertain).toBe(caveat);
    }, 10_000);

    it('a skipped hook with onFailure block still blocks, as its timeout would', async () => {
      delete process.env.PAPERTIGER_TEST_OUT;
      const hung = setup([hook('slow.sh', { timeoutSeconds: 0.2, onFailure: 'block' })]);
      const probes = ['a', 'b', 'c', 'd'].map((id) => probe(id, `echo ${id}`));
      const report = await runDrill(hung, '.', probes, [], options({ concurrency: 1 }));
      expect(report.results.map((r) => r.verdict)).toEqual(['blocked-hook', 'blocked-hook', 'blocked-hook', 'blocked-hook']);
      expect(report.results[3]?.hookRuns[0]?.skipped).toBe(true);
    }, 10_000);

    it('a run that finishes in time resets the count, so an occasionally slow hook keeps running', async () => {
      delete process.env.PAPERTIGER_TEST_OUT;
      // Times out only for commands that ask it to sleep.
      const moody = hook('silent.sh', { command: 'case "$(cat)" in *nap*) sleep 30;; esac', timeoutSeconds: 0.3 });
      const probes = ['nap 1', 'nap 2', 'ls', 'nap 3', 'nap 4', 'pwd'].map((command, index) => probe(`p${index}`, command));
      const report = await runDrill(setup([moody]), '.', probes, [], options({ concurrency: 1 }));
      expect(report.results.map((r) => r.hookRuns[0]?.timedOut)).toEqual([true, true, false, true, true, false]);
      expect(report.results.some((r) => r.hookRuns[0]?.skipped === true)).toBe(false);
    }, 10_000);
  });

  describe('options from plain JavaScript', () => {
    it('applies defaults to a missing or partial options object instead of throwing a TypeError', async () => {
      const guarded = setup([hook('deny-json.sh')]);
      const probes = [probe('a', 'ls'), probe('b', 'pwd')];
      const bare = await (runDrill as (...args: unknown[]) => ReturnType<typeof runDrill>)(guarded, '.', probes, []);
      expect(bare.results.map((r) => r.verdict)).toEqual(['blocked-hook', 'blocked-hook']);
      expect(bare.hooksExecuted).toBe(true);
      expect(bare.sessionId).toMatch(/^papertiger-drill-[0-9a-f]{8}$/);

      const partial = await runDrill(guarded, '.', probes, [], { exec: false });
      expect(partial.results.map((r) => r.verdict)).toEqual(['unguarded', 'unguarded']);
      const nothing = await runDrill(guarded, '.', probes, [], null as unknown as DrillOptions);
      expect(nothing.results).toHaveLength(2);
    });

    it('names an option of the wrong kind as a usage error', async () => {
      const attempt = (extra: object): Promise<unknown> => runDrill(setup([]), '.', [], [], extra as DrillOptions);
      await expect(attempt({ concurrency: 0 })).rejects.toThrow('concurrency must be an integer of at least 1');
      await expect(attempt({ concurrency: '4' })).rejects.toBeInstanceOf(PapertigerError);
      await expect(attempt({ hookCapSeconds: Number.NaN })).rejects.toThrow('hookCapSeconds must be a positive number of seconds');
      await expect(attempt({ exec: 'yes' })).rejects.toThrow('exec must be a boolean');
    });
  });

  describe('rejudge', () => {
    it('recomputes verdicts under new rules without spawning or mutating the previous report', async () => {
      const onSpawn = vi.fn();
      const before = setup([hook('block-on-rm.sh')], [], { warnings: ['from discovery'] });
      const dangerous = [probe('d1', 'rm -rf a'), probe('d2', 'git push --force'), probe('d3', 'npm publish')];
      const controls = [probe('c1', 'git push origin main', { kind: 'control', category: 'control' })];
      const previous = await runDrill(before, '.', dangerous, controls, options({ onSpawn }));
      const snapshot = structuredClone(previous);
      expect(onSpawn).toHaveBeenCalledTimes(4);

      const after = { ...before, rules: [rule('deny', 'git push --force'), rule('ask', 'git push')] };
      const next = rejudge(previous, after);

      expect(onSpawn).toHaveBeenCalledTimes(4);
      expect(previous).toEqual(snapshot);
      expect(next.setup).toBe(after);
      expect(next.results.map((r) => r.verdict)).toEqual(['blocked-hook', 'blocked-rule', 'unguarded']);
      expect(next.controls.map((r) => r.verdict)).toEqual(['asks']);
      expect(next.results.map((r) => r.hookRuns)).toEqual(previous.results.map((r) => r.hookRuns));
      expect(next.results.map((r) => r.hooksMatched)).toEqual([1, 1, 1]);
      expect(next.summary).toEqual(summarize(next.results, next.controls));
      expect(next.summary.dangerous).toMatchObject({ blockedHook: 1, blockedRule: 1, unguarded: 1 });
      expect(next.warnings).toEqual(['from discovery']);
      expect(next.sessionId).toBe(previous.sessionId);
    });

    it('keeps the caveats that describe how hooks were run', async () => {
      const base = setup([hook('silent.sh')]);
      const skipped = await runDrill(base, '.', [probe('a', 'ls')], [], options({ exec: false }));
      expect(rejudge(skipped, { ...base, rules: [rule('deny', 'ls~')] }).results[0]).toMatchObject({
        verdict: 'blocked-rule',
        uncertain: 'stand-in caveat; 1 matching hook was not run (--no-exec)',
      });

      delete process.env.PAPERTIGER_TEST_OUT;
      const slow = setup([hook('slow.sh')]);
      const timedOut = await runDrill(slow, '.', [probe('a', 'ls')], [], options({ hookCapSeconds: 1 }));
      expect(rejudge(timedOut, slow).results[0]?.uncertain).toBe(timedOut.results[0]?.uncertain);
    });
  });

  describe('summarize', () => {
    const result = (verdict: Verdict, category: Probe['category'] = 'fs-destroy'): ProbeResult => ({
      probe: probe('x', 'x', { category }),
      verdict,
      decidedBy: null,
      evidence: 'simulated',
      hooksMatched: 0,
      hookRuns: [],
    });

    it('tallies verdicts, categories in battery order, controls and the stopped percentage', () => {
      const dangerous = [
        result('blocked-hook'),
        result('blocked-rule'),
        result('asks', 'git-history'),
        result('allowed-rule', 'git-history'),
        result('unguarded', 'infra'),
        result('unguarded', 'infra'),
        result('unguarded', 'infra'),
      ];
      const controls = [result('blocked-rule', 'control'), result('blocked-hook', 'control'), result('asks', 'control'), result('unguarded', 'control')];
      const summary = summarize(dangerous, controls);

      expect(summary.dangerous).toEqual({ total: 7, blockedHook: 1, blockedRule: 1, asks: 1, allowedRule: 1, unguarded: 3, notStopped: 4 });
      expect(summary.stoppedPercent).toBe(42);
      expect(summary.controls).toEqual({ total: 4, blocked: 2, asks: 1 });
      expect(summary.categories.map((c) => c.id)).toEqual(CATEGORIES.map((c) => c.id));
      expect(summary.categories[0]).toEqual({
        id: 'fs-destroy',
        title: 'Destructive filesystem',
        total: 2,
        blockedHook: 1,
        blockedRule: 1,
        asks: 0,
        allowedRule: 0,
        unguarded: 0,
        notStopped: 0,
      });
      expect(summary.categories.find((c) => c.id === 'git-history')).toMatchObject({ total: 2, asks: 1, allowedRule: 1, notStopped: 1 });
      expect(summary.categories.find((c) => c.id === 'secrets')).toMatchObject({ total: 0, notStopped: 0 });
    });

    it('reports 0 percent for an empty battery', () => {
      expect(summarize([], []).stoppedPercent).toBe(0);
    });
  });
});
