/**
 * The grammar of the pipeline form of `query/1`. A text becomes the name of a table and a list of stages. Each part has its place in the text.
 *
 * ```js
 * db.orders.aggregate([{ $match: { count: { $gt: 3 } } }])
 * ```
 *
 * The reader starts no code. It reads the values of JavaScript that a pipeline has: objects, lists, texts, numbers, `true`, `false` and `null`.
 * A key needs no quotes, a text can have single quotes, and a comma can be at the end of a list. Comments are good too.
 */

import { MAX_TEXT_DEPTH, MAX_TEXT_PARTS, TextFault, unsupported, type Span } from "./query-text.ts";

/** One field of an object: its key, the place of the key, and its value. */
export interface PipelineField {
  readonly key: string;
  readonly at: Span;
  readonly value: PipelineNode;
}

/** An object of a pipeline, with its fields in the order of the text. */
export type PipelineObject = Span & { readonly kind: "object"; readonly fields: readonly PipelineField[] };

/** A value of a pipeline with its place. */
export type PipelineNode = PipelineObject | (Span & { readonly kind: "list"; readonly items: readonly PipelineNode[] }) | (Span & { readonly kind: "value"; readonly value: string | number | boolean | null });

/** A text of the pipeline form: the table and the list of stages. */
export interface PipelineText {
  readonly table: string;
  readonly tableAt: Span;
  readonly stages: readonly PipelineNode[];
}

const SPACE = /(?:\s+|\/\/[^\n]*|\/\*[^]*?\*\/)+/y;
const NAME = /[A-Za-z_$][A-Za-z0-9_$]*/y;
const NUMBER = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const TEXT = /"(?:[^"\\\n]|\\[^])*"|'(?:[^'\\\n]|\\[^])*'/y;
const ESCAPE = /\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([^]))/g;
const ESCAPES: Readonly<Record<string, string>> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", 0: "\0", "\n": "" };
const WORDS: ReadonlyMap<string, boolean | null> = /* @__PURE__ */ new Map([["true", true], ["false", false], ["null", null]]);

/** The reader of one text. Each function reads one part from the offset `at`. */
class PipelineReader {
  private readonly text: string;
  private at = 0;
  private depth = 0;

  constructor(text: string) {
    this.text = text;
  }

  /** This function reads a pattern at the offset, and the space after it. */
  private match(pattern: RegExp): (Span & { readonly raw: string }) | undefined {
    pattern.lastIndex = this.at;
    const raw = pattern.exec(this.text)?.[0];
    if (raw === undefined) return undefined;
    const start = this.at;
    this.at += raw.length;
    if (pattern !== SPACE) this.match(SPACE);
    return { raw, start, end: start + raw.length };
  }

  private take(mark: string): Span | undefined {
    if (!this.text.startsWith(mark, this.at)) return undefined;
    const start = this.at;
    this.at += mark.length;
    this.match(SPACE);
    return { start, end: start + mark.length };
  }

  /** This function gives the place of the next sign, or the end of the text. */
  private get here(): Span {
    const one = this.at < this.text.length ? String.fromCodePoint(this.text.codePointAt(this.at)!) : "";
    return { start: this.at, end: this.at + one.length };
  }

  private fault(wanted: string): TextFault {
    const here = this.here;
    const found = this.text.slice(here.start, here.end);
    if (found === '"' || found === "'") return new TextFault({ start: here.start, end: this.text.length }, `the text has no end of this ${found}. Write ${found} at its end, on the same line.`);
    if (this.text.startsWith("/*", this.at)) return new TextFault({ start: here.start, end: this.text.length }, "the comment has no end. Write */ at its end.");
    return new TextFault(here, `the text needs ${wanted} here, not ${found === "" ? "the end of the text" : `"${found}"`}.`);
  }

  private need(mark: string, wanted = `"${mark}"`): Span {
    const found = this.take(mark);
    if (found === undefined) throw this.fault(wanted);
    return found;
  }

  private string(): (Span & { readonly value: string }) | undefined {
    const found = this.match(TEXT);
    if (found === undefined) return undefined;
    const value = found.raw.slice(1, -1).replace(ESCAPE, (_, code: string | undefined, short: string | undefined, sign: string) => {
      const hex = code ?? short;
      return hex === undefined ? (ESCAPES[sign] ?? sign) : String.fromCharCode(Number.parseInt(hex, 16));
    });
    return { start: found.start, end: found.end, value };
  }

  /** This function reads a full text. */
  pipeline(): PipelineText {
    this.match(SPACE);
    const db = this.match(NAME);
    if (db?.raw !== "db") throw new TextFault(db ?? this.here, 'start the text with the table and its pipeline, for example db.orders.aggregate([ { $match: { count: 4 } } ]).');
    const { table, tableAt } = this.table();
    this.need(".", '"." and aggregate');
    const method = this.match(NAME);
    if (method === undefined) throw this.fault("aggregate");
    if (method.raw !== "aggregate") throw unsupported(method, `the method ${method.raw}`, "Use aggregate with a list of stages.");
    this.need("(");
    const list = this.node();
    if (list.kind !== "list") throw new TextFault(list, "aggregate needs a list of stages, for example [ { $limit: 10 } ].");
    if (list.items.length > MAX_TEXT_PARTS) throw new TextFault(list.items[MAX_TEXT_PARTS]!, `the pipeline has more than ${MAX_TEXT_PARTS} stages. Make it smaller.`);
    if (this.take(",") !== undefined && !this.text.startsWith(")", this.at)) throw unsupported(this.node(), "the options of aggregate");
    this.need(")");
    this.take(";");
    if (this.at < this.text.length) throw this.fault("the end of the text");
    return { table, tableAt, stages: list.items };
  }

  /** This function reads the table: `.orders`, `.getCollection("my-orders")` or `["my-orders"]`. */
  private table(): Pick<PipelineText, "table" | "tableAt"> {
    const open = this.take("[");
    if (open === undefined) {
      this.need(".", '"." and the name of a table');
      const name = this.match(NAME);
      if (name === undefined) throw this.fault("the name of a table");
      if (name.raw !== "getCollection") return { table: name.raw, tableAt: name };
      this.need("(");
    }
    const name = this.string();
    if (name === undefined) throw this.fault("the name of a table in quotes");
    this.need(open === undefined ? ")" : "]");
    return { table: name.value, tableAt: name };
  }

  private node(): PipelineNode {
    if (++this.depth > MAX_TEXT_DEPTH) throw new TextFault(this.here, "the text has too many levels. Make it simpler.");
    const node = this.value();
    this.depth--;
    return node;
  }

  private value(): PipelineNode {
    const string = this.string();
    if (string !== undefined) return { kind: "value", ...string };
    const number = this.match(NUMBER);
    if (number !== undefined) {
      const { raw, start, end } = number;
      if (/[A-Za-z0-9_$.]/.test(this.text[end] ?? "")) throw new TextFault({ start, end: end + 1 }, `"${this.text.slice(start, end + 1)}" is not a number.`);
      if (!Number.isFinite(Number(raw))) throw new TextFault(number, "the number is too large.");
      // The value -0 becomes 0, because JSON does not tell the two.
      return { kind: "value", value: Number(raw) + 0, start, end };
    }
    const open = this.take("{");
    if (open !== undefined) return this.object(open);
    const bracket = this.take("[");
    if (bracket !== undefined) {
      const items: PipelineNode[] = [];
      for (;;) {
        const end = this.take("]");
        if (end !== undefined) return { kind: "list", items, start: bracket.start, end: end.end };
        items.push(this.node());
        if (!this.text.startsWith("]", this.at)) this.need(",", '"," or "]"');
      }
    }
    return this.word();
  }

  private object(open: Span): PipelineObject {
    const fields: PipelineField[] = [];
    const keys = new Set<string>();
    for (;;) {
      const close = this.take("}");
      if (close !== undefined) return { kind: "object", fields, start: open.start, end: close.end };
      const quoted = this.string();
      const name = quoted === undefined ? this.match(NAME) : undefined;
      const key = quoted?.value ?? name?.raw;
      const at = quoted ?? name;
      if (key === undefined || at === undefined) throw this.fault('the name of a field or "}"');
      // JavaScript keeps only the last one of two equal keys, and a part of the query goes with no word.
      if (keys.has(key)) throw new TextFault(at, `the object has the field "${key}" two times. Put the two parts in one value, or use $and.`);
      keys.add(key);
      if (keys.size > MAX_TEXT_PARTS) throw new TextFault(at, `the object has more than ${MAX_TEXT_PARTS} fields. Make it smaller.`);
      this.need(":", `":" and the value of "${key}"`);
      fields.push({ key, at: { start: at.start, end: at.end }, value: this.node() });
      if (!this.text.startsWith("}", this.at)) this.need(",", '"," or "}"');
    }
  }

  private word(): PipelineNode {
    if (this.text[this.at] === "/" && this.text[this.at + 1] !== "*") throw unsupported(this.here, "a regular expression", "Compare the full value, or use $in with a list.");
    const word = this.match(NAME);
    if (word === undefined) throw this.fault("a value");
    const { raw, start, end } = word;
    const value = WORDS.get(raw);
    if (value !== undefined) return { kind: "value", value, start, end };
    if (raw === "new" || this.text.startsWith("(", this.at)) {
      const name = raw === "new" ? (this.match(NAME) ?? word) : word;
      throw unsupported({ start, end: name.end }, `the function ${name.raw}`, 'Write the value as a text or a number. A day is a text, for example "2026-12-01".');
    }
    throw new TextFault(word, `"${raw}" is not a value. Write a text in quotes.`);
  }
}

/** This function reads the table and the stages of a pipeline text. A fault of the text throws a `TextFault`. */
export function readPipeline(text: string): PipelineText {
  return new PipelineReader(text).pipeline();
}
