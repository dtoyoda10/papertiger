export interface Redirect {
  op: '>' | '>>' | '<';
  target: string;
}

export interface Subcommand {
  /** Source text of the subcommand, trimmed, redirections included. */
  text: string;
  /** Words after quote removal; no expansion is performed. */
  argv: string[];
  redirects: Redirect[];
}

export interface SplitResult {
  /** `false` when the command cannot be split with confidence; `subcommands` is then empty. */
  parseable: boolean;
  subcommands: Subcommand[];
}

const MAX_COMMAND_LENGTH = 10_000;
/** Substitutions and groups nest by recursion; far beyond any real command, well below the call-stack limit. */
const MAX_NESTING = 50;
const RESERVED_PREFIXES = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'time']);
const DROPPED_ALONE = new Set(['fi', 'done', 'esac', '}']);
const DROPPED_HEADS = new Set(['for', 'select', 'case', 'function']);
const WORD_TERMINATORS = new Set([' ', '\t', '\n', ';', '&', '|', ')']);
const DOUBLE_QUOTE_ESCAPABLE = new Set(['$', '`', '"', '\\']);

type Closer = ')' | '}' | '`' | null;

interface Word {
  /** Text after quote removal. */
  value: string;
  /** Source text, quotes included. */
  raw: string;
  /** Source offset just past the word. */
  end: number;
}

interface PendingCommand {
  /** Source offset of the first token, `-1` while the command is empty. */
  start: number;
  /** Source offset where a trailing comment cuts the command text short, `-1` when there is none. */
  commentAt: number;
  words: Word[];
  redirects: Redirect[];
  /** Subcommands found in substitutions; emitted after the command that contains them. */
  nested: Subcommand[];
  /** Contents of a `( ... )` or `{ ...; }` group in command position; only redirections may follow it. */
  group: Subcommand[] | null;
}

class Unparseable extends Error {}

class Scanner {
  private pos = 0;
  private heredocs: { delimiter: string; stripTabs: boolean }[] = [];

  private depth = 0;

  constructor(private readonly src: string) {}

  sequence(closer: Closer): Subcommand[] {
    if (this.depth === MAX_NESTING) throw new Unparseable();
    this.depth++;
    try {
      return this.commands(closer);
    } finally {
      this.depth--;
    }
  }

  private commands(closer: Closer): Subcommand[] {
    const { src } = this;
    const out: Subcommand[] = [];
    let cmd = emptyCommand();
    // Set after `&&`, `||`, `|` and `|&`: the list is incomplete until another command follows.
    let dangling = false;

    const finish = (end: number): boolean => {
      const had = cmd.start !== -1;
      if (cmd.group !== null) {
        cmd.group.at(-1)?.redirects.push(...cmd.redirects);
        out.push(...cmd.group, ...cmd.nested);
      } else if (had) {
        const built = this.build(cmd, cmd.commentAt === -1 ? end : cmd.commentAt);
        if (built !== null) out.push(built);
        out.push(...cmd.nested);
      }
      cmd = emptyCommand();
      return had;
    };
    const close = (end: number): Subcommand[] => {
      if (!finish(end) && dangling) throw new Unparseable();
      return out;
    };

    for (;;) {
      this.skipBlanks();
      const c = src[this.pos];
      if (c === undefined) {
        if (closer !== null) throw new Unparseable();
        return close(this.pos);
      }
      if (c === '#') {
        cmd.commentAt = this.pos;
        const eol = src.indexOf('\n', this.pos);
        this.pos = eol === -1 ? src.length : eol;
        continue;
      }
      if (c === '\n') {
        if (finish(this.pos)) dangling = false;
        this.pos++;
        this.skipHeredocBodies();
        continue;
      }
      if (c === ')' || (c === '`' && closer === '`')) {
        if (c !== closer) throw new Unparseable();
        const result = close(this.pos);
        this.pos++;
        return result;
      }
      if (c === ';' || c === '|' || (c === '&' && src[this.pos + 1] !== '>')) {
        const two = src.slice(this.pos, this.pos + 2);
        const op = two === '&&' || two === '||' || two === '|&' ? two : c;
        if (!finish(this.pos)) throw new Unparseable();
        this.pos += op.length;
        dangling = op !== ';' && op !== '&';
        continue;
      }
      const isRedirect = c === '&' || ((c === '<' || c === '>') && src[this.pos + 1] !== '(');
      if (isRedirect) {
        if (cmd.start === -1) cmd.start = this.pos;
        this.redirect(cmd, closer);
        continue;
      }
      if (c === '(') {
        this.openGroup(cmd, this.pos);
        this.pos++;
        cmd.group = this.sequence(')');
        continue;
      }

      const start = this.pos;
      const word = this.word(cmd.nested, closer);
      if (word.raw === '}' && closer === '}' && cmd.start === -1) return close(start);
      if (word.raw === '{' && cmd.group === null && cmd.words.every(isReservedPrefix)) {
        this.openGroup(cmd, start);
        cmd.group = this.sequence('}');
        continue;
      }
      if (cmd.start === -1) cmd.start = start;
      const next = src[this.pos];
      if (/^\d+$/.test(word.raw) && (next === '<' || next === '>') && src[this.pos + 1] !== '(') {
        this.redirect(cmd, closer);
        continue;
      }
      if (cmd.group !== null) throw new Unparseable();
      cmd.words.push(word);
    }
  }

  private openGroup(cmd: PendingCommand, start: number): void {
    if (cmd.group !== null || !cmd.words.every(isReservedPrefix)) throw new Unparseable();
    if (cmd.start === -1) cmd.start = start;
    cmd.words = [];
  }

  private build(cmd: PendingCommand, end: number): Subcommand | null {
    let skip = 0;
    while (skip < cmd.words.length && isReservedPrefix(cmd.words[skip]!)) {
      // `time -p` is one prefix: the flag belongs to the keyword, not to the command it times.
      skip += cmd.words[skip]!.raw === 'time' && cmd.words[skip + 1]?.raw === '-p' ? 2 : 1;
    }
    const kept = cmd.words.slice(skip);
    const head = kept[0]?.raw ?? '';
    if (kept.length === 0 && cmd.redirects.length === 0) return null;
    if (kept.length === 1 ? DROPPED_ALONE.has(head) : DROPPED_HEADS.has(head)) return null;
    const textStart = skip > 0 ? cmd.words[skip - 1]!.end : cmd.start;
    return {
      text: this.src.slice(textStart, end).trim(),
      argv: kept.map((word) => word.value),
      redirects: cmd.redirects,
    };
  }

  /** Spaces, tabs and backslash-newline continuations. */
  private skipBlanks(): void {
    const { src } = this;
    for (;;) {
      const c = src[this.pos];
      if (c === ' ' || c === '\t') this.pos++;
      else if (c === '\\' && src[this.pos + 1] === '\n') this.pos += 2;
      else return;
    }
  }

  private skipHeredocBodies(): void {
    const { src } = this;
    for (const { delimiter, stripTabs } of this.heredocs) {
      while (this.pos < src.length) {
        const eol = src.indexOf('\n', this.pos);
        const line = src.slice(this.pos, eol === -1 ? src.length : eol);
        this.pos = eol === -1 ? src.length : eol + 1;
        if ((stripTabs ? line.replace(/^\t+/, '') : line) === delimiter) break;
      }
    }
    this.heredocs = [];
  }

  /** Called at `<`, `>` or `&>`, after any file-descriptor digits were consumed. */
  private redirect(cmd: PendingCommand, closer: Closer): void {
    const { src } = this;
    if (src[this.pos] === '&') this.pos++;
    let op: Redirect['op'] = '<';
    if (src[this.pos++] === '<') {
      if (src.startsWith('<<', this.pos)) {
        this.pos += 2;
        this.operand(cmd, closer);
        return;
      }
      if (src[this.pos] === '<') {
        this.pos++;
        const stripTabs = src[this.pos] === '-';
        if (stripTabs) this.pos++;
        this.heredocs.push({ delimiter: this.operand(cmd, closer), stripTabs });
        return;
      }
    } else if (src[this.pos] === '>') {
      this.pos++;
      op = '>>';
    } else {
      if (src[this.pos] === '|') this.pos++;
      op = '>';
    }
    const duplicatesFd = src[this.pos] === '&';
    if (duplicatesFd) this.pos++;
    const target = this.operand(cmd, closer);
    if (duplicatesFd && /^(\d+-?|-)$/.test(target)) return;
    if (target !== '/dev/null') cmd.redirects.push({ op, target });
  }

  private operand(cmd: PendingCommand, closer: Closer): string {
    this.skipBlanks();
    const word = this.word(cmd.nested, closer);
    if (word.raw === '') throw new Unparseable();
    return word.value;
  }

  private word(nested: Subcommand[], closer: Closer): Word {
    const { src } = this;
    const start = this.pos;
    let value = '';
    for (;;) {
      const c = src[this.pos];
      if (c === undefined || WORD_TERMINATORS.has(c)) break;
      if (c === '`' && closer === '`') break;
      const next = src[this.pos + 1];
      if (c === '<' || c === '>') {
        if (next !== '(') break;
        value += this.substitution(nested, ')', 2);
      } else if (c === '(') {
        throw new Unparseable();
      } else if (c === '\\') {
        if (next !== '\n') value += next ?? '\\';
        this.pos += next === undefined ? 1 : 2;
      } else if (c === "'") {
        const end = src.indexOf("'", this.pos + 1);
        if (end === -1) throw new Unparseable();
        value += src.slice(this.pos + 1, end);
        this.pos = end + 1;
      } else if (c === '"') {
        value += this.doubleQuoted(nested);
      } else if (c === '`') {
        value += this.substitution(nested, '`', 1);
      } else if (c === '$' && next === '(') {
        value += src[this.pos + 2] === '(' ? this.arithmetic() : this.substitution(nested, ')', 2);
      } else {
        value += c;
        this.pos++;
      }
    }
    return { value, raw: src.slice(start, this.pos), end: this.pos };
  }

  private doubleQuoted(nested: Subcommand[]): string {
    const { src } = this;
    let value = '';
    this.pos++;
    for (;;) {
      const c = src[this.pos];
      const next = src[this.pos + 1];
      if (c === undefined) throw new Unparseable();
      if (c === '"') {
        this.pos++;
        return value;
      }
      if (c === '\\' && next !== undefined && (DOUBLE_QUOTE_ESCAPABLE.has(next) || next === '\n')) {
        if (next !== '\n') value += next;
        this.pos += 2;
      } else if (c === '`') {
        value += this.substitution(nested, '`', 1);
      } else if (c === '$' && next === '(') {
        value += src[this.pos + 2] === '(' ? this.arithmetic() : this.substitution(nested, ')', 2);
      } else {
        value += c;
        this.pos++;
      }
    }
  }

  /** Recurses into a substitution whose opener is `openerLength` characters long; returns its source text. */
  private substitution(nested: Subcommand[], closer: ')' | '`', openerLength: number): string {
    const start = this.pos;
    this.pos += openerLength;
    nested.push(...this.sequence(closer));
    return this.src.slice(start, this.pos);
  }

  /** `$(( ... ))` is arithmetic: nothing in it runs a command, so it is copied through unsplit. */
  private arithmetic(): string {
    const { src } = this;
    const start = this.pos;
    this.pos += 3;
    for (let depth = 2; depth > 0; this.pos++) {
      const c = src[this.pos];
      if (c === undefined) throw new Unparseable();
      if (c === '(') depth++;
      else if (c === ')') depth--;
    }
    return src.slice(start, this.pos);
  }
}

function emptyCommand(): PendingCommand {
  return { start: -1, commentAt: -1, words: [], redirects: [], nested: [], group: null };
}

function isReservedPrefix(word: Word): boolean {
  return RESERVED_PREFIXES.has(word.raw);
}

export function splitCommand(command: string): SplitResult {
  if (command.length > MAX_COMMAND_LENGTH) return { parseable: false, subcommands: [] };
  try {
    return { parseable: true, subcommands: new Scanner(command).sequence(null) };
  } catch (error) {
    if (error instanceof Unparseable) return { parseable: false, subcommands: [] };
    throw error;
  }
}
