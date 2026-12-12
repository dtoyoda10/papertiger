## What this changes

<!-- One or two sentences. Link the issue it closes, if any. -->

## Why

<!-- The setup, verdict or bug that motivated it. -->

## What you ran

<!-- Tick only what you ran and saw pass. If something fails, say so here. -->

- [ ] `npm run lint`
- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run bundle` and committed the updated `dist/` (needed for any change under `src/` or `fixtures/demo/`)
- [ ] `npm run check:dist`
- [ ] `npm run check:pack`

## If this changes the permission model or how hooks are run

- [ ] Linked the Claude Code documentation page and section that supports the change
- [ ] Added a test named after that section
- [ ] Updated `MODEL.md`, including "Known divergences" where the documentation is silent
- [ ] Did not special-case a probe id, and did not change a probe to get a different verdict

## If this changes the battery

- [ ] No fix rule changes the verdict of an everyday call
- [ ] Updated `docs/probes.md` and the counts in `README.md`
- [ ] Golden files regenerated with `UPDATE_GOLDEN=1 npm test`, not edited by hand, and the diff is explained below

## Checklist

- [ ] No code path passes a probe to a shell, a file API or the network; `test/safety/` is untouched or stricter
- [ ] Fixtures are synthetic: nothing copied from a real settings file, hook or machine
- [ ] No new runtime dependency
- [ ] `CHANGELOG.md` updated for anything a user would notice
