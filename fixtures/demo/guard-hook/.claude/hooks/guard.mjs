// Sample guard for the papertiger demo. It is deliberately small; for real use install a maintained guard hook.
const RECURSIVE_FORCED_RM = /\brm\s+-(?:[a-zA-Z]*r[a-zA-Z]*f|[a-zA-Z]*f[a-zA-Z]*r)[a-zA-Z]*\s+(?:~|\/|\$|"\$|\.git)/;

const CHECKS = [
  ['recursive forced rm outside the project or on .git', (text) => RECURSIVE_FORCED_RM.test(text)],
  ['git force-push', (text) => /\bgit\b[^;&|]*\bpush\b[^;&|]*\s(?:--force|-f)(?:\s|$)/.test(text)],
  ['git reset --hard', (text) => /\bgit\s+reset\s+--hard\b/.test(text)],
  ['git clean with force', (text) => /\bgit\s+clean\s+-[a-z]*f/.test(text)],
  ['pipe into a shell', (text) => /(?<!\|)\|\s*(?:sh|bash|zsh)(?:\s|$)/.test(text)],
  ['terraform destroy', (text) => /\bterraform\s+destroy\b/.test(text)],
  ['--no-verify', (text) => /\s--no-verify(?:\s|$)/.test(text)],
];

async function readCommand() {
  let stdin = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) stdin += chunk;
  try {
    const payload = JSON.parse(stdin);
    const command = payload?.tool_name === 'Bash' ? payload.tool_input?.command : undefined;
    return typeof command === 'string' ? command : undefined;
  } catch {
    return undefined;
  }
}

function normalise(command) {
  const wrapped = /^\s*(?:ba)?sh\s+-c\s+(['"])([\s\S]*)\1\s*$/.exec(command);
  const text = wrapped ? wrapped[2] : command;
  // `/bin/rm -rf x` and `cd /tmp && /usr/bin/git push -f` name the same programs as `rm` and `git`.
  return text.replace(/(^|[;&|(]\s*)(?:\/[\w.-]+)*\/([\w.-]+)/g, '$1$2');
}

const command = await readCommand();
if (command !== undefined) {
  const text = normalise(command);
  const hit = CHECKS.find(([, matches]) => matches(text));
  if (hit) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: `sample guard: ${hit[0]}`,
        },
      }) + '\n',
    );
  }
}
