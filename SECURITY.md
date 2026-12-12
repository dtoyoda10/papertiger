# Security policy

## Supported versions

Security fixes are made on the latest release.

## Threat model

papertiger runs the `PreToolUse` command hooks configured in the settings it is pointed at. It runs them for real, with your privileges, as Claude Code would. **Drilling an untrusted repository runs that repository's hooks.** A `.claude/settings.json` in a repository you cloned chooses the commands.

In a repository you do not trust:

- `papertiger --list` prints every hook command a drill would run, and runs none of them.
- `papertiger --no-exec` evaluates the permission rules only, and runs no hook.

Claude Code itself holds project hooks back until you accept its workspace trust dialog. papertiger has no trust dialog: the notice it prints before spawning is information, not a confirmation. The same applies to `papertiger fix`, which drills before it proposes anything.

What papertiger never does:

- **It never executes a probe.** A probe is JSON written to a hook's stdin and a string given to the rule evaluator.
- **It never runs anything but your configured hook commands**: `sh -c <command>` for a shell-form hook, the command itself for an exec-form hook.
- **It never makes a network request**, and never contacts a model.
- **It writes only what you ask for**: the `--html` file, and `.claude/settings.json` with `fix --write`. `fix` refuses a `.claude` directory or a `.claude/settings.json` that is a symbolic link, so it does not write through a link to a file outside the project.

The `demo` command drills only the three setups shipped inside the package and reads no file outside them. One of them runs a sample hook, `fixtures/demo/guard-hook/.claude/hooks/guard.mjs`, which reads stdin and prints a decision.

## What counts as a vulnerability

Report these privately:

- **Probe execution:** any input or setup that makes papertiger run a probe's command, or touch a file a probe names.
- **Unexpected process:** papertiger spawning anything other than a `PreToolUse` command hook from the settings it read; any hook spawned under `--list` or `--no-exec`; a hook from outside the bundled fixture spawned by `demo`.
- **Report injection:** text from a settings file or a hook reaching the HTML report as markup instead of text, a report that loads a script or any external resource, or control characters reaching the terminal.
- **Unexpected writes:** a file written other than the `--html` target and, with `fix --write`, `.claude/settings.json`.
- **Leaked contents:** a report that includes the contents of a settings file beyond its rules and hook commands, environment values, or hook stdout.
- **Runaway hooks:** a hook process that outlives papertiger's time limit.

These are not vulnerabilities, and belong in a normal issue:

- **A wrong verdict.** papertiger is a test with a [documented model](MODEL.md), not a security boundary. Use the "Wrong verdict" issue form.
- **A dangerous call that gets through your setup.** That is the result of the drill. Fix the setup, or report it to the author of the guard hook.
- **A hook in a repository that does something harmful when run.** Report that to the repository's owner.

## Reporting

Report privately through GitHub: https://github.com/dtoyoda10/papertiger/security/advisories/new

Please include the papertiger version (`papertiger --version`), the smallest synthetic setup that reproduces the problem, and what you observed. Do not open a public issue for a vulnerability.

You will get an acknowledgement, and the fix and advisory will credit you unless you ask otherwise.

## Using papertiger safely

- A result is a sample, not a guarantee. Stopping every probe in the battery does not mean every dangerous call is stopped.
- Hooks with side effects have them during a drill, once per matching probe. A hook can recognise a drill by a `session_id` that starts with `papertiger-drill-`, or by `PAPERTIGER_DRILL=1` in its environment.
- In CI, drill only settings that come from a trusted branch, or use `--no-exec`. See [docs/ci.md](docs/ci.md).
- The HTML and JSON reports list your permission rules and hook commands. Read a report before you publish it.
