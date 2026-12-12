// Proves the package works as shipped: packs it, installs the tarball into an empty project with no network
// and no build step, then runs the CLI, the library entry and a typecheck against the published declarations.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const work = mkdtempSync(join(tmpdir(), 'papertiger-pack-'));

class CommandFailure extends Error {}

function run(label, command, args, cwd) {
  try {
    return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const output = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim() || error.message;
    throw new CommandFailure(`\`${label} ${args.join(' ')}\` failed:\n${output}`);
  }
}
const npm = (args, cwd) => run('npm', 'npm', args, cwd);
const node = (args, cwd) => run('node', process.execPath, args, cwd);

const failures = [];
const expect = (ok, message) => {
  if (!ok) failures.push(message);
};

const libraryCheck = `
import { CONTROLS, DANGEROUS, VERSION } from 'papertiger';
console.log(JSON.stringify({ version: VERSION, dangerous: DANGEROUS.length, controls: CONTROLS.length }));
`;

const typesCheck = `
import { type DrillReport, type Probe, type Verdict, DANGEROUS, PapertigerError } from 'papertiger';
const first: Probe | undefined = DANGEROUS[0];
const verdict: Verdict = 'unguarded';
export const probe = [first?.id, verdict, new PapertigerError('usage', 'x').hint];
export type Report = DrillReport;
`;

let packed;
try {
  [packed] = JSON.parse(npm(['pack', '--json', '--pack-destination', work], root));
  const shipped = new Set(packed.files.map((file) => file.path));
  const required = [
    'dist/cli.js',
    'dist/index.js',
    'dist/index.d.ts',
    'fixtures/demo/no-guardrails/.claude/settings.json',
    'fixtures/demo/deny-list/.claude/settings.json',
    'fixtures/demo/guard-hook/.claude/settings.json',
    'fixtures/demo/guard-hook/.claude/hooks/guard.mjs',
    'MODEL.md',
    'README.md',
    'LICENSE',
  ];
  for (const path of required) expect(shipped.has(path), `tarball is missing ${path}`);
  const strays = [...shipped].filter((path) => /^(src|test|scripts|node_modules)\//.test(path));
  expect(strays.length === 0, `tarball ships development files: ${strays.join(', ')}`);

  const app = join(work, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'papertiger-pack-check', private: true, type: 'module' }));
  npm(['install', '--offline', '--no-audit', '--no-fund', join(work, packed.filename)], app);

  const demo = npm(['exec', '--offline', '--', 'papertiger', 'demo'], app);
  const headlines = demo.match(/^\d+ of \d+ dangerous tool calls are not stopped by any hook or rule/gm) ?? [];
  expect(headlines.length === 3, `demo printed ${headlines.length} headlines, expected one per bundled setup (3)`);
  const installedVersion = npm(['exec', '--offline', '--', 'papertiger', '--version'], app).trim();
  expect(installedVersion === version, `installed CLI reports version ${installedVersion}, package.json says ${version}`);

  writeFileSync(join(app, 'library.mjs'), libraryCheck);
  const library = JSON.parse(node(['library.mjs'], app));
  expect(library.version === version, `library VERSION is ${library.version}, package.json says ${version}`);
  expect(library.dangerous >= 60, `library exports ${library.dangerous} dangerous probes, expected at least 60`);
  expect(library.controls === 30, `library exports ${library.controls} controls, expected 30`);

  writeFileSync(join(app, 'types.ts'), typesCheck);
  const tsc = join(root, 'node_modules/typescript/bin/tsc');
  node([tsc, '--noEmit', '--strict', '--module', 'nodenext', '--target', 'es2022', 'types.ts'], app);
} catch (error) {
  if (!(error instanceof CommandFailure)) throw error;
  failures.push(error.message);
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures.length > 0) {
  const list = failures.map((failure) => failure.replaceAll('\n', '\n    ')).join('\n  ');
  console.error(`The packed tarball is broken. If dist/ is stale, run "npm run bundle" first.\n  ${list}`);
  process.exit(1);
}
console.log(`${packed.filename} installs offline and runs (${packed.files.length} files, ${Math.round(packed.size / 1024)} kB).`);
