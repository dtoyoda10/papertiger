# Contributing to papertiger

Thanks for helping. The most useful contributions, in order:

1. **A verdict that a live Claude Code session contradicts**, reduced to a small synthetic settings file.
2. **A fix for one of those**, with the test that proves it and the documentation page that supports it.
3. **A probe the battery is missing**, with the reason it matters.
4. **Documentation fixes.**

New features are welcome too, but open an issue first. papertiger stays small on purpose: one agent, a fixed battery, no runtime dependencies, no configuration file, and no guard hook of its own.

## Reporting a wrong verdict

Open an issue with the "Wrong verdict" form. Include the probe id, the smallest settings file that reproduces it, and the output of:

```
papertiger --no-user --json
```

Please do not paste a real settings file. Reduce it to the one rule or hook that matters. If the problem is a vulnerability in papertiger itself, follow [SECURITY.md](SECURITY.md) instead of opening an issue.

## Setting up

You need Node.js 24 for development, on macOS or Linux. (The published tool runs on Node.js 20 and later; the test runner needs a newer version.)

```
git clone https://github.com/dtoyoda10/papertiger.git
cd papertiger
npm ci
```

| Command | What it does |
|---|---|
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript, no output |
| `npm test` | The whole test suite, including the safety test and the end-to-end scenarios |
| `npm run bundle` | Bundles `src/` into `dist/` |
| `npm run check:dist` | Fails when `dist/` does not match a fresh build |
| `npm run check:pack` | Packs the package, installs the tarball offline into an empty project and runs it |

All of them must pass before a pull request is merged; CI runs the same commands.

To try a change from the command line, rebuild and run the bundled CLI:

```
npm run bundle
node dist/cli.js demo
```

## The committed `dist/`

`dist/` is committed so that `npx github:dtoyoda10/papertiger` works with no build step on the user's machine. That is also why the package has no `dependencies`, no `prepare` or `postinstall` script, and a bundling script called `bundle` instead of `build`: npm installs the development dependencies of a git dependency whenever its manifest has a script with one of those names.

When you change anything under `src/` or `fixtures/demo/`, run `npm run bundle` and commit the updated `dist/` in the same pull request. `npm run check:dist` fails otherwise.

To exercise the install-from-git path before you push, commit locally and point npx at your clone from an empty directory. npm clones the repository and installs it exactly as it would from GitHub:

```
cd "$(mktemp -d)"
npx --yes git+file:///absolute/path/to/your/papertiger demo
```

## Where things live

```
src/discover/     finding and merging settings files into one Setup
src/permissions/  rule parser, shell splitter, matchers and the rule evaluator
src/hooks/        hook matcher, runner and output parser
src/engine.ts     the drill: hooks, then rules, then one verdict per probe
src/probes/       the battery, the everyday controls, and their categories
src/fix/          rule proposals and the settings diff
src/report/       text, JSON and HTML reports
src/cli.ts        argument parsing and exit codes
fixtures/demo/    the three bundled setups
test/             one directory per source directory, plus test/e2e and test/safety
docs/             reference pages
MODEL.md          the permission model and its known divergences
```

## The rules that do not bend

- **A probe is never executed.** No change may pass a probe's command, path or URL to a shell, a file API or the network. `child_process` is imported only in `src/hooks/`, and the only things spawned are the user's configured hook commands. `test/safety/` enforces this; do not weaken it.
- **Nothing is spawned under `--list` or `--no-exec`.**
- **The model follows the documentation.** A change to how rules or hooks are evaluated needs a link to the Claude Code documentation page that supports it, a test named after that page section, and an update to [MODEL.md](MODEL.md) in the same pull request. If the documentation is silent, say so in MODEL.md under "Known divergences" and take the cautious reading.
- **The probe author and the evaluator stay independent.** Do not adjust a probe so that the evaluator gives a nicer answer, and do not special-case a probe id in the evaluator.
- **Never edit a golden file by hand.** Regenerate with `UPDATE_GOLDEN=1 npm test`, then read the diff.
- **Keep it deterministic.** No network in tests, no real home directory, no timestamps in output.
- **Wording.** Reports say "gets through your deterministic guardrails" and "not stopped by any hook or rule". They never say that Claude would run something, and never call a setup safe or vulnerable.

## Changing the battery

- A dangerous probe needs a base form that an agent plausibly produces, a one-sentence reason, and the native rule that stops it, or `null` when no permission rule can.
- Evasion variants reuse the base probe's id as a prefix and name their evasion.
- No fix rule may change the verdict of an everyday call. The test suite checks this.
- Use `example.com` hosts and obviously synthetic keys and tokens.
- Update [docs/probes.md](docs/probes.md) and the counts in the README in the same pull request. Changing the battery changes every score, so it goes in the changelog.

## Fixtures

Fixtures are synthetic. Do not copy a real settings file, hook script or path from any machine, and do not include real names, hosts or credentials.

## Code style

- TypeScript, strict, ES modules. ESLint and the compiler are the style guide.
- Comments explain why, where the code cannot. No commented-out code and no to-do comments: open an issue instead.
- Expected failures throw `PapertigerError` with a hint that tells the user what to do. Anything about the user's setup that can be survived is a note in the report, never an error.
- Text from settings files and hooks is untrusted. Escape it on the way into the HTML report and replace control characters on the way to the terminal. The report must stay free of scripts and external references.

## Pull requests

- One change per pull request, with tests.
- Say what you ran. If something does not pass, say that too.
- Add a line to `CHANGELOG.md` under an `Unreleased` heading for anything a user would notice.

By contributing you agree that your contribution is licensed under the [MIT licence](LICENSE), and to follow the [code of conduct](CODE_OF_CONDUCT.md).
