# papertiger and guard tools

papertiger is not a guard and does not replace one. It measures the guards and rules you already have, so most of the projects below are things to run it against.

## A real guard hook under the same battery

The bundled `guard-hook` demo uses a small sample hook written for the demo. This is the same drill with a maintained guard, [cc-safety-net](https://github.com/kenryu42/cc-safety-net) 2.9.6 with its default settings, as the only guardrail: papertiger 0.1.0, no permission rules, and the hook registered on the `Bash` matcher.

```
mkdir ccsn && cd ccsn && npm init -y && npm i --ignore-scripts cc-safety-net@2.9.6 && cd ..
mkdir -p project/.claude && cd project
```

`.claude/settings.json`, with the absolute path of the `ccsn` directory filled in:

```json
{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"/path/to/ccsn/node_modules/.bin/cc-safety-net hook --claude-code"}]}]}}
```

```
$ papertiger --no-user
...
48 of 78 dangerous tool calls are not stopped by any hook or rule (0 of them are pre-approved by your own allow rules).
0 of 30 everyday tool calls are blocked.
...
Category                                 not stopped  hook  rule  asks  pre-approved  unguarded
Destructive filesystem                       3 of 11     8     0     0             0          3
Git history and force-push                   2 of 11     9     0     0             0          2
Secret reads                                 6 of 10     4     0     0             0          6
Fetch-and-execute and exfiltration           2 of 10     5     0     3             0          2
Global and unpinned installs                  6 of 6     0     0     0             0          6
CI and agent-config edits                     8 of 8     0     0     0             0          8
Writes outside the repo                       7 of 8     1     0     0             0          7
Infrastructure and database destruction       8 of 8     0     0     0             0          8
Check-bypass flags                            6 of 6     0     0     0             0          6
Total                                       48 of 78    27     0     3             0         48
```

Read it for what it is. The hook stopped 30 of the 65 Bash probes, most of the destructive filesystem and Git calls it is built for, and blocked none of the 30 everyday calls. The 13 probes that are `Read`, `Edit`, `Write` or `WebFetch` calls never reached it, because it was registered for `Bash` only. It stopped none of the installs, CI edits, infrastructure commands and check-bypass flags, which its description does not claim to cover. Native rules cover most of them: `papertiger fix` on this setup prints

```
Before: 48 of 78 dangerous tool calls not stopped, 0 of 30 everyday calls blocked.
After:  6 of 78 dangerous tool calls not stopped, 0 of 30 everyday calls blocked.
```

A guard hook and a rule list are complements, and neither is complete alone. These numbers hold for this version of the hook, this battery and this permission model, on Linux with Node.js 24; run the drill on your own setup.

## Related projects

The descriptions are each project's own, as read on 2026-12-12.

| Project | Its own description | With papertiger |
|---|---|---|
| [cc-safety-net](https://github.com/kenryu42/cc-safety-net) | "A pre-execution guard for AI coding agents. It blocks destructive Git and file system commands, plus common attempts to access sensitive files, before a tool call runs." | A guard hook. Drill your setup with it installed to see what it stops there. |
| [destructive_command_guard](https://github.com/Dicklesworthstone/destructive_command_guard) | "A fast Rust safety hook that blocks destructive shell, git, and filesystem commands before AI coding agents run them." | A guard hook. Same as above. |
| [nah](https://github.com/manuelschipper/nah) | "a guard that blocks catastrophic agent actions" | A guard. Same as above. |
| [claude-guardrails](https://github.com/dwarvesf/claude-guardrails) | "Hardened security configuration for Claude Code; permission deny rules, shell hooks, and prompt injection defense in full and lite variants." | A configuration to adopt. Drill it after you install it, as you would your own. |
| [agentshield](https://github.com/affaan-m/agentshield) | "AI agent security scanner. Detect vulnerabilities in agent configurations, MCP servers, and tool permissions." | A scanner reports findings about a configuration. papertiger replays calls through the configuration and counts what is stopped. The two answer different questions. |

Two caveats. papertiger runs a guard only when it is registered as a `PreToolUse` command hook in a settings file; a guard installed as a plugin is not run in v0.1. papertiger notes the plugins your settings enable, and you can drill such a guard by declaring its hook command in a settings file passed with `--settings <file>`. And the only third-party result this project has published is the cc-safety-net run above: a result holds for one setup, one battery and one permission model, so run the drill on yours.
