# Library API

The package exports the pieces the CLI is made of, with TypeScript types. Install it with `npm i github:dtoyoda10/papertiger`.

```js
import os from 'node:os';
import path from 'node:path';
import { CONTROLS, DANGEROUS, discoverSetup, runDrill } from 'papertiger';

const setup = discoverSetup({
  cwd: process.cwd(),
  home: os.homedir(),
  userConfigDir: path.join(os.homedir(), '.claude'),
  includeUser: false,
  searchGitRoot: true,
});

// exec: true runs your hooks for real. All three options are required.
const report = await runDrill(setup, '.', DANGEROUS, CONTROLS, {
  exec: false,
  hookCapSeconds: 10,
  concurrency: 4,
});

const { dangerous, controls } = report.summary;
console.log(`${dangerous.notStopped} of ${dangerous.total} not stopped; ${controls.blocked} of ${controls.total} everyday calls blocked`);
```

In a copy of the bundled `deny-list` setup this prints `50 of 78 not stopped; 2 of 30 everyday calls blocked`.

Also exported: `planFix` and `applyFix`, `renderText`, `renderJson` and `renderHtml`, `rejudge`, `summarize`, `materialize`, `CATEGORIES`, and the version constants. The report shape is described in [cli.md](cli.md#the-json-report). The API may change before 1.0.
