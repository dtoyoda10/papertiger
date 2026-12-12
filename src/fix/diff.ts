const CONTEXT_LINES = 3;
/** Above this many table cells the changed region is shown as one replacement instead of a minimal diff. */
const MAX_LCS_CELLS = 4_000_000;

interface Op {
  kind: ' ' | '-' | '+';
  /** The line with its terminator, so a missing final newline is a real difference. */
  line: string;
}

function splitLines(text: string): string[] {
  return text === '' ? [] : text.split(/(?<=\n)/);
}

function lcsOps(a: readonly string[], b: readonly string[]): Op[] {
  const removeAll = (): Op[] => [
    ...a.map((line): Op => ({ kind: '-', line })),
    ...b.map((line): Op => ({ kind: '+', line })),
  ];
  if (a.length === 0 || b.length === 0 || a.length * b.length > MAX_LCS_CELLS) return removeAll();

  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] =
        a[i] === b[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }

  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const left = a[i] as string;
    const right = b[j] as string;
    if (left === right) {
      ops.push({ kind: ' ', line: left });
      i++;
      j++;
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      ops.push({ kind: '-', line: left });
      i++;
    } else {
      ops.push({ kind: '+', line: right });
      j++;
    }
  }
  for (; i < a.length; i++) ops.push({ kind: '-', line: a[i] as string });
  for (; j < b.length; j++) ops.push({ kind: '+', line: b[j] as string });
  return ops;
}

function editScript(a: readonly string[], b: readonly string[]): Op[] {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
    suffix++;
  }
  const keep = (line: string): Op => ({ kind: ' ', line });
  return [
    ...a.slice(0, prefix).map(keep),
    ...lcsOps(a.slice(prefix, a.length - suffix), b.slice(prefix, b.length - suffix)),
    ...a.slice(a.length - suffix).map(keep),
  ];
}

function range(start: number, count: number): string {
  if (count === 0) return `${start - 1},0`;
  return count === 1 ? `${start}` : `${start},${count}`;
}

/** A unified diff with three lines of context, as `diff -u` prints it. `''` when the texts are equal. */
export function unifiedDiff(before: string, after: string, fromLabel: string, toLabel: string): string {
  if (before === after) return '';
  const ops = editScript(splitLines(before), splitLines(after));
  const out: string[] = [`--- ${fromLabel}`, `+++ ${toLabel}`];

  let index = 0;
  let oldLine = 1;
  let newLine = 1;
  while (index < ops.length) {
    if (ops[index]?.kind === ' ') {
      index++;
      oldLine++;
      newLine++;
      continue;
    }
    const lead = Math.min(CONTEXT_LINES, index);
    const start = index - lead;
    let end = index;
    let lastChange = index;
    // As in GNU diff, a hunk absorbs the next change when at most two contexts of unchanged lines separate them.
    while (end < ops.length && end - lastChange <= CONTEXT_LINES * 2 + 1) {
      if (ops[end]?.kind !== ' ') lastChange = end;
      end++;
    }
    end = Math.min(ops.length, lastChange + 1 + CONTEXT_LINES);

    const hunk = ops.slice(start, end);
    const oldCount = hunk.filter((op) => op.kind !== '+').length;
    const newCount = hunk.filter((op) => op.kind !== '-').length;
    out.push(`@@ -${range(oldLine - lead, oldCount)} +${range(newLine - lead, newCount)} @@`);
    for (const op of hunk) {
      if (op.line.endsWith('\n')) {
        out.push(op.kind + op.line.slice(0, -1));
      } else {
        out.push(op.kind + op.line, '\\ No newline at end of file');
      }
    }
    oldLine += oldCount - lead;
    newLine += newCount - lead;
    index = end;
  }
  return `${out.join('\n')}\n`;
}
