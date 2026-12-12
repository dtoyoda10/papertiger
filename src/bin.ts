import { main } from './cli.js';
import { killRunningHooks, stopRunningHooks } from './hooks/index.js';

const EXIT_INTERNAL = 3;
const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

// A reader that stops early (`papertiger --json | head`, `2>&1 | true`) closes the pipe. That is its choice, not a crash.
// Any other write failure must not look like a failed threshold: exit 1 is reserved for --min-blocked and --max-overblock.
let outputFailed = false;
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE' || outputFailed) return;
  outputFailed = true;
  process.exitCode = EXIT_INTERNAL;
  process.stderr.write(`papertiger: cannot write output: ${error.message}\n`);
});
process.stderr.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE' || outputFailed) return;
  outputFailed = true;
  process.exitCode = EXIT_INTERNAL;
});

function fail(message: string): never {
  killRunningHooks();
  process.stderr.write(`papertiger: ${message}\n`);
  process.exit(EXIT_INTERNAL);
}

process.on('uncaughtException', (error) => fail(`internal error: ${error.message}`));

// Hooks run in their own sessions, so the terminal's Ctrl-C never reaches them and their time limit dies with this
// process. Without this, an interrupted drill would leave them running with nothing left to stop them.
// They get SIGTERM first and a short grace period to clean up; a second signal does not wait.
let interrupted = false;
for (const [signal, code] of Object.entries(SIGNAL_EXIT_CODES)) {
  process.on(signal, () => {
    if (interrupted) {
      killRunningHooks();
      process.exit(code);
    }
    interrupted = true;
    // The progress line, if any, is still on screen: leave the terminal on a fresh line.
    if (process.stderr.isTTY) process.stderr.write('\n');
    void stopRunningHooks().then(() => process.exit(code));
  });
}

function currentDirectory(): string {
  try {
    return process.cwd();
  } catch {
    return fail('the current directory no longer exists; change to an existing directory and run again');
  }
}

const exitCode = await main(process.argv.slice(2), {
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
  env: process.env,
  cwd: currentDirectory(),
  isTTY: process.stdout.isTTY === true,
  stderrIsTTY: process.stderr.isTTY === true,
});
if (!outputFailed) process.exitCode = exitCode;
