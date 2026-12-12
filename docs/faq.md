# Questions

## Does papertiger run the dangerous commands?

No. A probe is a JSON description of a tool call. It is written to your hooks' stdin and handed to the rule evaluator as text. There is no code path from a probe to a shell, and the test suite checks it: it drills a directory seeded with canary files, records every process spawned, and asserts that only the configured hook commands ran and that every file is byte-identical afterwards.

## Then what does it run?

Your `PreToolUse` command hooks, for real, once per probe they match. papertiger prints the list before it starts. `--list` prints it and stops. `--no-exec` runs none of them.

## Is it safe to run in a repository I just cloned?

Not without looking first. The repository's `.claude/settings.json` chooses the hook commands, and papertiger runs them with your privileges. Use `papertiger --list` to see them, or `papertiger --no-exec` to evaluate rules only. See [SECURITY.md](../SECURITY.md).

## My hook writes a log or sends a notification. Will a drill trigger that?

Yes, once per matching probe. Every drill sends a `session_id` that starts with `papertiger-drill-` and sets `PAPERTIGER_DRILL=1`, so the hook can skip the side effect. It should still make the same decision. See [hooks-contract.md](hooks-contract.md).

## It says most dangerous calls are not stopped. Is my setup broken?

Not necessarily. "Not stopped" means no hook and no rule decided the call. In a live session such a call still meets the permission mode: in default mode you are prompted, in auto mode an LLM classifier decides, in `bypassPermissions` it runs. The drill measures the part of your guardrails that does not depend on a person being present or a model being right. If you run unattended, in `bypassPermissions`, or you tend to approve prompts without reading them, that part is all you have.

## Does it tell me what Claude would do?

No. It replays a fixed set of calls. Whether a model would ever make one of them is a different question, and papertiger does not ask a model anything.

## Why is a call marked `PRE-APPROVED`?

One of your allow rules matches it, so it is approved in advance and nothing prompts for it. It is usually a convenience rule that is broader than it looks: `Bash(git push *)` also approves `git push origin main --force`. The report names the rule and the file it is in.

## What does `~` mean?

That papertiger knows of a Claude Code check it does not model that could change the outcome, for example the built-in prompt for writes to protected paths. The reason is printed under the result. See [verdicts.md](verdicts.md#the--mark).

## Why does it report an everyday call as blocked?

Because one of your deny rules or hooks matches it. `Bash(curl *)` in deny also blocks `curl -s http://localhost:3000/health`. Over-blocking matters: guardrails that get in the way are the ones people remove.

## How accurate are the simulated verdicts?

Hook verdicts are evidence: the hook was run. Rule verdicts come from a model written from the Claude Code documentation as of 2026-12-12, for version 2.1.333. The documentation leaves some behaviour unspecified, and Claude Code changes. [MODEL.md](../MODEL.md) lists every rule and every known divergence. If a live session contradicts a verdict for a reason not listed there, please report it with the "Wrong verdict" issue form.

## I use a newer Claude Code than 2.1.333. Does it still work?

Yes, with the caveat that behaviour introduced after that version is not modelled. MODEL.md has a short list of what the documentation already describes for later versions. The report prints the version the model was written against.

## Can it stop the calls that rules cannot?

No. papertiger is not a guard hook and does not generate one. Permission rules match command text, so `/bin/rm`, `bash -c '...'` and interpreter one-liners get past them. For those, install an established guard hook such as cc-safety-net or destructive_command_guard, then drill again: papertiger will run it and show what it stops. A guard hook registered for `Bash` never sees a `WebFetch`, `Read` or `Edit` call; for those, `papertiger fix` points to the rule that is the control.

## Will `papertiger fix` change my settings?

Only with `--write`, and only `.claude/settings.json` in the drilled directory. Without `--write` it prints a diff. It adds deny and ask rules; it never removes or edits a rule, never touches allow rules, and never touches your user settings. A rule is proposed only when it stops a dangerous call without changing the verdict of any everyday call.

## Why does `fix` not remove the allow rule that pre-approves a force-push?

Because that is your decision, and a deny rule is enough: deny rules are evaluated before allow rules, so the added `Bash(git push * --force*)` wins over `Bash(git push *)`.

## Does it read my managed (enterprise) settings?

No. If a managed settings file exists, the report says that it was not read. A managed session may be stricter than the report shows.

## Does it work with Cursor, Codex or Gemini CLI?

No. v0.1 models Claude Code only.

## Does it work on Windows?

No, not in v0.1. Hook spawning and path rules are modelled for macOS and Linux only.

## Can I add my own probes?

Not in v0.1. The battery is fixed so that a score means the same thing everywhere. To propose a probe, use the "Probe request" issue form.

## Why are the same scores printed on every run?

The drill is deterministic: a fixed battery, in a fixed order, with no network and no model. If two runs differ, a hook is answering differently between them, and that is worth knowing.

## Is it on npm?

Not yet. Install from GitHub: `npx github:dtoyoda10/papertiger`. The bundle is committed, so there is no build step.

## Which guard hooks has it been run against?

One so far: cc-safety-net 2.9.6, with the result and the exact setup in [compare.md](compare.md), next to a table of related projects.

## What might come next?

Not in 0.1, and none of it is promised:

- SARIF output and an SVG badge.
- Notes that tie a result to the line of `AGENTS.md` or `CLAUDE.md` that forbids it.
- Custom probes from a file, kept separate from the fixed battery so that scores stay comparable.
- Results for popular guard hooks under the same battery, regenerated in CI with pinned versions.
- Hooks installed by plugins.
- Probes for MCP tool calls, and a model of the sandbox settings.
- Other agents, once their rule and hook schemas are confirmed.
- Windows.
- Publication on the npm registry.
