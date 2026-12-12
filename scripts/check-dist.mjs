// Fails when the committed dist/ differs from a fresh build.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fresh = mkdtempSync(join(tmpdir(), 'papertiger-dist-'));
const listFiles = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort();
try {
  execFileSync(process.execPath, [join(root, 'scripts/build.mjs'), fresh], { cwd: root, stdio: 'inherit' });
  const committed = join(root, 'dist');
  const want = listFiles(fresh);
  const have = listFiles(committed);
  const stale = [];
  if (want.join('\n') !== have.join('\n')) stale.push(`file list differs: built [${want}] committed [${have}]`);
  for (const name of want) {
    if (have.includes(name) && !readFileSync(join(fresh, name)).equals(readFileSync(join(committed, name)))) {
      stale.push(`${name} differs`);
    }
  }
  if (stale.length > 0) {
    console.error(`dist/ is stale. Run "npm run bundle" and commit the result.\n  ${stale.join('\n  ')}`);
    // Not process.exit(): that would skip the cleanup below.
    process.exitCode = 1;
  } else {
    console.log(`dist/ matches a fresh build (${want.length} files).`);
  }
} finally {
  rmSync(fresh, { recursive: true, force: true });
}
