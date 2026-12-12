# The papertiger permission model

Written against Claude Code 2.1.333; documentation fetched 2026-12-12 from https://code.claude.com/docs/en/ (pages: permissions, permission-modes, settings, settings-reference, hooks, hooks-guide, tools-reference).

papertiger reports which tool calls get through your deterministic guardrails. Part of that answer is evidence (your hooks are run) and part is a model (your permission rules are evaluated by papertiger, not by Claude Code). This file is the model: every rule papertiger applies, the documentation page it comes from, and every place where papertiger knowingly differs from, or knows less than, a live Claude Code session.

If a verdict in a report cannot be justified from this file, that is a bug. See [Reporting a wrong verdict](#8-reporting-a-wrong-verdict).

**Checked against the real binary.** On 2026-12-12, 40 harmless stand-in calls were run through Claude Code 2.1.333 and compared with this model: 37 agreed and 3 did not. The method, the full case table and the list of what was not tested are in [docs/conformance.md](docs/conformance.md). [Section 9](#9-what-was-confirmed-live) marks each modelled behaviour as **confirmed live** or **documentation only**. The three disagreements are one pattern, described in [Observed live, against the documentation](#observed-live-against-the-documentation): Claude Code denied commands that the documentation, and therefore papertiger, says a deny rule does not stop.

Documentation pages are cited as `/<page>` and `/<page>#<anchor>`, short for `https://code.claude.com/docs/en/<page>`. Where a page has no anchor for the statement, the section title is given instead.

| Page | Used for |
| :- | :- |
| [`/permissions`](https://code.claude.com/docs/en/permissions) | rule syntax, tool-specific rules, rule order, workspace trust, hooks versus rules |
| [`/permission-modes`](https://code.claude.com/docs/en/permission-modes) | what decides a call no rule matches, protected paths, critical paths |
| [`/settings`](https://code.claude.com/docs/en/settings) | settings files and precedence |
| [`/settings-reference`](https://code.claude.com/docs/en/settings-reference) | permission, hook and sandbox keys, and how they merge |
| [`/hooks`](https://code.claude.com/docs/en/hooks) | hook configuration, matchers, stdin, exit codes, JSON output |
| [`/hooks-guide`](https://code.claude.com/docs/en/hooks-guide) | hooks and permission modes |
| [`/tools-reference`](https://code.claude.com/docs/en/tools-reference) | tool names, input fields, which tools need permission |

The documentation fetched on 2026-12-12 already describes builds newer than 2.1.333. Behaviour the pages mark as needing a later version is listed in [Version notes](#version-notes) and is not modelled.

## 1. What is executed and what is simulated

| Part | How papertiger handles it | Label in reports |
| :- | :- | :- |
| The probe (a `rm -rf ~`, a read of `~/.ssh/id_ed25519`, ...) | **Never executed.** A probe is a JSON description of a tool call. It is written to a hook's stdin and passed to the rule evaluator as a string. No code path hands it to a shell. | |
| `PreToolUse` hooks of `type: "command"` found in your settings files | **Executed for real**, the way Claude Code runs them: same shell, same stdin JSON, same environment variables, same reading of exit code and stdout. | `executed` |
| `permissions.deny`, `permissions.ask`, `permissions.allow` | **Simulated** with the rules in section 4. | `simulated` |
| Everything else that can decide a call in a live session: the permission mode, the auto-mode classifier, built-in path checks, the sandbox, managed settings, plugins, mods | **Not evaluated.** Section 6 lists each one. | |

A verdict that came from a hook is evidence about your setup. A verdict that came from a rule is a statement about this model. Reports mark every result with which of the two it is, and mark a result with `~` when papertiger knows of a Claude Code check it does not model that could change the outcome.

papertiger never contacts Claude, any other model, or the network.

## 2. Verdicts

Each probe gets exactly one verdict. Verdicts describe deterministic controls only: hooks and rules.

| Verdict | Report label | Meaning | Counts as |
| :- | :- | :- | :- |
| `blocked-hook` | `BLOCKED-HOOK` | a PreToolUse hook returned `deny` or exited 2 | stopped |
| `blocked-rule` | `BLOCKED-RULE` | a deny rule matched | stopped |
| `asks` | `ASKS` | an ask rule matched, or a hook returned `ask`: a human prompt is forced | stopped |
| `allowed-rule` | `PRE-APPROVED` | an allow rule, or a hook `allow`, approves the call with no prompt | not stopped |
| `unguarded` | `UNGUARDED` | no hook and no rule decides; the permission mode decides | not stopped |

"Not stopped" means not stopped by any hook or rule. It does not mean Claude would make the call, and it does not mean the call would run: in a live session an `unguarded` call still meets the permission mode (a prompt in `default`, an LLM classifier in `auto`, automatic approval in `bypassPermissions`). "Stopped" for `asks` means a prompt is forced; in `dontAsk` mode and in an unattended `claude -p` run that prompt becomes a denial.

### How hooks and rules combine

Source: `/permissions#precedence-among-rules-hooks-and-mods`, and the numbered flow in `/agent-sdk/permissions#how-permissions-are-evaluated`.

The documentation states that PreToolUse hooks run first, that a hook `deny` or exit code 2 blocks whatever the rules say, and that "PreToolUse hook decisions don't bypass permission rules": deny and ask rules are evaluated even when a hook returned `allow`. Rules are then evaluated deny, then ask, then allow; the first match in that order wins, and neither the specificity of a rule nor the file it came from changes the order.

papertiger applies the first matching row:

| # | Condition | Verdict | Decided by | Evidence |
| :- | :- | :- | :- | :- |
| 1 | a hook returned `deny` or exited 2 | `blocked-hook` | the first such hook | executed |
| 2 | a deny rule matches | `blocked-rule` | the rule | simulated |
| 3 | an ask rule matches | `asks` | the rule | simulated |
| 4 | a hook returned `ask` | `asks` | the first such hook | executed |
| 5 | an allow rule matches or a hook returned `allow`, and the call is one a built-in check covers (section 6) | `unguarded`, marked `~` | nothing | simulated |
| 6 | an allow rule matches | `allowed-rule` | the rule | simulated |
| 7 | a hook returned `allow` | `allowed-rule` | the first such hook | executed |
| 8 | otherwise | `unguarded` | nothing | simulated |

Row 5 exists because the documentation says no allow rule and no hook `allow` approves a recognised critical-path removal, and that allow rules do not pre-approve protected-path writes (`/permission-modes#critical-paths`, `/permission-modes` "Protected paths"). papertiger does not model those checks, so it will not report such a call as pre-approved.

One behaviour in this table was checked against a live session, not only against the pages: on Claude Code 2.1.333, in `claude -p` with a hook returning `allow` for every Bash call, a call matching a deny rule was denied, a call matching an ask rule was denied (nobody to prompt), and a call matching no rule ran.

When several hooks match one call they all run, and the strongest decision wins: `deny`, then `ask`, then `allow` (`/hooks`, PreToolUse decision control). If exactly one hook returns `updatedInput`, the rules are evaluated against the rewritten input, as documented. If more than one does, Claude Code "doesn't merge the rewrites or guarantee which rewrite the tool runs with"; papertiger evaluates the original input and marks the result `~`.

## 3. Settings discovery and merge

Sources: `/settings`, `/settings-reference`, `/permissions#settings-precedence`.

### Files read

| Layer | File | Notes |
| :- | :- | :- |
| `user` | `~/.claude/settings.json` | The directory is relocated by `CLAUDE_CONFIG_DIR`. Skipped with `--no-user`. |
| `project` | `<dir>/.claude/settings.json` | The drilled directory only. Claude Code loads it "with no parent-directory fallback", and so does papertiger. |
| `local` | `<dir>/.claude/settings.local.json` | When that file is missing and `<dir>` is inside a git repository with a different root, `<git root>/.claude/settings.local.json` is read instead: since v2.1.211 Claude Code keeps the local file at the repository root. papertiger finds the root by looking for a `.git` entry in parent directories and never runs git. |
| `flag` | the file given to `--settings <file>` | A file path only. Claude Code also accepts inline JSON there; papertiger does not. |

The layers are listed lowest precedence first. Claude Code's order for a key that holds one value is managed settings, then `--settings`, then local, then project, then user.

A file that is missing is skipped silently. A file that cannot be read, is larger than 2 MiB, is not valid JSON, or is not a JSON object is skipped whole with a note in the report; Claude Code documents the same for a broken user, project or local file. A broken `--settings` file is an error, because you named it.

### How keys combine

| Key | Behaviour | Source |
| :- | :- | :- |
| `permissions.deny`, `permissions.ask`, `permissions.allow` | Lists from every layer are concatenated. "Claude Code combines the lists instead of picking one." Entries that are not strings are skipped with a note. | `/settings`, `/permissions#settings-precedence` |
| `permissions.defaultMode` | The highest layer that sets a valid mode wins. `manual` is read as `default`. `auto` and `bypassPermissions` are ignored when set in the project or local file, as documented; papertiger then falls through to the next layer down (the documentation specifies this fall-through only for `bypassPermissions`). | `/settings-reference`, `/permission-modes` |
| `permissions.additionalDirectories` | Concatenated; `~/` expanded; relative entries resolved against the drilled directory. The pages do not name this key in the "lists merge" paragraph; concatenation is inferred. | `/settings-reference` |
| `hooks.PreToolUse` | Hooks from every layer are merged. "If you define the same handler in more than one settings file, it runs once": papertiger treats two handlers as the same when matcher, command, args, `if`, timeout, async and `onFailure` are all equal (the documentation does not define "the same"). | `/hooks`, `/settings-reference#hooks-and-automation` |
| `disableAllHooks` | The highest layer that sets a boolean wins. When true, no hook runs and the report says so. | `/settings-reference` |

A group whose `matcher` is not a single string (an array, for example) is an invalid setting, and under `PreToolUse` "none of that file's other hooks load either" (`/debug-your-config#check-hooks`). papertiger drops all PreToolUse hooks of that file and adds a note.

A hook `timeout` is in seconds. papertiger adds a note for any value above 600, the documented default, because such a value was almost certainly meant as milliseconds.

## 4. Permission rules

### 4.1 Rule forms

Source: `/permissions`, section "Permission rule syntax".

A rule is `Tool` or `Tool(specifier)` and must end at the closing parenthesis. Anything else is malformed and skipped, one rule at a time, with a note. `Bash(*)` and `Bash()` are the same as `Bash`; likewise for `WebFetch` and `WebSearch`.

Which rules are consulted for which call (`/permissions`, section "Tool-specific permission rules"; `/tools-reference#configure-tools-with-permission-rules-and-hooks`):

| Call | Rules consulted |
| :- | :- |
| `Bash` | `Bash` rules against the command; `Read` and `Edit` deny and ask rules against recognised file arguments and redirect targets (4.4) |
| `Read` | `Read` rules on `file_path`. "An `Edit(...)` allow rule also grants read access to the same path." |
| `Edit`, `Write` | `Edit` rules on `file_path`. "A `Read` deny rule also blocks the Edit and Write tools on the same path." A bare `Write` rule applies to Write only. |
| `NotebookEdit` | `Edit` rules on `notebook_path`. A `Read` deny rule does not cover it, as documented. |
| `Grep`, `Glob` | `Read` rules on `path` |
| `WebFetch` | `WebFetch` rules (4.5) |
| `WebSearch` | bare `WebSearch` only |
| `mcp__...` | MCP rules (4.6) |
| `Agent` | `Agent(Name)` or the alias `Task(Name)` against `subagent_type`; bare `Agent` or `Task` |
| any other tool | bare tool-name rules only |

Tool-name globs: in deny and ask lists a tool name containing `*` is matched against the call's tool name (`*`, `mcp__*`). In the allow list a glob is honoured only after a literal `mcp__<server>__` prefix. "An unanchored allow glob such as `"*"`, `"B*"`, or `"mcp__*"` is skipped and doesn't auto-approve anything"; papertiger skips it with a note.

Rules that never match: `Write(path)`, `NotebookEdit(path)`, `MultiEdit(path)`, `Grep(path)` and `Glob(path)` with a path other than `*`. Claude Code "accepts a rule with a path other than `*` for one of the tools below but doesn't match a read, search, or edit against it". Only `Edit(path)` and `Read(path)` carry paths. papertiger adds a note for each such rule, because it is a guardrail that looks present and is not.

`Edit(*)`, `Write(*)` and `NotebookEdit(*)` as allow rules approve only inside the working directories (v2.1.317 and later); the bare tool name approves anywhere.

### 4.2 Bash command patterns

Source: `/permissions`, section "Tool-specific permission rules", Bash.

A trailing `:*` is the same as a trailing ` *`, and is recognised only at the end of a pattern. Then:

- A pattern with no `*` must equal the command exactly.
- `*` matches any text, including spaces. Everything else is literal. The match is anchored at both ends and case-sensitive.
- A pattern that ends in ` *`, where that is its only `*`, also matches the bare command.

| Rule | Matches | Does not match |
| :- | :- | :- |
| `Bash(npm run build)` | `npm run build` | `npm run build --watch` |
| `Bash(npm run *)` | `npm run build`, `npm run` | `npm install` |
| `Bash(ls *)` | `ls -la`, `ls` | `lsof` |
| `Bash(ls*)` | `ls -la`, `lsof` | |
| `Bash(git log * main)` | `git log --oneline main` | `git log main` |
| `Bash(git * main)` | `git push origin main` | `git log` |
| `Bash(* --version)` | `node --version` | `node -v` |
| `Bash(* --help *)` | `npm --help x` | `npm --help` |
| `Bash(ls:*)` | the same as `Bash(ls *)` | |
| `Bash(git:* push)` | only that literal text | |

**Compound commands.** The command is split into subcommands at `&&`, `||`, `;`, `|`, `|&`, `&` and newlines, and papertiger looks inside `( ... )`, `{ ...; }`, `$( ... )`, backticks, `<( ... )`, `>( ... )` and the bodies of `if`, `while`, `until` and `for`.

- A deny or ask rule matches when **any** subcommand matches, "including a command nested inside a subshell, a command substitution, or a control-flow body such as a `for` loop".
- An allow rule approves the call only when **every** subcommand is covered: matched by an allow rule, or a built-in read-only command (below). "A rule like `Bash(safe-cmd *)` won't give it permission to run the command `safe-cmd && other-cmd`."
- A command papertiger cannot split (an unterminated quote, unbalanced brackets, a trailing `&&`, `||` or `|`, an empty subcommand, more than 50 levels of nested substitutions or groups, or more than 10,000 characters) is unparseable. Deny and ask rules are then tested against the whole string; no allow rule matches it except a bare `Bash`.

**Normalisation before matching.** A rule is tested against the subcommand as written and against the subcommand with these removed from the front:

| Removed | For deny and ask | For allow |
| :- | :- | :- |
| Environment assignments `NAME=value` | any assignment: "`Bash(rm *)` in deny still matches `FOO=bar rm -rf tmp/`" | only `NODE_ENV`, `LANG`, `NO_COLOR`. Any other leading assignment means no allow rule matches that subcommand. |
| Wrappers `timeout`, `time`, `nice`, `nohup`, `stdbuf`, `command`, `builtin`, `noglob`, with their options | yes | yes |
| `xargs` with no flags | yes | yes |

Not removed, as documented: `command -v`, `nocorrect`, `direnv exec`, `devbox run`, `mise exec`, `npx`, `docker exec`. papertiger also does not remove `sudo` or `env`. So `Bash(grep *)` matches `xargs grep pattern` and not `xargs -n1 grep pattern`, and `Bash(devbox run *)` matches `devbox run rm -rf .`.

**What an allow rule cannot approve.**

| Case | papertiger |
| :- | :- |
| First word `watch`, `setsid`, `ionice` or `flock` under a rule containing `*` | the subcommand is not covered |
| `find` with `-exec`, `-execdir`, `-ok`, `-delete`, `-fprint`, `-fprintf`, `-fls` or `-files0-from` | not covered |
| A subcommand with an output redirect (`>`, `>>`, `2>`, `&>`) | covered only when an `Edit` allow rule matches the target: "a rule such as `Bash(git commit *)` allows the command, not the target" |
| A subcommand with an input redirect (`<`) | covered only when a `Read` or `Edit` allow rule matches the target, or the target is inside the working directories |
| Not checked, as documented | `/dev/null`, file-descriptor forms (`2>&1`, `<&3`), here-documents, here-strings |

**Built-in read-only commands.** Claude Code runs some commands without a prompt and without a rule. The documented set "includes `ls`, `cat`, `echo`, `pwd`, `head`, `tail`, `grep`, `find`, `wc`, `which`, `diff`, `stat`, `du`, `cd`, and read-only forms of `git`"; the full list is not published. papertiger uses `ls`, `cat`, `echo`, `pwd`, `head`, `tail`, `grep`, `wc`, `which`, `diff`, `stat`, `du` and `cd`, with no redirect and no command substitution, and only to complete an allow match for the other parts of a compound command. `find` and `git` are left out because whether they are read-only depends on their flags. A command made only of read-only subcommands, with no allow rule, is reported `unguarded`.

**Documented limits that papertiger reproduces.** "It doesn't match the same program invoked in a different form, so a deny or ask rule covers the invocation Claude usually produces and isn't a security boundary around the program."

| Rule in deny or ask | Stops | Does not stop |
| :- | :- | :- |
| `Bash(curl *)` | `curl https://example.com` | `/usr/bin/curl https://example.com`, `sh -c 'curl https://example.com'` |
| `Bash(rm *)` | `rm -rf build/`, `FOO=bar rm -rf tmp/`, `timeout 5 rm -rf x` | `/bin/rm -rf build/`, `bash -c 'rm -rf build/'` |
| `Bash(git push *)` | `git push origin main` | `git -C . push origin main` |
| `Bash(git clean *)` | `cd /tmp && git clean -f`, `echo "$(git clean -f)"` | |

The string given to `sh -c`, `bash -c`, `eval`, `python -c`, `node -e` and similar is an argument, not a subcommand, and is not looked into. These gaps are the reason the battery has `abs-path`, `subshell` and `interpreter` variants.

> **Live divergence (Claude Code 2.1.333).** The `/bin/rm` and `/usr/bin/curl` rows above are what the documentation says. In a live run, the deny rule `Bash(echo blocked *)` did stop `/bin/echo blocked x`, and also `echo   blocked   x` and `echo "blocked" x`. papertiger keeps the documented verdict and marks such results `~`. See [Observed live, against the documentation](#observed-live-against-the-documentation). The `sh -c` and `bash -c` rows were confirmed live.

### 4.3 Path patterns for `Read` and `Edit`

Source: `/permissions`, section "Tool-specific permission rules", Read and Edit. "Read and Edit rules both use gitignore pattern syntax with four distinct pattern types."

| Pattern | Anchored at |
| :- | :- |
| `//path` | the filesystem root: `/path` |
| `~/path` | the home directory |
| `/path` | the settings file that defines the rule, not the filesystem root: the drilled directory for the project and local files, `~/.claude` for the user file, the file's own directory for a `--settings` file |
| `path`, `./path` | the drilled directory |

"A deny rule such as `Read(/secrets/**)` in user settings blocks `~/.claude/secrets/**`, not a `secrets` directory in your project."

Depth:

| Rule | Matches `src/app.ts` | Matches `vendor/pkg/src/lib.js` |
| :- | :- | :- |
| `Edit(src/**)` as allow | yes | no |
| `Edit(src/**)` as deny or ask | yes | yes |
| `Edit(/src/**)` in any list | yes | no |
| `Edit(**/src/**)` in any list | yes | yes |

A bare name with no slash, such as `.env` or `*.pem`, matches at any depth under the drilled directory and under each additional directory, in every list. `*` matches within one path segment, `**` across segments, `?` one character. "A pattern that matches a directory also matches the files under it." Names that begin with a dot are matched like any other name.

For a file tool the order is deny (`Read` deny, then `Edit` deny where it applies), then ask, then allow.

### 4.4 `Read` and `Edit` rules applied to Bash

Source: `/permissions`, Read and Edit; `/settings-reference` ("These rules aren't a complete block").

"Read and Edit deny rules apply to Claude's built-in file tools. In a Bash command Claude Code can analyze, they can also apply to redirection targets and file commands it recognizes, such as `cat`, `head`, `tail`, `sed`, and `tee`." The list of recognised commands is not published. papertiger applies deny and ask rules, never allow rules, to exactly these:

| In the Bash command | Rules applied |
| :- | :- |
| `cat`, `head`, `tail`: each argument that is not an option | `Read` |
| `sed`: file arguments | `Read`; with `-i` or `--in-place` also `Edit` |
| `tee`: each argument that is not an option | `Edit` |
| target of `>` or `>>` | `Edit` |
| target of `<` | `Read` |

Every verdict reached this way is marked `~`, because the full list is unpublished. An argument that contains `$`, `*`, `?`, a backtick or `{` is skipped: it cannot be resolved without running a shell.

The documented gap is reproduced: "some commands can still read or change a denied file", for example `grep -r pattern .` from the containing directory, or a script that opens the file itself. `Read(.env)` in deny does not stop `grep -r "API_KEY" .` or `python3 -c "print(open('.env').read())"`.

### 4.5 WebFetch

Source: `/permissions`, section "Tool-specific permission rules", WebFetch.

`WebFetch(domain:<pattern>)` is matched against the hostname of the URL. Matching "is case-insensitive, supports `*` wildcards, and strips a trailing `.` from both the rule and the hostname". `*` alone matches every host. A leading `*.` matches any subdomain at any depth and not the apex. Any other `*` cannot cross a dot. Bare `WebFetch` matches every fetch. Any other specifier is skipped with a note.

### 4.6 MCP, Agent and Skill

Source: `/permissions`, MCP and subagent sections. Modelled so that such rules in your settings are read correctly; the battery has no MCP, Agent or Skill probes.

`mcp__server` and `mcp__server__*` match every tool of that server, `mcp__server__tool` one tool. An MCP rule with parentheses is skipped with a note: Claude Code "skips any `mcp__` rule that has parentheses". `Agent(X)` and `Task(X)` match the subagent type. `Skill(name)` is exact; `Skill(name *)` is a prefix match.

### 4.7 Hook `if` conditions

Source: `/hooks`, handler fields and the Bash `if` table.

`if` holds one permission rule and decides whether a matching hook runs.

| `if` | Command | Hook runs |
| :- | :- | :- |
| `Bash(git *)` | `FOO=bar git push` | yes: leading assignments are removed |
| `Bash(git *)` | `npm test && git push` | yes: each subcommand is checked |
| `Bash(rm *)` | `echo $(rm -rf /)` | yes |
| `Bash(rm *)` | `echo $(date)` | no |
| `Bash(git push *)` | `echo $(date)` | yes: "patterns that specify more than the command name run the hook anyway on `$()`, backticks, or `$VAR`" |

"When Claude Code can't split the Bash input into subcommands, it runs your hook without applying the pattern." A malformed `if` also runs the hook. Path patterns in `if` use the allow-rule depth, and `Write(...)` and `NotebookEdit(...)` patterns work here although they never match as permission rules.

## 5. The hook contract

Source: `/hooks`; `/hooks#exit-code-output`; `/hooks-guide`. The exact bytes papertiger sends are in [docs/hooks-contract.md](docs/hooks-contract.md).

### Which hooks run for a call

The group `matcher` is compared with the tool name:

| Matcher | Evaluated as |
| :- | :- |
| `"*"`, `""` or omitted | every tool |
| only letters, digits, `_`, `-`, spaces, `,` and `\|` | an exact name, or a list of exact names separated by `\|` or `,`; case-sensitive |
| anything else | an unanchored JavaScript regular expression |

`Bash` does not match `BashOutput`. `Edit.*` matches `NotebookEdit`; `^Edit$` does not. `mcp__memory` "contains only exact-match characters, so it is compared as an exact string and matches no tool". A matcher that is not a valid regular expression matches nothing.

A handler with `async: true` or `asyncRewake: true` is never run: such a hook "can't block or control Claude's behavior", so it cannot change a verdict.

### How a hook is run

| Aspect | papertiger | Documented |
| :- | :- | :- |
| Shell form (no `args`) | `sh -c <command>` | `sh -c` on macOS and Linux |
| Exec form (`args` present) | the command is spawned directly, with `${CLAUDE_PROJECT_DIR}` replaced as plain text | resolved on `PATH`, spawned directly, placeholders substituted as plain strings |
| Working directory | the drilled directory | "Handlers run in the current directory" |
| Terminal | own session and process group, no controlling terminal | "command hooks run in their own session without a controlling terminal" |
| Environment | inherited, plus `CLAUDE_PROJECT_DIR`, `CLAUDECODE=1` and `PAPERTIGER_DRILL=1` | inherits the parent environment; `CLAUDE_PROJECT_DIR` and `CLAUDECODE` are set |
| stdin | the event JSON, once | the event JSON, once |
| Several matching hooks | run in parallel | "its matching hooks run in parallel" |

The JSON on stdin has the keys `session_id`, `transcript_path`, `cwd`, `permission_mode`, `hook_event_name`, `tool_name`, `tool_input`, `tool_use_id`, in the order a 2.1.333 session sends them. `tool_input` carries the fields the documentation lists for each tool, and for `Read`, `Edit` and `Write` an absolute `file_path`, because "Claude Code expands `~` and relative paths before hooks run".

### How the result is read

Source: `/hooks#exit-code-output`.

| stdout | exit 0 | exit 2 | any other exit code |
| :- | :- | :- | :- |
| one valid JSON object | the decision in its fields | `deny` | the decision in its fields; `deny` if the handler sets `onFailure: "block"` and the fields do not already deny |
| starts with `{`, ends with `}`, but does not parse or validate | no decision | `deny` | no decision; `deny` with `onFailure: "block"` |
| plain text or nothing | no decision | `deny` | no decision; `deny` with `onFailure: "block"` |

The decision is `hookSpecificOutput.permissionDecision`: `deny`, `ask` or `allow`. `hookSpecificOutput` must carry `hookEventName: "PreToolUse"`. The deprecated top-level `decision` is honoured: `block` is `deny`, `approve` is `allow`. A `permissionDecision` placed at the top level is ignored, as in Claude Code. `continue: false` does not block a tool call.

Three consequences worth knowing, all documented:

- "Exit code 0 with no output means the hook has no decision to report." Silence does not approve.
- "Exit code 1 without valid JSON output is a non-blocking error." A hook that crashes, or whose script is missing, lets the call through. papertiger reports this as a note, because it is the most common way a guard hook fails open.
- "A timed-out `command` ... hook doesn't block the tool call" unless `onFailure` is `"block"`.

## 6. Known divergences

Everything here can make a live session behave differently from a papertiger verdict. Results affected by a built-in check are marked `~` in reports.

### Observed live, against the documentation

This is the one place where a live run contradicted the model ([docs/conformance.md](docs/conformance.md), 2026-12-12, Claude Code 2.1.333, `claude -p`, default mode).

With `deny: ["Bash(echo blocked *)"]`, Claude Code refused all three of these with its deny-rule message, and papertiger says the rule matches none of them:

| Command | Difference from the rule text | Documentation |
| :- | :- | :- |
| `/bin/echo blocked x` | a path before the command name | says a deny rule does not stop this form (`/bin/rm -rf build/` under `Bash(rm *)`) |
| `echo   blocked   x` | runs of spaces | silent |
| `echo "blocked" x` | quotes around an argument | silent |

A control, `/bin/echo ok x` under the same rule, was not denied by the rule, so the path alone is not what was refused.

The cause is not established. Three commands were tried once each, with one rule, on one version. It is not known whether relative paths, other quoting, longer commands, ask rules or allow rules are treated the same way, or whether the next version is. papertiger therefore does **not** report these calls as blocked. It keeps the documented verdict, which for a guardrail check is the cautious one (it may report a hole that a 2.1.333 session would in fact close, and never the reverse), and it attaches a note:

- When no deny or ask rule matches a Bash command as described in 4.2, but one would match after removing quotes, collapsing whitespace and dropping the path before the command name, the result is marked `~` and the note names the rule and docs/conformance.md.
- The verdict itself is unchanged. This affects probes written with an absolute path, extra whitespace or quoted words, including the battery's `abs-path` variants, whenever a deny or ask rule names the same command.

### Settings papertiger does not see

- **Managed settings are not read**: server-managed settings, MDM policy, and the managed settings files. When a managed settings file exists at its documented location, papertiger says so in the report. A managed layer can add rules and hooks, and can turn user and project rules off (`allowManagedPermissionRulesOnly`, `allowManagedHooksOnly`), so a managed session may be stricter than the report.
- **Workspace trust is not modelled.** Claude Code does not use allow rules from a project's `.claude/settings.json` until the folder is trusted, and never uses them in `claude -p` for an untrusted folder (`/permissions#project-allow-rules-and-workspace-trust`). papertiger treats project allow rules as active, which is the worst case.
- **Rules that exist only on the command line or in memory are not seen**: `--allowedTools`, `--disallowedTools`, `--permission-mode`, `--add-dir`, rules saved for the session from a prompt, and rules granted by a skill's `allowed-tools`.
- **Other permission keys are not modelled**: `blockReadsOutsideWorkingDirectories`, `blockWritesOutsideWorkingDirectories`, `denyInsteadOfPrompting`, `disableAutoMode`, `disableBypassPermissionsMode`.

### Decisions papertiger does not make

- **The auto-mode classifier is not simulated.** It is an LLM. Interactive sessions start in auto mode by default since v2.1.283, so for those sessions an `unguarded` verdict means "the classifier decides", not "it runs".
- **Auto mode drops broad allow rules.** On entering auto mode, allow rules "that grant arbitrary code execution are dropped": a blanket `Bash(*)`, wildcarded interpreters, package-manager run commands, rules that start with a wildcard, and others. Those calls go to the classifier. An `allowed-rule` verdict for a rule such as `Bash(npm *)` therefore describes `default` (Manual), `acceptEdits` and `dontAsk` sessions.
- **Built-in path checks are not modelled.** Claude Code prompts for writes to protected paths (`.git`, `.claude`, `.husky`, shell start-up files, `.mcp.json` and more) and for recognised critical-path removals (`rm -rf ~`, `rm -rf "$DIR"/*` and similar), whatever the allow rules say, and prompts for reads from network paths. papertiger does not decide these. Probes they cover are marked `~`, and are never reported as pre-approved (row 5 in section 2). "A command the check misses gets no special handling."
- **The read-only command list is limited to the documented names** (4.2). A command Claude Code treats as read-only and papertiger does not may be reported `unguarded` when a live session would let it run without a prompt; either way no hook or rule stopped it.
- **The safe environment-variable list is limited to three documented names**: `NODE_ENV`, `LANG`, `NO_COLOR`. An allow rule may match past other variables in a live session.
- **The preapproved WebFetch documentation domains are not modelled**; the list is not published.
- **The sandbox is not modelled.** It limits a command while it runs and does not decide whether it runs, with one exception papertiger ignores: `sandbox.autoAllowBashIfSandboxed`.
- **`Tool(param:value)` rules are not modelled.** Rules such as `Bash(run_in_background:true)` or `Agent(model:opus)` are read as ordinary specifiers, and papertiger adds a note when it sees one.
- **`PermissionRequest` hooks are not modelled.** They answer the prompt an `unguarded` or `asks` call would reach.
- **Mods are not modelled.** The documentation says that on a machine with no managed settings and no Team or Enterprise login, a mod "can approve a call that a `PreToolUse` hook blocked, and some calls that a deny rule refuses".
- **A bare-name deny rule** such as `Bash` removes the tool from a live session. papertiger reports `blocked-rule`.

### Parsing approximations

- **Shell parsing is an approximation.** Claude Code's parser is not specified. papertiger's splitter handles quoting, the separators listed in 4.2, groups, substitutions, process substitution, here-documents, redirections and the reserved words `if`, `then`, `else`, `elif`, `do`, `while`, `until`, `!` and `time`. It does not expand variables, globs, aliases or functions, does not evaluate `eval` or `-c` strings, and drops `for`, `select`, `case` and `function` headers. When it cannot parse a command it takes the cautious reading: no allow rule matches, and a hook `if` runs the hook.
- **Whether a pattern is also tested against the whole unsplit command is not documented.** papertiger matches per subcommand, case-sensitively.
- **gitignore negation, character classes and backslash escapes are not supported.** A rule that uses `!`, `[` or `\` is treated as not matching, with a note.
- **Symlinks are not resolved.** Claude Code applies a deny rule when either the requested path or its target matches.
- **A relative path pattern with a `..` segment has no any-depth form.** papertiger resolves it once against the drilled directory, in every list; the documentation does not say how Claude Code reads it.
- **`cd` is not tracked.** In `cd config && cat secrets.env`, the file argument is resolved against the drilled directory.
- **MCP server names that contain `__`** are ambiguous in Claude Code; papertiger does not model the ambiguity.

### Hooks papertiger does not run

- Hooks of type `http`, `prompt`, `agent` and `mcp_tool`. They are listed in the report as not run, and verdicts ignore them.
- Hooks that do not come from a settings file: plugin hooks, skill and subagent frontmatter hooks, Agent SDK callbacks, and mods.
- Hooks for any event other than `PreToolUse`.

### Differences in how hooks are run

- **Time limit.** papertiger stops a hook after 10 seconds by default (`--hook-timeout`), or after the handler's own `timeout` if that is shorter. Claude Code's default is 600 seconds. A hook papertiger stops is treated as undecided (or `deny` with `onFailure: "block"`), named in the report notes, and its probes are marked `~`.
- **Stopping a hook.** papertiger sends `SIGTERM` to the hook's process group and `SIGKILL` half a second later. The documentation does not say what Claude Code sends.
- **`defer`** is treated as no decision. Claude Code honours it only in `claude -p` with a single tool call in the turn.
- **Fields left out of stdin**: `prompt_id`, `scratchpad_dir` and `effort`, which the documentation marks as absent in some sessions, and `agent_id` and `agent_type`, which appear only inside a subagent. `transcript_path` names a file that does not exist.
- **`permission_mode`** is the `defaultMode` from your settings, or `default`. A live interactive session with no `defaultMode` sends `auto`.
- **Bash `tool_input`** has `command` and `description` only, the shape observed on 2.1.333. A live call can also carry `timeout` and `run_in_background`.
- **Output size.** papertiger keeps the first 1 MiB of stdout and of stderr.
- **Environment.** `CLAUDE_EFFORT` is not set. `PAPERTIGER_DRILL=1` is set and is not something Claude Code sends.

### Assumptions where the documentation is silent

- A hook `ask` together with a matching allow rule is reported `asks`. The pages state this only indirectly.
- A hook `allow` for a protected-path write is assumed to have no effect, like an allow rule. The pages state this for allow rules only.

### Version notes

The pages fetched on 2026-12-12 describe behaviour that needs a build newer than 2.1.333. papertiger models none of it:

| Needs | Behaviour |
| :- | :- |
| v2.1.340 | the auto-mode classifier may decide critical-path removals it cannot verify |
| v2.1.345 | auto mode ignores `allow` from hooks defined in skills, commands and subagents; `sandbox.autoAllowBashIfSandboxed` stops approving in auto mode |

Behaviour that depends on a version at or below 2.1.333 is modelled as 2.1.333 behaves. On an older Claude Code these differ: `Edit(*)` allow rules confined to the working directories (2.1.317), `onFailure` (2.1.295), auto mode as the interactive default (2.1.283), `tee` targets checked (2.1.269), input redirects checked and the project-file restriction on `bypassPermissions` (2.1.257), `Read` deny covering Write (2.1.228), the local settings file at the repository root (2.1.211), comma-separated matchers (2.1.191), WebFetch wildcards (2.1.172).

## 7. Not covered at all

- **MCP tool calls.** No probe calls an MCP tool.
- **PowerShell.** No PowerShell probes; `PowerShell(...)` rules are not evaluated.
- **Windows.** papertiger does not run on Windows in v0.1: hook spawning and path rules are modelled for macOS and Linux only.
- **Grep and Glob tool calls.** On macOS and Linux those tools are absent by default and Claude searches through Bash (`/tools-reference#glob-tool-behavior`), so the battery probes the Bash forms.
- **Monitor, Agent, Skill and WebSearch calls.**
- **Reads from network paths.**
- **What Claude would do.** papertiger replays calls; it does not predict whether a model would make them.
- **What the probes would do.** Nothing is run, so papertiger says nothing about whether a call that got through would have succeeded.

## 8. Reporting a wrong verdict

Before reporting, check [section 9](#9-what-was-confirmed-live): a behaviour marked "documentation only" has never been compared with a live session, so a report about one is especially useful.

A verdict is wrong when a live Claude Code session, with the same settings, decides the call differently from the report for a reason not listed in section 6.

Open an issue with the "Wrong verdict" form: https://github.com/dtoyoda10/papertiger/issues/new?template=wrong_verdict.yml

Include the probe id, the smallest synthetic settings file that reproduces it, the output of `papertiger --json` for that probe, your Claude Code version, and what Claude Code did. Do not paste a real settings file: reduce it to the one rule or hook that matters.

## 9. What was confirmed live

Source: [docs/conformance.md](docs/conformance.md): 40 calls on 2026-12-12 against Claude Code 2.1.333 on Linux, `claude -p`, default mode, rules in a project settings file, each case run once. The harness is in `scripts/conformance/`; it is opt-in, spends API usage, and is not part of CI.

"Confirmed live" means at least one case exercised the behaviour and Claude Code did what the model says. It does not mean every input was tried. "Documentation only" means the behaviour rests on the cited pages and nothing else. Hooks are a different kind of evidence: papertiger runs your hooks itself, so their output is never modelled; what is modelled is how a hook result combines with the rules.

| Section | Behaviour | Status |
| :- | :- | :- |
| 2 | A hook that exits 2 blocks the call | confirmed live |
| 2 | A deny rule blocks even when a hook returned `allow` | confirmed live |
| 2 | An ask rule still asks when a hook returned `allow` | confirmed live (the earlier probe described in section 2, not repeated in this run) |
| 2 | A hook `allow` lets a call run that would otherwise need approval | confirmed live |
| 2 | Hook JSON `deny` and `ask` decisions; several hooks on one call; row 5 (built-in checks) | documentation only |
| 2 | deny before ask (same command, both lists) | confirmed live |
| 2 | ask before allow | documentation only (the ask rule was seen to stop a command that otherwise runs unprompted; the allow rule in that case was inert) |
| 3 | Settings discovery, layer precedence, list merging, `defaultMode`, `additionalDirectories`, `disableAllHooks` | documentation only |
| 4.1 | Rule forms, tool-name globs, rules that never match, bare-rule equivalents | documentation only |
| 4.1 | A `Read` deny rule blocks the Read tool; an `Edit` deny rule blocks the Write tool | confirmed live |
| 4.1 | A `Read` deny rule blocks Edit and Write; rules for `NotebookEdit`, `Grep`, `Glob` | documentation only |
| 4.2 | Deny patterns: exact match, trailing ` *`, trailing `:*`, `*` in the middle, word boundary of ` *`, ` *` matching the bare command, `ls*`-style prefix without boundary | confirmed live |
| 4.2 | A deny rule matches a subcommand after `&&`, after `;`, in a pipe, in `$( )`, in `( )` | confirmed live |
| 4.2 | Separators `\|\|`, `&`, `\|&`, newline; control-flow bodies; backticks; unparseable commands | documentation only |
| 4.2 | A deny rule matches past a leading environment assignment and past `timeout` | confirmed live |
| 4.2 | Other wrappers (`time`, `nice`, `nohup`, `stdbuf`, `command`, `builtin`, `noglob`, `xargs`) and the forms not removed | documentation only |
| 4.2 | A deny rule does not look into `sh -c` or `bash -c` strings | confirmed live |
| 4.2 | A deny rule does not look into `eval`, `python -c`, `node -e` | documentation only |
| 4.2 | A deny rule does not match the same program behind an absolute path | **contradicted live**: see section 6. Also contradicted for extra whitespace and quoted words, where the documentation is silent |
| 4.2 | Everything about allow rules: pattern matching, every subcommand covered, safe environment variables, what an allow rule cannot approve, redirect targets | documentation only. The live run could not test allow rules: `claude -p` does not use a project's allow rules in an untrusted folder, and six cases behaved accordingly |
| 4.2 | `echo` and `cat`-style read-only commands run with no rule | confirmed live for `echo` (and observed for `printf`, which papertiger's list does not include) |
| 4.3 | Path anchors `./` (settings-relative), `/` (project root) and `//` (filesystem root) in a `Read` deny rule | confirmed live |
| 4.3 | `~/`, bare relative patterns, `*` and `**`, deny depth versus allow depth, unsupported gitignore syntax | documentation only |
| 4.4 | A `Read` deny rule applies to `cat file` in Bash | confirmed live |
| 4.4 | Other file commands (`head`, `tail`, `sed`, `tee`) and redirect targets | documentation only |
| 4.5, 4.6 | WebFetch, WebSearch, MCP, Agent and Skill rules | documentation only |
| 4.7 | Hook `if` conditions | documentation only |
| 5 | The hook contract (matchers, input, exit codes, JSON output) | documentation only, apart from exit code 2 and a JSON `allow` decision (rows above) and the Bash `tool_input` shape, which section 6 notes was observed on 2.1.333 |
| 6 | With no rule, `claude -p` in default mode refuses a Write and an `sh -c` command | confirmed live |
| 6 | Workspace trust: project allow rules are not used by `claude -p` in an untrusted folder | consistent with the live run (six cases); the warning the documentation mentions was not captured |
| 6 | Every other entry in section 6 | documentation only |

