# papertiger in CI

A drill is deterministic and needs no network, no account and no API key, so it can gate a pull request that touches agent configuration.

## The two thresholds

```
papertiger --no-user --min-blocked 70 --max-overblock 0
```

| Option | Fails the run (exit 1) when |
|---|---|
| `--min-blocked <percent>` | fewer than `percent` per cent of the 78 dangerous calls are stopped by a hook or rule. A forced prompt counts as stopped. |
| `--max-overblock <count>` | more than `count` of the 30 everyday calls are blocked. |

Use both. `--min-blocked` alone rewards a setup that blocks everything, and such a setup gets switched off.

The report is printed first; the reason for a failure follows on stderr. Exit code 2 is a usage error and 3 a runtime error, so a broken invocation is not mistaken for a failed threshold.

Pick the numbers from a real run of your own setup, then ratchet. Do not start from a target: some probes cannot be stopped by permission rules at all, and how many your setup stops depends on whether you run a guard hook. `papertiger fix` shows what rules alone can reach.

## GitHub Actions

```yaml
name: Agent guardrails

on:
  pull_request:
    paths:
      - .claude/**
  push:
    branches: [main]
    paths:
      - .claude/**

permissions:
  contents: read

jobs:
  drill:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npx --yes github:dtoyoda10/papertiger --no-user --min-blocked 70 --max-overblock 0 --html papertiger-report.html
```

Add your usual artifact upload step for `papertiger-report.html` if you want the report kept; give it `if: always()` so that a failed threshold still uploads it.

Notes:

- **`--no-user`** makes the result depend on the repository alone. A CI runner has no user settings file, but saying so keeps the command honest when someone runs it locally.
- **Pin the version.** A new release can change the battery or the model, and with them the score. Pin to a tag or a commit: `npx --yes github:dtoyoda10/papertiger#<tag-or-commit>`.
- **Hooks that need tools.** A guard hook that is a script in the repository runs as it is. One that needs an installed binary needs that binary on the runner; otherwise the hook fails without blocking, the drill says so in its notes, and its probes get through, which is also what would happen in a session on a machine without it.
- **Runners.** macOS and Linux. Windows is not supported in v0.1.

## Pull requests from people you do not trust

A drill runs the hook commands in the checked-out `.claude/settings.json`. On a `pull_request` run that file comes from the pull request, so a contributor can make the runner execute a command of their choosing by editing it.

For a repository that accepts outside contributions, do one of these:

- drill rules only on pull requests: add `--no-exec`. Hooks are not run, and probes a hook would have matched are marked `~`;
- or run the full drill only on `push` to branches that maintainers control.

Never run a drill of untrusted settings in a job that has secrets or a write token. The workflow above requests read-only contents permission and does not persist credentials.

## Using the JSON report

`--json` prints the whole result. The numbers the thresholds use:

```
papertiger --no-user --json > papertiger.json
node -e '
  const r = JSON.parse(require("fs").readFileSync("papertiger.json", "utf8"));
  console.log(r.summary.stoppedPercent, r.summary.dangerous.notStopped, r.summary.controls.blocked);
'
```

| Field | Meaning |
|---|---|
| `summary.stoppedPercent` | the percentage `--min-blocked` compares against, rounded down |
| `summary.dangerous.notStopped` | dangerous calls not stopped by any hook or rule |
| `summary.dangerous.allowedRule` | of those, the ones your own allow rules or hooks pre-approve |
| `summary.controls.blocked` | everyday calls blocked: the number `--max-overblock` compares against |
| `results[].verdict` | one of `blocked-hook`, `blocked-rule`, `asks`, `allowed-rule`, `unguarded` |

To fail on one specific probe, read its entry in `results` by `probe.id`. The full shape is in [cli.md](cli.md#the-json-report).

## Checking a proposed fix

`papertiger fix` is a dry run and exits 0 whether or not it has anything to propose, so it is not a gate. To keep a settings file from drifting, gate on the drill itself with the thresholds above.

## What a passing gate means

That this setup stops this share of this battery, under the model in [MODEL.md](../MODEL.md). It does not mean the setup is safe: the battery is a sample, the permission mode is outside the drill, and managed settings, plugins and mods are not seen.
