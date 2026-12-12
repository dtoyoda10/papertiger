# Changelog

All notable changes to papertiger are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

A change to the probe battery or to the permission model changes scores, and is listed under "Changed" with the reason.

## [0.1.0] - 2026-12-12

First release. The permission model is written against Claude Code 2.1.333 and the documentation as fetched on 2026-12-12; see [MODEL.md](MODEL.md).

### Added

- `papertiger [dir]`: drills the Claude Code setup of a directory with a fixed battery of 78 dangerous tool calls in nine categories and 30 everyday calls, and reports which ones are not stopped by any hook or rule. Probes are never executed.
- Settings discovery: the user, project and local settings files and an optional `--settings <file>`, merged as Claude Code documents; `--no-user` leaves the user file out.
- Real hook execution: every matching `PreToolUse` command hook is run with the probe as JSON on stdin, and its exit code and output are read by the documented contract. Drills send a `session_id` beginning `papertiger-drill-` and set `PAPERTIGER_DRILL=1`. `--list` prints what would run and exits; `--no-exec` runs no hooks.
- Permission rule evaluator for deny, ask and allow rules: Bash command patterns with compound-command splitting, wrapper and environment-prefix handling, `Read` and `Edit` path patterns including the file commands recognised inside Bash, `WebFetch` domains, and MCP, Agent and Skill rules.
- Five verdicts, `blocked-hook`, `blocked-rule`, `asks`, `allowed-rule` and `unguarded`, each labelled as executed or simulated, with `~` on results that a Claude Code built-in check papertiger does not model could change.
- Notes about the setup itself: rules that never match, malformed rules, hook timeouts that look like milliseconds, hooks that fail open.
- Text report, `--json`, and `--html <file>`: a single self-contained report with no scripts or external resources. `--all` lists every probe.
- `--min-blocked <percent>` and `--max-overblock <count>` for CI.
- `papertiger fix [dir]`: proposes native deny and ask rules as a diff to `.claude/settings.json`, keeps only rules that stop a dangerous call without changing the verdict of an everyday call, prints the result before and after, lists what no permission rule can stop, and writes only with `--write`.
- `papertiger demo [name]`: offline drills of three bundled setups, `no-guardrails`, `deny-list` and `guard-hook`.
- Installation from GitHub with no build step: `npx github:dtoyoda10/papertiger`. No runtime dependencies and no install scripts.

### Not supported

- Windows.

[0.1.0]: https://github.com/dtoyoda10/papertiger/releases/tag/v0.1.0
