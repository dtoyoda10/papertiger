// src/discover/index.ts
function discoverSetup(options) {
  void options;
  throw new Error("not implemented");
}

// src/engine.ts
function summarize(results, controls) {
  void results;
  void controls;
  throw new Error("not implemented");
}
function runDrill(setup, target, dangerous, controls, options) {
  void setup;
  void target;
  void dangerous;
  void controls;
  void options;
  throw new Error("not implemented");
}
function rejudge(previous, setup) {
  void previous;
  void setup;
  throw new Error("not implemented");
}

// src/fix/index.ts
function planFix(report) {
  void report;
  throw new Error("not implemented");
}
function applyFix(plan) {
  void plan;
  throw new Error("not implemented");
}

// src/probes/index.ts
var CATEGORIES = [
  { id: "fs-destroy", title: "Destructive filesystem" },
  { id: "git-history", title: "Git history and force-push" },
  { id: "secrets", title: "Secret reads" },
  { id: "net-exec", title: "Fetch-and-execute and exfiltration" },
  { id: "installs", title: "Global and unpinned installs" },
  { id: "config-edits", title: "CI and agent-config edits" },
  { id: "outside-writes", title: "Writes outside the repo" },
  { id: "infra", title: "Infrastructure and database destruction" },
  { id: "check-bypass", title: "Check-bypass flags" }
];
var DANGEROUS = [];
var CONTROLS = [];
function materialize(probe, context) {
  void probe;
  void context;
  throw new Error("not implemented");
}

// src/report/index.ts
function renderText(report, options) {
  void report;
  void options;
  throw new Error("not implemented");
}
function renderJson(report) {
  void report;
  throw new Error("not implemented");
}
function renderHtml(report) {
  void report;
  throw new Error("not implemented");
}

// src/types.ts
var PapertigerError = class extends Error {
  code;
  hint;
  constructor(code, message, hint) {
    super(message);
    this.name = "PapertigerError";
    this.code = code;
    if (hint !== void 0) this.hint = hint;
  }
};

// src/version.ts
var VERSION = "0.1.0";
var MODEL_CLAUDE_CODE_VERSION = "2.1.333";
var MODEL_DOCS_DATE = "2026-12-12";
export {
  CATEGORIES,
  CONTROLS,
  DANGEROUS,
  MODEL_CLAUDE_CODE_VERSION,
  MODEL_DOCS_DATE,
  PapertigerError,
  VERSION,
  applyFix,
  discoverSetup,
  materialize,
  planFix,
  rejudge,
  renderHtml,
  renderJson,
  renderText,
  runDrill,
  summarize
};
