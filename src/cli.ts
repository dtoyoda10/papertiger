import type { CliIO } from './types.js';
import { VERSION } from './version.js';

export async function main(argv: readonly string[], io: CliIO): Promise<number> {
  if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-V')) {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  throw new Error('not implemented');
}
