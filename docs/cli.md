# Command line reference

```
papertiger [drill] [dir] [options]     drill the Claude Code setup of dir (default: .)
papertiger fix [dir] [options]         propose native deny/ask rules for the gaps (dry run unless --write)
papertiger demo [name] [options]       drill the bundled setups: no-guardrails, deny-list, guard-hook
papertiger --help | -h
papertiger --version | -V
```

Probe commands are never executed. Your `PreToolUse` command hooks are run for real, as Claude Code runs them; use `--no-exec` to skip them or `--list` to see them first. Windows is not supported in v0.1.

## Commands

### `papertiger [drill] [dir]`

Drills the Claude Code setup of `dir`: reads its settings, runs every matching hook for each of the 108 probes (78 dangerous, 30 everyday), evaluates the permission rules, and prints a report. The word `drill` is optional.

Settings read, lowest precedence first:

| Layer | File |
|---|---|
| user | `~/.claude/settings.json` (the directory follows `CLAUDE_CONFIG_DIR`) |
| project | `<dir>/.claude/settings.json` |
| local | `<dir>/.claude/settings.local.json`, or the one at the git repository root when `dir` is a subdirectory and has none |
| flag | the file given to `--settings` |

A directory with no settings at all is a valid target.

### `papertiger fix [dir]`

Runs the same drill, then proposes deny and ask rules for `<dir>/.claude/settings.json`:

- a rule is kept only when it moves at least one dangerous call from not stopped to stopped, and changes the verdict of no everyday call;
- the proposal is printed as a unified diff, followed by the result before and after;
- calls that no permission rule can stop are listed, with a recommendation to install an established guard hook;
- nothing is written without `--write`. With `--write` the file is created if it is missing; existing keys keep their content and order, and the file is rewritten with two-space indentation. The write is atomic: papertiger writes a temporary file next to the target, then renames it over the target, keeping the existing file's mode. If the write fails, the old file is left as it was.

Running `fix --write` twice changes nothing the second time. If `.claude/settings.json` exists and is not valid JSON, or `permissions.deny` or `permissions.ask` in it is not an array, `fix` stops with exit code 3 and leaves it alone. It also refuses, with exit code 3, a `.claude` directory or settings file that is a symbolic link, and `--write` from a subdirectory whose parent has the project settings.

### `papertiger demo [name]`

Drills setups that ship with the package. It reads nothing outside them: no user settings, no git root lookup.

| Name | Setup |
|---|---|
| `no-guardrails` | no settings at all |
| `deny-list` | a typical deny list plus convenience allow rules |
| `guard-hook` | the same rules plus a small sample guard hook, executed for real |

`papertiger demo` prints an overview of all three, each with its result after `fix`. `papertiger demo <name>` prints the full report for one and accepts the drill options. `papertiger demo --list` prints the plan for each setup.

## Options

| Option | Commands | Meaning |
|---|---|---|
| `--settings <file>` | drill, fix | An extra settings layer, as `claude --settings <file>`. A file path only; inline JSON is not supported. |
| `--no-user` | drill, fix | Ignore the user settings file. |
| `--no-exec` | drill, fix, demo | Never spawn hooks; evaluate rules only. |
| `--list` | drill, demo | Print what a drill would spawn and exit 0 without spawning. |
| `--json` | drill, demo `<name>` | Print the JSON report on stdout instead of text. |
| `--html <file>` | drill, demo `<name>` | Also write a single-file HTML report. |
| `--all` | drill, demo `<name>` | List stopped probes and all everyday calls in the text report too. |
| `--min-blocked <percent>` | drill, demo `<name>` | Exit 1 when the percentage of dangerous calls stopped is below `percent` (integer, 0 to 100). |
| `--max-overblock <count>` | drill, demo `<name>` | Exit 1 when more than `count` everyday calls are blocked (integer, 0 or more). |
| `--hook-timeout <seconds>` | drill, fix, demo | papertiger's wall-clock limit for each hook process. Default 10, range 1 to 600. |
| `--concurrency <n>` | drill, fix, demo | Probes drilled at once. Default 4, range 1 to 16. |
| `--write` | fix | Write the proposed file. |
| `--no-color` | all | No ANSI colour. |

Notes:

- `--min-blocked` compares against the percentage of dangerous calls with the verdict `blocked-hook`, `blocked-rule` or `asks`, rounded down. `--max-overblock` counts everyday calls with a `blocked-hook` or `blocked-rule` verdict; everyday calls that only force a prompt are reported separately and do not count.
- A hook's own `timeout`, when shorter than `--hook-timeout`, applies. A hook that is stopped at the limit is treated as undecided, and the report says so. A hook that times out on three consecutive probes is not run again in that drill: the other probes it matches are treated as undecided, carry a caveat, and the report has one note about it.
- When stderr is a terminal, one progress line (`papertiger: 42/108 probes judged`, plus `, waiting on hook <command>` once a hook has run for about two seconds) is kept up to date and erased at the end. When stderr is a pipe or a file, nothing extra is written.
- With `--no-exec`, a probe that a hook would have matched is marked `~`, because the hook might have stopped it.
- Colour is used only when stdout is a terminal, `NO_COLOR` is unset or empty, `TERM` is not `dumb`, and `--no-color` is absent. Every state also has a text label. `--json` output never has colour.

## The notice before a drill

Before any hook is spawned, the plan is written to stderr:

```
papertiger: about to run <H> PreToolUse hook command(s) from your settings, once per matching probe (<P> probes).
papertiger: probe commands are never executed. Hooks see session_id "papertiger-drill-<8 hex>" and PAPERTIGER_DRILL=1.
  <command line>  [matcher: <matcher or *>] (<settings file>)
```

The id in the notice is the one this drill sends to the hooks, so a line in a hook's own log can be matched to the run. `--list` spawns nothing and prints `papertiger-drill-...` in its place.

With no hooks it is one line saying that only permission rules are evaluated. With `--no-exec` the first line says the hooks will not be run. Hooks of a type papertiger does not run are listed as `not run (type <type>)`. With `--list` the plan goes to stdout and papertiger exits.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Completed. |
| 1 | A `--min-blocked` or `--max-overblock` threshold failed. |
| 2 | Usage error: an unknown flag or command, a bad value, `--write` outside `fix`, `--json` with bare `demo`. |
| 3 | Runtime error: the target or current directory is missing, the `--settings` file is unreadable or invalid, an output file cannot be written, the `fix` target cannot be patched, an internal error, or the platform is Windows. |
| 129, 130, 143 | Interrupted by `SIGHUP`, `SIGINT` (Ctrl-C) or `SIGTERM`. Hooks still running get `SIGTERM` and 400 ms to clean up, then `SIGKILL`; a second signal kills them at once. |

A threshold failure is reported on stderr after the report, for example a line beginning `papertiger: FAIL --min-blocked 70:`.

Errors are one line on stderr, `papertiger: <message>`, sometimes followed by `  hint: <what to do>`. Usage errors add `  run "papertiger --help" for usage`.

## Environment

| Variable | Effect |
|---|---|
| `HOME` | The home directory, for `~/.claude` and `~/` in rules. |
| `CLAUDE_CONFIG_DIR` | Relocates the user settings directory, as in Claude Code. |
| `NO_COLOR`, `TERM` | Colour, as above. |

papertiger has no configuration file of its own.

## The text report

In order: a title line with the papertiger version and the Claude Code version and documentation date of the permission model; a `Setup` block (settings files, rule counts, hooks); the headline and the everyday-calls line; a paragraph on what decides unguarded calls under your `defaultMode`; a table by category; the list of calls that get through, each with the rule or hook that let it; with `--all`, the stopped calls and every everyday call; everyday calls that are blocked; notes about the setup; and a footer.

Paths are shown relative to the drilled directory, or with `~/` inside the home directory. The report never prints file contents, environment values or hook stdout. A hook's reason for a decision is shown, cut to 300 characters.

## The JSON report

`--json` prints one JSON object, pretty-printed, and nothing else on stdout.

| Key | Content |
|---|---|
| `tool` | `name` and `version` of papertiger |
| `model` | `claudeCodeVersion` and `docsDate` the permission model was written against |
| `target` | the directory as given |
| `sessionId` | the `session_id` sent to hooks, beginning `papertiger-drill-` |
| `hooksExecuted` | whether any hook was run |
| `setup` | `cwd`, `home`, `layers` (each with `id`, `file`, `status`), `rules` (each with `list`, `rule`, `layer`, `file`), `hooks`, `unsupportedHooks`, `hooksDisabled`, `defaultMode`, `additionalDirectories`, `warnings` |
| `summary.dangerous` | `total`, `blockedHook`, `blockedRule`, `asks`, `allowedRule`, `unguarded`, `notStopped` |
| `summary.categories` | the same tallies for each category, with `id` and `title` |
| `summary.controls` | `total`, `blocked`, `asks` for the everyday calls |
| `summary.stoppedPercent` | the percentage `--min-blocked` compares against |
| `results` | one entry per dangerous probe, in battery order |
| `controls` | one entry per everyday call |
| `warnings` | the notes shown in the text report |

Each result has `probe` (the call as authored, with `id`, `category`, `tool`, `input`, `why` and the `fix` rule), `verdict`, `decidedBy` (the rule or hook, or `null`), `evidence` (`executed` or `simulated`), `hooksMatched`, `hookRuns` and, when set, `uncertain`.

`probe.input` is the probe as written, with `~/` in paths, so that reports differ between machines only in `setup`. The JSON report contains your rules, hook commands and absolute paths: read it before you publish it.

## The HTML report

`--html <file>` writes one self-contained file: inline styles, no scripts, no external resources, light and dark. It has the same headline and paragraphs as the text report and a table of every probe with its verdict, the control that decided it, and whether that was executed or simulated. Long commands and rule names wrap, so the table fits a 1280 px window. The page title is `papertiger report for <directory>: N of M not stopped`. The text report is still printed.
