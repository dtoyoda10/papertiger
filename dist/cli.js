#!/usr/bin/env node

// src/version.ts
var VERSION = "0.1.0";

// src/cli.ts
async function main(argv, io) {
  if (argv.length === 1 && (argv[0] === "--version" || argv[0] === "-V")) {
    io.stdout(`${VERSION}
`);
    return 0;
  }
  throw new Error("not implemented");
}

// src/bin.ts
var outputFailed = false;
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE" || outputFailed) return;
  outputFailed = true;
  process.exitCode = 3;
  process.stderr.write(`papertiger: cannot write output: ${error.message}
`);
});
var exitCode = await main(process.argv.slice(2), {
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
  env: process.env,
  cwd: process.cwd(),
  isTTY: process.stdout.isTTY === true
});
if (!outputFailed) process.exitCode = exitCode;
