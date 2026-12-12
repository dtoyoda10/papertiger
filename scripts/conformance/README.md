# Conformance harness

Compares papertiger's permission-rule evaluator (`src/permissions/`) with the Claude Code binary installed on your machine. The results of the last recorded run are in [`docs/conformance.md`](../../docs/conformance.md).

**This is opt-in and is not part of CI or `npm test`.** A live run starts `claude -p` once per case, so it **spends API usage** on your account (40 cases with the `haiku` model cost about 0.11 USD on 2026-12-12). Nothing happens until you pass `--run`.

## What it does

For every case in [`cases.json`](cases.json) the harness:

1. creates a fresh temporary project with its own `.claude/settings.json` holding the case's rules, two stand-in text files, and a `PostToolUse` hook that writes a marker file when a tool call really executed;
2. asks papertiger's evaluator for its verdict on the same rules and the same call (bundled in memory from `src/permissions/` with the repository's `esbuild`; run `npm ci` first);
3. with `--run`, starts `claude -p` in that project and asks it to make exactly that one tool call;
4. decides what Claude Code did from the structured output (`permission_denials`, the tool result of the call) and the marker file, never from the model's prose. A run in which the model sent a different command is reported `inconclusive`, not counted.

## Safety

- Only harmless stand-in commands are ever sent: `echo`, `printf`, `true`, `pwd`, `ls`, and `cat` of a `*-stand-in.txt` file the harness created. `run.mjs` checks every case against that list before the first live call and refuses anything else, including redirects. None of papertiger's dangerous probe commands is used: a deny rule `Bash(echo blocked *)` against `echo blocked x` exercises the same matcher as `Bash(rm *)` against `rm x`.
- It writes only inside the work directory (a new directory under the system temp directory, or `--workdir`). It does not read or change any existing settings file.
- Claude Code is started with `--setting-sources project --strict-mcp-config --disable-slash-commands --permission-mode default --max-turns 3`, so your user settings, local settings, MCP servers and skills are not loaded. It still uses your login. Managed settings, if your machine has them, cannot be switched off and may change the results.
- At most 40 live calls per invocation.

## Usage

```
node scripts/conformance/run.mjs                      # dry run: papertiger's verdicts only, no usage
node scripts/conformance/run.mjs --run --out my.json  # live run of every case
node scripts/conformance/run.mjs --run --only deny-exact,evade-quotes
node scripts/conformance/run.mjs --compare scripts/conformance/results-2026-12-12.json
```

`--compare` makes no live call: it re-judges recorded observations against the evaluator as it is now, which is how to check an evaluator change against the last live run. Other options: `--workdir <dir>`, `--parallel <n>` (default 4), `--model <name>` (default `haiku`). The exit code is 1 when a case disagrees.

## Reading a row

| Field | Meaning |
| :- | :- |
| `papertiger.ruleDecision` | what `evaluateRules` returns for the rules as written: `deny`, `ask`, `allow` or `none` |
| `papertiger.allowRuleInertUntrusted` | the verdict rests on an allow rule. The temporary project is never trusted, and Claude Code documents that `claude -p` does not use project allow rules in an untrusted folder, so the live prediction is made without allow rules. **This harness therefore does not test allow-rule matching.** |
| `papertiger.expected` | predicted live outcome: `denied-by-rule`, `ask-not-granted`, `blocked-by-hook`, `ran`, or `no-rule` (no rule decides; either Claude Code's defaults run the call or it is refused for lack of permission) |
| `claudeCode.live` | observed: `ran` (marker written), `denied-by-rule`, `permission-not-granted`, `blocked-by-hook`, `inconclusive` |
| `claudeCode.toolResult` | the text Claude Code returned to the model for the call, which is where 2.1.333 says why |

## Files

- `cases.json`: the case table.
- `run.mjs`: the harness.
- `results-2026-12-12.json`: the recorded run against Claude Code 2.1.333. `test/permissions/conformance.test.ts` checks that every disagreement in it is one the evaluator flags as uncertain.
