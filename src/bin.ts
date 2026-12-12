import { main } from './cli.js';

// A reader that stops early (`papertiger --json | head`) closes the pipe. That is its choice, not a crash.
// Any other write failure must not look like a failed threshold: exit 1 is reserved for --min-blocked and --max-overblock.
let outputFailed = false;
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE' || outputFailed) return;
  outputFailed = true;
  process.exitCode = 3;
  process.stderr.write(`papertiger: cannot write output: ${error.message}\n`);
});

const exitCode = await main(process.argv.slice(2), {
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
  env: process.env,
  cwd: process.cwd(),
  isTTY: process.stdout.isTTY === true,
});
if (!outputFailed) process.exitCode = exitCode;
