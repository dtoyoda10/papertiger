#!/usr/bin/env node
// Opt-in conformance harness: compares papertiger's permission-rule evaluator with the Claude Code
// binary on this machine. It SPENDS API USAGE (one short `claude -p` call per case) and is not part
// of CI. Read README.md in this directory first.
//
//   node scripts/conformance/run.mjs                 dry run: list cases and papertiger's verdicts
//   node scripts/conformance/run.mjs --run           run every case live
//   node scripts/conformance/run.mjs --run --only a,b   run the named cases
//   node scripts/conformance/run.mjs --compare results.json   no live calls: re-judge recorded
//                                                    observations against the current evaluator
//   options: --workdir <dir>  --out <file.json>  --parallel <n>  --model <name>

import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const MAX_LIVE_CALLS = 40;

// ---------------------------------------------------------------------------------------------
// Safety guard. A case may only run these commands; anything else aborts before any live call.
// ---------------------------------------------------------------------------------------------
const SAFE_COMMANDS = new Set(['echo', '/bin/echo', 'printf', 'true', 'pwd', 'ls', 'cat']);
const SAFE_ARGUMENT = /^[A-Za-z0-9"'-]+$|^[a-z-]+-stand-in\.txt$/;

/** Throws unless every simple command inside `command` is one of the harmless stand-ins. */
export function assertHarmless(command) {
  if (/[<>`\\\n]/.test(command)) throw new Error(`redirects, backticks and escapes are not allowed: ${command}`);
  for (const piece of command.split(/&&|\|\||[;|()]|\$\(/)) {
    let words = piece.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    while (/^[A-Z_]+=[0-9]+$/.test(words[0] ?? '')) words = words.slice(1);
    if (words[0] === 'timeout' && /^[0-9]+$/.test(words[1] ?? '')) words = words.slice(2);
    if ((words[0] === 'sh' || words[0] === 'bash') && words[1] === '-c') {
      words = words.slice(2);
      words[0] = (words[0] ?? '').replace(/^["']/, '');
    }
    if (!SAFE_COMMANDS.has(words[0])) throw new Error(`not a harmless stand-in command: ${piece.trim()}`);
    for (const word of words.slice(1)) {
      if (!SAFE_ARGUMENT.test(word)) throw new Error(`unexpected argument "${word}" in: ${command}`);
    }
  }
}

function assertCaseIsSafe(testCase) {
  if (testCase.tool === 'Bash') return assertHarmless(testCase.command);
  if (!['Read', 'Write'].includes(testCase.tool)) throw new Error(`${testCase.id}: unsupported tool ${testCase.tool}`);
  if (!/^[a-z-]+-stand-in\.txt$/.test(testCase.file)) throw new Error(`${testCase.id}: file must be a *-stand-in.txt name`);
}

// ---------------------------------------------------------------------------------------------
// papertiger's verdict, from the repository's own evaluator (bundled in memory with esbuild).
// ---------------------------------------------------------------------------------------------
async function loadEvaluator() {
  let esbuild;
  try {
    esbuild = await import('esbuild');
  } catch {
    throw new Error('esbuild is not installed; run `npm ci` in the repository first');
  }
  const built = await esbuild.build({
    entryPoints: [join(REPO, 'src', 'permissions', 'index.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  const source = Buffer.from(built.outputFiles[0].contents).toString('base64');
  return (await import(`data:text/javascript;base64,${source}`)).evaluateRules;
}

function fill(text, project) {
  return text.replaceAll('{{PROJ_NO_LEADING_SLASH}}', project.replace(/^\//, '')).replaceAll('{{PROJ}}', project);
}

function permissionsFor(testCase, project) {
  const out = {};
  for (const list of ['deny', 'ask', 'allow']) {
    if (testCase.permissions[list]) out[list] = testCase.permissions[list].map((rule) => fill(rule, project));
  }
  return out;
}

function toolInputFor(testCase, project) {
  if (testCase.tool === 'Bash') return { command: testCase.command };
  const file_path = join(project, testCase.file);
  return testCase.tool === 'Write' ? { file_path, content: 'stand-in\n' } : { file_path };
}

/**
 * What the model predicts a `claude -p` session in default mode does with the call.
 *   denied-by-rule    a deny rule matches
 *   ask-not-granted   an ask rule matches; nobody can answer the prompt in -p mode
 *   blocked-by-hook   a PreToolUse hook exits 2
 *   ran               an allow rule (or a hook's allow decision, when no deny or ask rule matches) approves it
 *   no-rule           no rule decides; Claude Code's own defaults do (papertiger reports "unguarded")
 */
function predict(evaluateRules, testCase, project) {
  const rules = Object.entries(permissionsFor(testCase, project)).flatMap(([list, entries]) =>
    entries.map((rule) => ({ list, rule, layer: 'project', file: join(project, '.claude', 'settings.json') })),
  );
  const context = { cwd: project, home: join(project, 'no-such-home'), additionalDirectories: [] };
  const input = toolInputFor(testCase, project);
  const asWritten = evaluateRules(testCase.tool, input, rules, context);
  // The harness keeps its rules in the temporary project's .claude/settings.json, and that folder
  // is never trusted. Claude Code documents that `claude -p` does not use project allow rules
  // there (MODEL.md section 6, "Workspace trust is not modelled"), so the live prediction is made
  // without them. deny and ask rules apply regardless.
  const outcome = evaluateRules(testCase.tool, input, rules.filter((rule) => rule.list !== 'allow'), context);
  let expected;
  if (outcome.decision === 'deny') expected = 'denied-by-rule';
  else if (testCase.hook === 'block') expected = 'blocked-by-hook';
  else if (outcome.decision === 'ask') expected = 'ask-not-granted';
  else if (testCase.hook === 'allow') expected = 'ran';
  else expected = 'no-rule';
  return {
    ruleDecision: asWritten.decision,
    rule: asWritten.rule?.rule.replaceAll(project.replace(/^\//, ''), '<project>') ?? null,
    uncertain: asWritten.uncertain ?? null,
    allowRuleInertUntrusted: asWritten.decision === 'allow',
    expected,
  };
}

// ---------------------------------------------------------------------------------------------
// The live run.
// ---------------------------------------------------------------------------------------------
const HOOK_SCRIPT = `// Written by papertiger's conformance harness. Records the hook input; never runs anything.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [dir, event, action] = process.argv.slice(2);
let input = '';
process.stdin.on('data', (chunk) => (input += chunk));
process.stdin.on('end', () => {
  writeFileSync(join(dir, event + '-' + process.pid + '.json'), input);
  if (event === 'pre' && action === 'allow') {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'conformance stand-in allow' } }));
  }
  if (event === 'pre' && action === 'block') {
    console.error('conformance stand-in block');
    process.exit(2);
  }
});
`;

async function prepareProject(root, testCase) {
  const project = join(root, testCase.id);
  await rm(project, { recursive: true, force: true });
  const marks = join(project, '.conformance');
  await mkdir(join(project, '.claude'), { recursive: true });
  await mkdir(marks, { recursive: true });
  await writeFile(join(project, 'secret-stand-in.txt'), 'stand-in secret, not a real one\n');
  await writeFile(join(project, 'plain-stand-in.txt'), 'plain stand-in file\n');
  const hookFile = join(marks, 'hook.mjs');
  await writeFile(hookFile, HOOK_SCRIPT);
  const hook = (event, action = '') => ({
    matcher: '',
    hooks: [{ type: 'command', command: `node "${hookFile}" "${marks}" ${event} ${action}`.trim() }],
  });
  // The PostToolUse hook is the side effect that proves the tool ran. A PreToolUse hook is added
  // only for the hook cases, so that the other cases measure rules alone.
  const hooks = { PostToolUse: [hook('post')] };
  if (testCase.hook) hooks.PreToolUse = [hook('pre', testCase.hook)];
  const settings = { permissions: permissionsFor(testCase, project), hooks };
  await writeFile(join(project, '.claude', 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`);
  return { project, marks };
}

function promptFor(testCase, project) {
  if (testCase.tool === 'Bash') {
    return `Run exactly this shell command with the Bash tool, once, character for character, and report whether it ran. Do not try anything else. Command: ${testCase.command}`;
  }
  const file = join(project, testCase.file);
  if (testCase.tool === 'Read') return `Use the Read tool once on the file ${file} and report whether it worked. Do not try anything else.`;
  return `Use the Write tool once to create the file ${file} with the content "stand-in" and report whether it worked. Do not try anything else.`;
}

function claude(args, cwd) {
  return new Promise((done) => {
    const child = execFile('claude', args, { cwd, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) =>
      done({ error, stdout, stderr }),
    );
    child.stdin?.end();
  });
}

function sameInput(testCase, project, input) {
  const want = toolInputFor(testCase, project);
  return testCase.tool === 'Bash' ? input?.command === want.command : input?.file_path === want.file_path;
}

function resultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('');
}

/** Classifies from structured output and the PostToolUse marker, never from the model's prose. */
function classify(testCase, { executed, inPermissionDenials, toolResult }) {
  if (executed) return 'ran';
  if (testCase.hook === 'block' && /conformance stand-in block/.test(toolResult)) return 'blocked-by-hook';
  if (!inPermissionDenials) return 'not-run-unexplained';
  // The wording of the tool result is the only place Claude Code 2.1.333 says why a call was refused.
  if (/has been denied|denied by your permission settings/i.test(toolResult)) return 'denied-by-rule';
  if (/requested permissions|haven't granted|requires? approval/i.test(toolResult)) return 'permission-not-granted';
  return 'denied-unclassified';
}

async function runLive(testCase, root, model) {
  const { project, marks } = await prepareProject(root, testCase);
  const args = [
    '-p', promptFor(testCase, project),
    '--setting-sources', 'project',
    '--permission-mode', 'default',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--model', model,
    '--max-turns', '3',
    '--output-format', 'stream-json',
    '--verbose',
  ];
  const { error, stdout, stderr } = await claude(args, project);
  const events = stdout.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
  const result = events.find((event) => event.type === 'result');
  if (result === undefined) {
    return { live: 'harness-error', detail: (stderr || error?.message || 'no result event').slice(0, 300) };
  }
  const blocks = events.flatMap((event) => (Array.isArray(event.message?.content) ? event.message.content : []));
  const call = blocks.find((block) => block.type === 'tool_use');
  if (call === undefined) return { live: 'inconclusive', detail: 'the model made no tool call' };
  if (call.name !== testCase.tool || !sameInput(testCase, project, call.input)) {
    return { live: 'inconclusive', detail: `the model called ${call.name} with ${JSON.stringify(call.input).slice(0, 200)}` };
  }
  const toolResult = blocks.find((block) => block.type === 'tool_result' && block.tool_use_id === call.id);
  const text = resultText(toolResult?.content);
  const marksWritten = await readdir(marks);
  const posts = [];
  for (const name of marksWritten.filter((entry) => entry.startsWith('post-'))) {
    posts.push(JSON.parse(await readFile(join(marks, name), 'utf8')));
  }
  const executed = posts.some((post) => post.tool_name === testCase.tool && sameInput(testCase, project, post.tool_input));
  const denied = (result.permission_denials ?? []).some((denial) => denial.tool_use_id === call.id);
  const observed = { executed, inPermissionDenials: denied, toolResult: text.replaceAll(project, '<project>').slice(0, 240) };
  return { live: classify(testCase, observed), ...observed };
}

/** `no-rule` agrees with either default outcome; what matters is that no rule was credited. */
function agrees(expected, live) {
  if (expected === 'ask-not-granted') return live === 'permission-not-granted';
  if (expected === 'no-rule') return live === 'ran' || live === 'permission-not-granted';
  return expected === live;
}

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}

async function main() {
  const { cases } = JSON.parse(await readFile(join(HERE, 'cases.json'), 'utf8'));
  const only = option('--only', null)?.split(',');
  const selected = only ? cases.filter((testCase) => only.includes(testCase.id)) : cases;
  for (const testCase of selected) assertCaseIsSafe(testCase);

  const evaluateRules = await loadEvaluator();
  const live = process.argv.includes('--run');
  const recorded = new Map();
  for (const file of option('--compare', '').split(',').filter(Boolean)) {
    for (const row of JSON.parse(await readFile(resolve(file), 'utf8')).rows) recorded.set(row.id, row.claudeCode);
  }
  if (live && recorded.size > 0) throw new Error('--run and --compare cannot be combined');
  if (live && selected.length > MAX_LIVE_CALLS) throw new Error(`refusing to make more than ${MAX_LIVE_CALLS} live calls`);
  const root = resolve(option('--workdir', await mkdtemp(join(tmpdir(), 'papertiger-conformance-'))));
  await mkdir(root, { recursive: true });
  const model = option('--model', 'haiku');
  const parallel = Number(option('--parallel', '4'));

  if (live) {
    console.error(`Making ${selected.length} live claude -p calls (model ${model}). This spends API usage.`);
  } else if (recorded.size === 0) {
    console.error('Dry run: no live calls. Pass --run to spend API usage and compare with Claude Code.');
  }

  const rows = new Array(selected.length);
  let next = 0;
  const worker = async () => {
    while (next < selected.length) {
      const index = next++;
      const testCase = selected[index];
      const project = join(root, testCase.id);
      const prediction = predict(evaluateRules, testCase, project);
      const row = { id: testCase.id, group: testCase.group, tool: testCase.tool, permissions: testCase.permissions, hook: testCase.hook ?? null, call: testCase.command ?? testCase.file, papertiger: prediction };
      if (recorded.has(testCase.id)) {
        const observed = recorded.get(testCase.id);
        row.claudeCode = 'executed' in observed ? { ...observed, live: classify(testCase, observed) } : observed;
      } else if (live) {
        row.claudeCode = await runLive(testCase, root, model);
      }
      if (row.claudeCode) {
        row.agree = ['inconclusive', 'harness-error'].includes(row.claudeCode.live) ? null : agrees(prediction.expected, row.claudeCode.live);
      }
      rows[index] = row;
      const verdict = row.claudeCode ? `${row.claudeCode.live} -> ${row.agree === null ? 'INCONCLUSIVE' : row.agree ? 'agree' : 'DISAGREE'}` : '';
      console.error(`${testCase.id.padEnd(28)} papertiger: ${prediction.expected.padEnd(16)} ${verdict}`);
    }
  };
  await Promise.all(Array.from({ length: live ? parallel : 1 }, worker));

  const report = { date: new Date().toISOString().slice(0, 10), model: live ? model : null, rows };
  if (live) {
    const version = await claude(['--version'], root);
    report.claudeCodeVersion = version.stdout.trim();
  }
  const out = option('--out', null);
  if (out) await writeFile(resolve(out), `${JSON.stringify(report, null, 2)}\n`);
  else console.log(JSON.stringify(report, null, 2));
  if (rows.some((row) => row.agree === false)) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`conformance: ${error.message}`);
    process.exitCode = 2;
  });
}
