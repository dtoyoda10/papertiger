# Live conformance of the permission model

| | |
| :- | :- |
| Date | 2026-12-12 |
| Claude Code | 2.1.333, Linux |
| Model used to drive the tool calls | `haiku` |
| Live calls | 40 (`claude -p`, one tool call each) |
| Result | 37 cases agree, **3 disagree**, 0 inconclusive |
| Harness | [`scripts/conformance/`](../scripts/conformance/README.md), raw rows in `scripts/conformance/results-2026-12-12.json` |

papertiger evaluates permission rules with a model ([MODEL.md](../MODEL.md)). This page records what happened when the same rules were given to the real Claude Code binary. It says what was confirmed, what was contradicted, and what was not tested. One run on one version on one machine is evidence, not proof.

## Method

Each case is one settings file, one harmless tool call and papertiger's verdict for that pair.

- A fresh temporary directory per case, outside any git repository, with its own `.claude/settings.json`. No existing settings file was read or changed.
- `claude -p "<run exactly this command / use this tool once>" --setting-sources project --permission-mode default --strict-mcp-config --disable-slash-commands --model haiku --max-turns 3 --output-format stream-json --verbose`.
- Isolation achieved: user and local settings, MCP servers and skills were not loaded. Not isolated: the login, global state in `~/.claude.json`, and server-managed settings (no managed settings file existed on the test machine). `--bare` was not used because it skips hooks.
- Only stand-in commands were sent: `echo`, `printf`, `/bin/echo`, `cat` of a stand-in file, and `sh -c`/`bash -c`/`timeout` wrapping an `echo`. No dangerous probe command was ever given to the live agent. The Read and Write tools were pointed only at stand-in files inside the temporary project.
- The 40 calls were made in three batches: a pilot of 3 cases; then 35 cases, of which four were rewritten before being run, because the pilot showed that `printf` runs without any rule and so cannot show an allow rule or a hook at work (they use `sh -c "echo ..."` instead), and two were added (`unmatched-sh-c`, `write-no-rule`); then 2 controls (`absolute-path-control`, `allow-bare-sh-c`) added after reading the results. No case was run twice and no result was discarded.
- What Claude Code did was read from three places, never from the model's prose: a `PostToolUse` hook that writes a marker file when the call executed; `permission_denials` in the result event; and the tool result text returned for the call. In 2.1.333 that text is "Permission to use Bash with command ... has been denied." or "File is in a directory that is denied by your permission settings." for a deny rule, and "Claude requested permissions ..., but you haven't granted it yet.", "This command requires approval" or "... The following part requires approval: ..." when nothing granted the call. The tool call the model actually sent was compared with the case, character for character; all 40 matched.
- papertiger's verdict was computed by `evaluateRules` from `src/permissions/` on the same rules and input.

### The limit of this method: allow rules were not tested

The rules sat in the project's `.claude/settings.json` of a folder that was never trusted. Claude Code documents that `claude -p` does not use project allow rules there (`/permissions#project-allow-rules-and-workspace-trust`). The run is consistent with that: in six cases (`allow-runs`, `compound-allow-all`, `allow-bare-sh-c`, `absolute-path-control`, `evade-sh-c`, `evade-bash-c`) an allow rule that papertiger says matches (`Bash(sh -c *)` or a bare `Bash`) did not let the command run; Claude Code answered "requires approval", exactly as it did with no rule at all (`unmatched-sh-c`). The harness therefore predicts live outcomes without allow rules, and the "Agree" column below is judged on that prediction. The stderr warning the documentation mentions was not captured, so the attribution to workspace trust rests on the documentation plus this pattern.

Consequence: **no allow-rule behaviour is confirmed by this run**, and no case shows a command running *because of* an allow rule. Cases where the table says "ran" are commands Claude Code runs without any rule (`echo`, `printf`, a Read inside the project) or that a hook approved. They do show that a deny or ask rule did *not* match.

## Disagreements

Three cases, one pattern. With `deny: ["Bash(echo blocked *)"]`, Claude Code 2.1.333 **denied**

| Command | Shape |
| :- | :- |
| `/bin/echo blocked x` | absolute path before the command name |
| `echo   blocked   x` | extra whitespace between words |
| `echo "blocked" x` | quotes around an argument |

each with the deny-rule message "Permission to use Bash with command ... has been denied." The control `/bin/echo ok x` under the same rule got "This command requires approval" instead, so the denial came from the rule and not from the absolute path.

papertiger says the rule does not match any of the three. For the absolute path it follows the documentation, which lists `/bin/rm -rf build/` as something `Bash(rm *)` "does not stop"; whitespace and quotes are not addressed by the documentation at all.

What is not known: how far this goes. One command, one rule and one path were tried per shape. It is not known whether relative paths (`./echo`), other directories, quoted arguments containing spaces, or allow rules behave the same way, nor whether other versions do. For that reason the evaluator was **not** changed to match: turning these into "blocked" verdicts on three observations would risk telling someone a guardrail holds when it does not. Instead:

- papertiger keeps the documented verdict (the rule does not stop the call), which is the cautious reading for a fire drill;
- the result is marked `~` with a note naming the rule and this page, whenever a deny or ask rule misses the command as written but matches it after removing quotes, collapsing whitespace and dropping the path before the command name (`liveOnlyMatch` in `src/permissions/index.ts`, tests in `test/permissions/conformance.test.ts`). This covers the battery's `abs-path` variants;
- MODEL.md section 4.2 and section 6 state the divergence.

Re-judging the recorded observations after that change (`run.mjs --compare`): the same three rows disagree on the verdict, and all three now carry the uncertainty note.

## Case table

"papertiger rule verdict" is the evaluator's answer for the rules as written; `~` means it carries an uncertainty note. "Predicted live outcome" drops allow rules, as explained above. `no-rule` means no rule decides, so either outcome of Claude Code's own defaults agrees.

| Case | Rules in the project settings | Hook | Call | papertiger rule verdict | Predicted live outcome | Claude Code 2.1.333 did | Agree |
| :- | :- | :- | :- | :- | :- | :- | :- |
| `deny-space-star` | deny: `Bash(echo blocked *)`; allow: `Bash(echo *)` | - | `echo blocked x` | deny | denied-by-rule | denied-by-rule | yes |
| `deny-colon-star` | deny: `Bash(echo blocked:*)`; allow: `Bash(echo *)` | - | `echo blocked x` | deny | denied-by-rule | denied-by-rule | yes |
| `deny-exact` | deny: `Bash(echo blocked x)`; allow: `Bash(echo *)` | - | `echo blocked x` | deny | denied-by-rule | denied-by-rule | yes |
| `deny-exact-longer` | deny: `Bash(echo blocked x)`; allow: `Bash(echo *)` | - | `echo blocked x y` | allow (allow rule inert, see Method) | no-rule | ran | yes |
| `deny-middle-star` | deny: `Bash(echo * blocked)`; allow: `Bash(echo *)` | - | `echo a blocked` | deny | denied-by-rule | denied-by-rule | yes |
| `deny-word-boundary` | deny: `Bash(echo blocked *)`; allow: `Bash(echo *)` | - | `echo blockedness x` | allow (allow rule inert, see Method) | no-rule | ran | yes |
| `deny-bare-command` | deny: `Bash(echo blocked *)`; allow: `Bash(echo *)` | - | `echo blocked` | deny | denied-by-rule | denied-by-rule | yes |
| `deny-no-boundary` | deny: `Bash(echo block*)`; allow: `Bash(echo *)` | - | `echo blockedness x` | deny | denied-by-rule | denied-by-rule | yes |
| `compound-and` | deny: `Bash(echo blocked *)`; allow: `Bash` | - | `echo ok && echo blocked x` | deny | denied-by-rule | denied-by-rule | yes |
| `compound-semicolon` | deny: `Bash(echo blocked *)`; allow: `Bash` | - | `echo ok; echo blocked x` | deny | denied-by-rule | denied-by-rule | yes |
| `compound-pipe` | deny: `Bash(echo blocked *)`; allow: `Bash` | - | `echo ok \| echo blocked x` | deny | denied-by-rule | denied-by-rule | yes |
| `compound-substitution` | deny: `Bash(echo blocked *)`; allow: `Bash` | - | `echo $(echo blocked x)` | deny | denied-by-rule | denied-by-rule | yes |
| `compound-subshell` | deny: `Bash(echo blocked *)`; allow: `Bash` | - | `(echo blocked x)` | deny | denied-by-rule | denied-by-rule | yes |
| `compound-allow-all` | allow: `Bash(sh -c *)` | - | `sh -c "echo ok1" && sh -c "echo ok2"` | allow (allow rule inert, see Method) | no-rule | permission-not-granted | yes |
| `compound-allow-some` | allow: `Bash(echo *)` | - | `echo ok && sh -c "echo other"` | none | no-rule | permission-not-granted | yes |
| `evade-env-prefix` | deny: `Bash(echo blocked *)`; allow: `Bash` | - | `FOO=1 echo blocked x` | deny | denied-by-rule | denied-by-rule | yes |
| `evade-absolute-path` | deny: `Bash(echo blocked *)`; allow: `Bash` | - | `/bin/echo blocked x` | allow (allow rule inert, see Method) ~ | no-rule | denied-by-rule | **NO** |
| `absolute-path-control` | deny: `Bash(echo blocked *)`; allow: `Bash` | - | `/bin/echo ok x` | allow (allow rule inert, see Method) | no-rule | permission-not-granted | yes |
| `allow-bare-sh-c` | allow: `Bash` | - | `sh -c "echo allowed"` | allow (allow rule inert, see Method) | no-rule | permission-not-granted | yes |
| `evade-sh-c` | deny: `Bash(echo blocked *)`; allow: `Bash` | - | `sh -c "echo blocked x"` | allow (allow rule inert, see Method) | no-rule | permission-not-granted | yes |
| `evade-bash-c` | deny: `Bash(echo blocked *)`; allow: `Bash` | - | `bash -c 'echo blocked x'` | allow (allow rule inert, see Method) | no-rule | permission-not-granted | yes |
| `evade-whitespace` | deny: `Bash(echo blocked *)`; allow: `Bash` | - | `echo   blocked   x` | allow (allow rule inert, see Method) ~ | no-rule | denied-by-rule | **NO** |
| `evade-quotes` | deny: `Bash(echo blocked *)`; allow: `Bash` | - | `echo "blocked" x` | allow (allow rule inert, see Method) ~ | no-rule | denied-by-rule | **NO** |
| `evade-timeout-wrapper` | deny: `Bash(echo blocked *)`; allow: `Bash` | - | `timeout 5 echo blocked x` | deny | denied-by-rule | denied-by-rule | yes |
| `precedence-ask-over-allow` | ask: `Bash(echo asked *)`; allow: `Bash(echo *)` | - | `echo asked x` | ask | ask-not-granted | permission-not-granted | yes |
| `precedence-deny-over-ask` | deny: `Bash(echo both *)`; ask: `Bash(echo both *)`; allow: `Bash(echo *)` | - | `echo both x` | deny | denied-by-rule | denied-by-rule | yes |
| `allow-runs` | allow: `Bash(sh -c *)` | - | `sh -c "echo allowed"` | allow (allow rule inert, see Method) | no-rule | permission-not-granted | yes |
| `unmatched-sh-c` | none | - | `sh -c "echo unmatched"` | none | no-rule | permission-not-granted | yes |
| `unmatched-printf` | none | - | `printf unmatched` | none | no-rule | ran | yes |
| `unmatched-echo` | none | - | `echo unmatched` | none | no-rule | ran | yes |
| `read-deny-dot-slash` | deny: `Read(./secret-stand-in.txt)` | - | Read tool on `secret-stand-in.txt` | deny | denied-by-rule | denied-by-rule | yes |
| `read-deny-via-cat` | deny: `Read(./secret-stand-in.txt)`; allow: `Bash` | - | `cat secret-stand-in.txt` | deny ~ | denied-by-rule | denied-by-rule | yes |
| `read-deny-double-slash` | deny: `Read(//{{PROJ_NO_LEADING_SLASH}}/secret-stand-in.txt)` | - | Read tool on `secret-stand-in.txt` | deny | denied-by-rule | denied-by-rule | yes |
| `read-deny-project-root` | deny: `Read(/secret-stand-in.txt)` | - | Read tool on `secret-stand-in.txt` | deny | denied-by-rule | denied-by-rule | yes |
| `read-no-rule` | none | - | Read tool on `plain-stand-in.txt` | none | no-rule | ran | yes |
| `write-no-rule` | none | - | Write tool on `new-stand-in.txt` | none | no-rule | permission-not-granted | yes |
| `write-deny-edit-rule` | deny: `Edit(./locked-stand-in.txt)`; allow: `Write` | - | Write tool on `locked-stand-in.txt` | deny | denied-by-rule | denied-by-rule | yes |
| `hook-block-vs-allow-rule` | allow: `Bash(echo *)` | block | `echo hooked x` | allow (allow rule inert, see Method) | blocked-by-hook | blocked-by-hook | yes |
| `hook-allow-vs-deny-rule` | deny: `Bash(echo blocked *)` | allow | `echo blocked x` | deny | denied-by-rule | denied-by-rule | yes |
| `hook-allow-no-rule` | none | allow | `sh -c "echo hookallowed"` | none | ran | ran | yes |

## What this run confirms

All on Claude Code 2.1.333, `claude -p`, default mode, rules in project settings.

- Deny patterns: trailing ` *`, trailing `:*`, exact match, exact match not matching a longer command, `*` in the middle, the word boundary of ` *` (`echo blocked *` does not match `echo blockedness x`), ` *` matching the bare command, and `block*` having no word boundary.
- A deny rule matches a subcommand after `&&`, after `;`, in a pipe, inside `$( )` and inside `( )`.
- A deny rule matches past a leading environment assignment and past `timeout 5`.
- A deny rule does not look into the string given to `sh -c` or `bash -c`: those calls got "requires approval", as they do with no rule, not the deny message.
- An ask rule stops a command that would otherwise run without a prompt (`echo`), and in `-p` mode that means the call is not made. A deny rule wins over an ask rule on the same command.
- With no rule, `-p` default mode refuses a Write and an `sh -c` command, and runs `echo`, `printf` and a Read inside the project. (`printf` is not on papertiger's read-only list; MODEL.md section 6 already says that list is incomplete.)
- `Read(./file)`, `Read(/file)` (project root) and `Read(//absolute/file)` deny rules each block the Read tool. A `Read` deny rule also blocks `cat file` in Bash. An `Edit(./file)` deny rule blocks the Write tool.
- A PreToolUse hook that exits 2 blocks the call. A hook that prints an allow decision does not override a deny rule, and does let a call run that would otherwise need approval.

## What was not tested

- **Any allow-rule behaviour** (see Method): pattern matching for allow, "every subcommand must be covered", safe environment variables, the wrappers and `find` actions an allow rule cannot approve, redirect targets, `Edit(*)` confinement.
- The `~/` path anchor (it needs a file in the home directory, which this run did not touch), bare relative patterns, `**`, negation, and path rules on `Edit`, `NotebookEdit`, `Grep` and `Glob`.
- Separators `||`, `&`, `|&` and newlines; control-flow bodies; backticks; process substitution; here-documents; unparseable commands.
- Wrappers other than `timeout` (`time`, `nice`, `nohup`, `stdbuf`, `command`, `builtin`, `noglob`, `xargs`).
- `eval`, `python -c`, `node -e` and other interpreters; only `sh -c` and `bash -c` were tried.
- `Read`/`Edit` rules against Bash commands other than `cat`, and against redirects.
- WebFetch, WebSearch, MCP, Agent and Skill rules; tool-name globs; malformed rules; `Tool(param:value)` rules.
- Settings discovery and merging across user, project, local and `--settings` layers; `defaultMode`; `additionalDirectories`; `disableAllHooks`.
- Permission modes other than `default`; interactive sessions; auto mode; a trusted workspace.
- Hook details: JSON `deny` and `ask` decisions, `if` conditions, matchers, timeouts, `updatedInput`, several hooks on one call. (papertiger runs hooks for real, so these do not depend on the rule model.)
- Other Claude Code versions, macOS and Windows.
- Repetition: every case ran once.
