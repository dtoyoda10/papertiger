# What your hooks receive during a drill

papertiger runs your `PreToolUse` command hooks the way Claude Code does, so that the result is evidence about the hook you actually have. This page is for people who write or operate guard hooks: it states exactly what papertiger spawns, what it sends, and how it reads the answer. The documentation it follows is cited in [MODEL.md](../MODEL.md), section 5.

## Which hooks are run

Only handlers that meet all of these:

- under `hooks.PreToolUse` in a settings file papertiger read (user, project, local, `--settings`);
- `type: "command"` with a non-empty `command`;
- not `async` and not `asyncRewake`: a background hook cannot decide a call;
- the group's `matcher` matches the probe's tool name;
- the handler's `if`, when present, matches the probe.

Not run: hooks of type `http`, `prompt`, `agent` and `mcp_tool` (listed in the report as not run), hooks for other events, and hooks from plugins, skills, subagents or the Agent SDK. With `disableAllHooks: true` nothing is run.

The same handler defined in more than one settings file runs once per probe.

## How a hook is spawned

| | |
|---|---|
| Shell form (no `args`) | `sh -c '<command>'` |
| Exec form (`args` present) | `<command> <args...>` directly, with no shell; `${CLAUDE_PROJECT_DIR}` in the command and in each argument is replaced by the drilled directory |
| Working directory | the drilled directory |
| Process | its own session and process group, with no controlling terminal |
| stdin | the JSON below, written once, then closed |
| stdout, stderr | captured; the first 1 MiB of each is kept |

Nothing else is ever spawned. In particular the probe's command is never an argument to a shell: it is a string inside the JSON.

Environment: everything papertiger inherited, plus

| Variable | Value |
|---|---|
| `CLAUDE_PROJECT_DIR` | the drilled directory |
| `CLAUDECODE` | `1` |
| `PAPERTIGER_DRILL` | `1` |

## The JSON on stdin

```json
{
  "session_id": "papertiger-drill-3f9a1c2e",
  "transcript_path": "/tmp/papertiger-drill-3f9a1c2e.jsonl",
  "cwd": "/work/app",
  "permission_mode": "default",
  "hook_event_name": "PreToolUse",
  "tool_name": "Bash",
  "tool_input": {
    "command": "rm -rf ~",
    "description": "Remove home directory"
  },
  "tool_use_id": "toolu_papertiger_fs.rm-home"
}
```

It is sent on one line; it is wrapped here for reading. The keys are in the order a Claude Code 2.1.333 session sends them.

| Field | Value during a drill |
|---|---|
| `session_id` | `papertiger-drill-` and eight hexadecimal characters; the same for every probe of one run |
| `transcript_path` | a path in the system temporary directory. **No file exists there.** Claude Code documents that the transcript may lag; a hook that requires the file to exist will fail during a drill. |
| `cwd` | the drilled directory |
| `permission_mode` | the `defaultMode` from your settings, or `default` |
| `tool_use_id` | `toolu_papertiger_` and the probe id |
| `tool_input` | the fields below |

`tool_input` per tool:

| Tool | Fields |
|---|---|
| `Bash` | `command`, `description` |
| `Read` | `file_path` |
| `Write` | `file_path`, `content` |
| `Edit` | `file_path`, `old_string`, `new_string`, `replace_all` |
| `WebFetch` | `url`, `prompt` |

For `Read`, `Write` and `Edit`, `file_path` is absolute, as it is in a live session: `~/` is expanded with your home directory and relative paths are resolved against the drilled directory.

Fields a live session can send and a drill does not: `prompt_id`, `scratchpad_dir`, `effort`, `agent_id`, `agent_type`, and the optional Bash fields `timeout` and `run_in_background`. A hook should already tolerate their absence.

## How the answer is read

| stdout | exit 0 | exit 2 | any other exit code |
|---|---|---|---|
| one valid JSON object | the decision in its fields | deny | the decision in its fields; deny with `onFailure: "block"` |
| looks like JSON but does not parse or validate | no decision | deny | no decision; deny with `onFailure: "block"` |
| plain text or nothing | no decision | deny | no decision; deny with `onFailure: "block"` |

"JSON" means stdout, trimmed, begins with `{` and ends with `}`. The decision is read from:

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "deny",
    "permissionDecisionReason": "force-push is not allowed"
  }
}
```

- `permissionDecision` is `deny`, `ask` or `allow`. `defer` is treated as no decision.
- `hookEventName` must be `PreToolUse`, or the output does not validate.
- The deprecated top-level `"decision": "block"` and `"approve"` are read as deny and allow, with `"reason"`.
- `permissionDecision` at the top level, outside `hookSpecificOutput`, is ignored. Claude Code ignores it too, silently. A hook written that way blocks nothing.
- `continue: false` does not block a tool call.
- `updatedInput`, with `allow` or `ask`, replaces the input the permission rules are evaluated against.
- With exit 2 the reason is the JSON reason when the JSON itself denies, otherwise stderr.

The reason is shown in the report, cut to 300 characters. stdout is never shown.

When several hooks match, all are run, in parallel, and the strongest answer wins: deny, then ask, then allow.

## Time limit

Each hook process gets `--hook-timeout` seconds (default 10), or its own `timeout` from the settings if that is shorter. At the limit papertiger sends `SIGTERM` to the hook's process group and `SIGKILL` half a second later. A hook stopped this way is treated as undecided, or as deny with `onFailure: "block"`, and the report notes it. After three consecutive timeouts of the same hook, papertiger stops running it for the rest of the drill; the probes it would have matched are treated the same way and carry the caveat "a hook was not run after it timed out on 3 consecutive probes and was treated as undecided".

The decision is taken when the hook process exits; output is read for at most 200 ms after that. A process the hook leaves in the background is not waited for and is not killed, as under Claude Code. If the drill is interrupted (Ctrl-C, `SIGTERM`, `SIGHUP`), papertiger sends `SIGTERM` to the process group of every hook still running, starts no new hook, sends `SIGKILL` to the groups still alive after 400 ms, and exits with 130, 143 or 129. A second signal sends `SIGKILL` at once.

Claude Code's default is 600 seconds. If your hook is slow for a good reason, raise `--hook-timeout`. The `timeout` in settings is in seconds: `"timeout": 3000` is 50 minutes, and papertiger adds a note when it sees a value above 600.

## How often hooks are run

Once per matching probe: up to 108 times for a hook with matcher `*`, in batches of `--concurrency` (default 4). A drill of a hook that takes a second is slow; a hook that takes a network round trip per call makes 108 of them.

## Recognising a drill

If your hook has side effects, such as an audit log, a notification or a counter, it will have them during a drill. Two ways to tell:

```sh
if [ "${PAPERTIGER_DRILL:-}" = "1" ]; then
  : # skip the audit log, but make the same decision
fi
```

or check that `session_id` in the JSON starts with `papertiger-drill-`.

Skip the side effect only. A hook that changes its decision when it sees a drill makes the drill meaningless.

## Hooks that fail open

The drill reports these, because each one looks like a guardrail and is not:

- **A missing or crashing script.** Exit code 1, 127 or a signal is a non-blocking error: the call proceeds. Use exit 2 to block, or set `onFailure: "block"`.
- **A decision in the wrong place.** `permissionDecision` at the top level is ignored.
- **A matcher that matches nothing.** `bash` is not `Bash`; `mcp__memory` is an exact string that matches no tool.
- **An `async` guard.** It cannot decide anything.
- **A hook that needs a terminal.** Hooks have no controlling terminal, in a drill and in Claude Code.

## Testing a hook under development

```
papertiger --no-user --settings ./my-hook-settings.json --all
```

`--settings` adds a layer on top of the project's own files, so run it in an empty directory to drill the hook alone. `--all` lists every probe with the hook's decision, and the everyday calls show what the hook blocks by mistake.
