import { type Envelope, type Json, type JsonRecord, type Key, type TypeRef, docEquals, isEnvelope, isRecord, typePath } from "./doc.ts";
import { type Result, countOverflow, describe, fail, isStackOverflow, ok } from "./errors.ts";
import type { EvalFn, Part } from "./evaluate.ts";
import type { MachinePart } from "./merge.ts";
import { encodeValue } from "./codec.ts";

/** The place of an operator: before its term, between two terms, or after its term. */
export type SyntaxFixity = "prefix" | "infix" | "postfix";

/**
 * The grouping of a chain of one infix operator. `left` reads `a - b - c` as `(a - b) - c`, and `right` reads
 * `a ^ b ^ c` as `a ^ (b ^ c)`. `none` refuses a chain. `flat` reads a chain as one document with each term.
 */
export type SyntaxAssoc = "left" | "right" | "none" | "flat";

/** One operator of a syntax profile. */
export interface SyntaxOperator {
  /** The text of the operator, for example `+`, `<>` or `and`. A word operator is a plain name. */
  readonly symbol: string;
  /** The place of the operator. */
  readonly fixity: SyntaxFixity;
  /** The precedence. A larger number binds more tightly. */
  readonly prec: number;
  /** The grouping of a chain of an infix operator. The default is `left`. */
  readonly assoc?: SyntaxAssoc;
  /** The type of the document that the operator makes, with dots between the keys, for example `ops.add` or `and`. */
  readonly kind: string;
}

/** The literal rules of a syntax profile. */
export interface SyntaxLiterals {
  /**
   * `false` removes the decimal numbers. The default is `true`. With `"loose"`, a number can also start with its
   * point or with a zero, for example `.5` and `007`, as in a spreadsheet (D382).
   */
  readonly numbers?: boolean | "loose";
  /**
   * `true` puts a minus sign right before a digit into the number, where a term starts. The default is `true`. With
   * `"words"`, the sign can also stand before a space and before the word of a number, for example `-Infinity`
   * (D291). Such a syntax has no prefix operator `-`.
   */
  readonly signed?: boolean | "words";
  /** `true` adds the hexadecimal numbers, for example `0xff`. The default is `false`. */
  readonly hex?: boolean;
  /** The texts: the quote and the escape of a quote. `false` removes the texts. The default is `"` with backslashes. */
  readonly strings?: false | { readonly quote?: '"' | "'"; readonly escape?: "backslash" | "double" };
  /** The words that are literals, with their values. The default is `true`, `false` and `null`. */
  readonly words?: Readonly<Record<string, unknown>>;
  /**
   * The kinds of the data envelopes of a text, a number and a truth value, with dots between the keys (K159, D65). A
   * literal in a place that takes a document gets its envelope. Such a place is the whole text, the document after a
   * header name, or an argument that its form names in `wrap`. Thus `list(1)` gives `list(number(1))`, and `print`
   * writes the envelope as the bare literal there. Without this field, a literal stays bare in each place.
   */
  readonly envelopes?: SyntaxEnvelopes;
  /**
   * `true` adds the literals of data (D291): a list `[1, "a"]` and a record `{"k": [true]}`, as JSON writes them.
   * Each key is a text, and each item is a literal that JSON writes or a literal of data. The field needs the texts,
   * and the form `{a: 1}` of `constructs.record` takes the same text. The default is `false`.
   */
  readonly data?: boolean;
  /**
   * The kind of a number as its exact text, with dots between the keys (D292). With `dec`, the text `0.10` gives the
   * document `{ type: "dec", value: "0.10" }`. The code of the kind reads the text, for example as a rational number,
   * thus no digit is lost. A bare number has no text in such a syntax. The field takes no `data` and no
   * `envelopes.number`. Without this field, a number is a float.
   */
  readonly decimal?: string;
}

/** The kinds of the data envelopes of the literals (K159, D65). A literal without a kind stays bare, for example `null`. */
export interface SyntaxEnvelopes {
  /** The kind of a finite number, for example `number`. */
  readonly number?: string;
  /** The kind of a text, for example `text`. */
  readonly text?: string;
  /** The kind of a truth value, for example `bool`. */
  readonly bool?: string;
}

/** A reference syntax that a pattern gives, for example the address `A1` of a cell. */
export interface SyntaxRefPattern {
  /** The pattern of the text of a reference. The parser tries it before a name. */
  readonly pattern: RegExp;
  /** This function gives the path of the reference from its text. */
  readonly read: (text: string) => readonly Key[];
  /** This function gives the text of a path, or `undefined` when the pattern does not write the path. */
  readonly write: (path: readonly unknown[]) => string | undefined;
}

/** The reference syntax of a syntax profile. */
export interface SyntaxRefs {
  /** The root of a bare name. The default is `names`. Thus `x` is the path `["names", "x"]`. */
  readonly bare?: string;
  /** The roots that the text names first, for example `self.price`. The default is `self`, `world`, `event` and `caps`. */
  readonly roots?: readonly string[];
  /** `false` removes the field steps `a.b`. The default is `true`. */
  readonly fields?: boolean;
  /** The patterns of other references. */
  readonly patterns?: readonly SyntaxRefPattern[];
  /** `true` puts `-` into a name after its first character, for example `full-name`. The default is `false`. */
  readonly dash?: boolean;
  /** `true` puts `$` into a name, also as its first character, for example `$item` (D291). The default is `false`. */
  readonly dollar?: boolean;
  /** `true` puts each letter and digit of Unicode into a name, for example `größe` (D382). The default is `false`. */
  readonly unicode?: boolean;
  /**
   * The quotes of a name that is not plain (D382). The default is `backticks`. With `brackets`, the text `[Unit price]`
   * is one name, and `this.[Unit price]` is a step. White space at the two ends is not a part of the name, and a name
   * with `]` has no text. Such a syntax has no literals of data and no index steps between brackets.
   */
  readonly quotes?: "backticks" | "brackets";
  /**
   * The kind of an index step `a[key]`, for example `ops.at`. A literal key of a reference extends the path of the
   * reference. Each other key gives this kind, with the value `[doc, key]`. A name step after a term that is not a
   * reference gives this kind too. Without this field, the syntax has no index steps.
   */
  readonly index?: string;
  /**
   * The kind of a filter step `a.*`, for example `ops.pluck`. The value is the term and each later name step:
   * `a.*.b` gives `[a, "b"]`. An index step ends the filter. The field needs `index`.
   */
  readonly filter?: string;
  /**
   * The kind of a call step `a.f(x)`, for example `ops.step` (D382). The value is the term and the document of the
   * call: `[a, f(x)]`. Then the name of a call has no dots. The field needs `index`.
   */
  readonly call?: string;
}

/** A call form: a name with arguments in parentheses that makes a construct, for example `if(test, then, else)`. */
export interface SyntaxForm {
  /**
   * The name in the text: a plain name, or plain names with dots between them, for example `math.product` (K161). A
   * name with dots needs the field steps of `refs.fields`, and its first key is not a word operator.
   */
  readonly name: string;
  /** The type of the document, with dots between the keys. */
  readonly kind: string;
  /**
   * The fields of the value, in the order of the arguments. Without them, the value is the list of the arguments. A
   * form `named` permits only these keys, and without them it permits each key.
   */
  readonly fields?: readonly string[];
  /** The smallest number of arguments. The default is the number of the fields, or `0`. Only `list` and `fields` read it. */
  readonly min?: number;
  /**
   * The way that the arguments make the value (D63). The default is `fields` with fields, or `list`.
   *
   * - `list`: the value is the list of the arguments, for example `list(1, 2)`.
   * - `fields`: the arguments go into the fields, in order, for example `if(test, then, else)`.
   * - `named`: each argument is a key and a document, and the value is a record, for example `panel(width: 300)`.
   * - `literal`: the one argument is a literal, and the value is its data, for example `text("big")`.
   * - `pairs`: the arguments are a key and a document in turn, and the value is a record (D291). Each key is a text,
   *   for example `record("a", 1, "b", x)`. The fields limit the keys, as in a form `named`.
   */
  readonly args?: SyntaxFormArgs;
  /**
   * The arguments that take a document (K159, D65): `true` for each argument, or the names of some fields. A literal
   * in such an argument gets its data envelope of `literals.envelopes`. Without that field, `wrap` changes nothing. A
   * form `literal` takes no `wrap`, and a form `list` takes only `true`.
   */
  readonly wrap?: boolean | readonly string[];
  /**
   * The fields that take data with documents in it (L1c, D177), for example the clauses of `handle`. Such an
   * argument is a list between brackets, a record between braces, or a document. A literal in it stays its data. A
   * record of data has no key `type`. A name of `data` is a field of the form, and it is not in `wrap`.
   */
  readonly data?: readonly string[];
  /**
   * The name of a domain with a codec (K143, D141). A form `literal` of the kind `ext.domain` needs it. The text
   * `date("2026-01-02")` then gives the value `{ domain: "date", data: "2026-01-02" }`. The syntax does not read the
   * data: the codec of the machine reads it at evaluation. Each other form takes no `domain`.
   */
  readonly domain?: string;
}

/** The way that the arguments of a call form make the value of its document (D63). */
export type SyntaxFormArgs = "list" | "fields" | "named" | "literal" | "pairs";

/** The call syntax of a syntax profile. */
export interface SyntaxCalls {
  /** The operations that a call `name(args)` can name. `true` permits each name. The default is `true`. */
  readonly ops?: boolean | readonly string[];
  /** The call forms of constructs. A form wins over an operation with the same name. */
  readonly forms?: readonly SyntaxForm[];
  /** The text between two arguments. The default is `,`. */
  readonly separator?: string;
  /**
   * `true` reads the name of a call without case, for example `fromjson(x)` as `fromJSON(x)`. The document has the
   * name of the form or of the list `ops`. The field needs a list in `ops`. The default is `false`.
   */
  readonly caseless?: boolean;
  /**
   * `true` reads the name of a call as one name (D291). A name in backticks is then always an operation, thus
   * `` `+`(1, 2, 3) `` applies `ops.+` to three terms, and `` `math.sum`(1) `` applies `ops.math.sum`. A name with dots
   * and without backticks is an issue. A call form has a plain name. The default is `false`.
   */
  readonly quoted?: boolean;
}

/** The text of the header of a document (K157, D62). */
export interface SyntaxHeader {
  /**
   * The symbol between a name and its document, for example `=` in `total = 2 + 3`. The text gives the document the
   * header `name`. Without the symbol, a document with a name has no text. The symbol is a group of symbols, and no
   * infix or postfix operator is the symbol or the start of it.
   */
  readonly bind?: string;
}

/**
 * The text forms of the constructs of the formula kit (K145, D127). Each field is the kind of one form, with dots
 * between the keys. A construct without a field has no text. Each text of a form was an issue before, and no form
 * reserves a name.
 */
export interface SyntaxConstructs {
  /** The kind of the form `{a: 1, b: x}`. Its value is a record of documents. */
  readonly record?: string;
  /** The kind of the form `let {a: 1} in a + 1`. Its value has the fields `bind` and `body`. */
  readonly let?: string;
  /** The kind of the form `(x, y) => x + y`. Its value has the fields `params` and `body`. */
  readonly fn?: string;
  /** The kind of the form `(f)(1, 2)`: a call of a value. Its value has the fields `fn` and `args`. */
  readonly call?: string;
}

/**
 * The text syntax of a language (D41): an operator table, literal rules, reference syntax and call syntax. `parse`
 * reads a text into a document, and `print` writes a document as text. The profile is data, thus a site, an editor
 * and a language read the same rules.
 */
export interface SyntaxProfile {
  /** The operators. */
  readonly operators?: readonly SyntaxOperator[];
  /** The literal rules. */
  readonly literals?: SyntaxLiterals;
  /** The reference syntax. */
  readonly refs?: SyntaxRefs;
  /** The call syntax. */
  readonly calls?: SyntaxCalls;
  /** The text of the header of a document. */
  readonly header?: SyntaxHeader;
  /** The text forms of the constructs. Without a field, the construct has no text. */
  readonly constructs?: SyntaxConstructs;
  /**
   * `true` reads each word operator, each literal word and each root without case, for example `TRUE` as `true`
   * (D382). The document has the word of the profile. `calls.caseless` is the same rule for the names of the calls.
   */
  readonly caseless?: boolean;
  /**
   * The deepest nesting that `parse` accepts. The default is `256`. The count is the depth of the document, plus one
   * level for each pair of parentheses. Thus each step of a chain counts one level: `a - b - c` nests `a` two times.
   * A chain of a `flat` operator is one level for all its terms. The parser gives an issue at the operator, or at the
   * term, that goes past the limit (SYNTAX.DEPTH). The limit of the kernel is `maxDepth` of the machine.
   */
  readonly maxDepth?: number;
}

/** A problem of a text: its character offset, its length and a message. */
export interface SyntaxIssue {
  /** The 0-based character offset of the problem. */
  readonly offset: number;
  /** The number of characters of the problem. `0` marks a place between two characters. */
  readonly length: number;
  /** The message. */
  readonly message: string;
}

/**
 * The most issues that `parse` gives for one text (D138). A person reads a list of this size, and a text with more
 * issues needs another kind of help.
 */
export const MAX_SYNTAX_ISSUES = 20;

/**
 * The place of a document in its text (D382): the 0-based character offset, the length, and the places of its parts. The
 * keys of `parts` are the keys of the place of an `EvalError`. Thus `spanAt` gives the text of a part that failed.
 */
export interface SyntaxSpan {
  /** The 0-based character offset of the part. */
  readonly offset: number;
  /** The number of characters of the part, with the parentheses around it. */
  readonly length: number;
  /** The place of each part of the value, by its key. A document without parts has no such field. */
  readonly parts?: Readonly<Record<string, SyntaxSpan>>;
}

/** The result of `parseSpans`: a document with the place of each part, or the problems of the text (D382). */
export type SpannedResult = { readonly ok: true; readonly doc: Json; readonly spans: SyntaxSpan } | { readonly ok: false; readonly issues: readonly SyntaxIssue[] };

/** The result of `parse`: a document, or the problems of the text in the order of their offsets (D138). */
export type ParseResult = { readonly ok: true; readonly doc: Json } | { readonly ok: false; readonly issues: readonly SyntaxIssue[] };

/**
 * The standard syntax of the formula kit. It gives the site and the playground a text form. The operators are
 * `or`, `and`, `not`, the comparisons, `+ - * / %`, a minus sign and `^`, from the loosest to the tightest. A call
 * `name(args)` applies the operation `ops.name`. `if(test, then, else)` and `list(items)` make the constructs. The
 * text `total = 2 + 3` gives the document the header name `total` (D62). The forms `{a: 1}`, `let {a: 1} in a`,
 * `(x) => x` and `(f)(1)` make `record`, `let`, `fn` and `call` (D127).
 */
export const STD_SYNTAX: SyntaxProfile = /* @__PURE__ */ Object.freeze({
  operators: [
    { symbol: "or", fixity: "infix", prec: 1, assoc: "flat", kind: "or" },
    { symbol: "and", fixity: "infix", prec: 2, assoc: "flat", kind: "and" },
    { symbol: "not", fixity: "prefix", prec: 3, kind: "ops.not" },
    { symbol: "==", fixity: "infix", prec: 4, assoc: "none", kind: "ops.eq" },
    { symbol: "!=", fixity: "infix", prec: 4, assoc: "none", kind: "ops.ne" },
    { symbol: "<", fixity: "infix", prec: 4, assoc: "none", kind: "ops.lt" },
    { symbol: "<=", fixity: "infix", prec: 4, assoc: "none", kind: "ops.le" },
    { symbol: ">", fixity: "infix", prec: 4, assoc: "none", kind: "ops.gt" },
    { symbol: ">=", fixity: "infix", prec: 4, assoc: "none", kind: "ops.ge" },
    { symbol: "+", fixity: "infix", prec: 5, kind: "ops.add" },
    { symbol: "-", fixity: "infix", prec: 5, kind: "ops.sub" },
    { symbol: "*", fixity: "infix", prec: 6, kind: "ops.mul" },
    { symbol: "/", fixity: "infix", prec: 6, kind: "ops.div" },
    { symbol: "%", fixity: "infix", prec: 6, kind: "ops.mod" },
    { symbol: "-", fixity: "prefix", prec: 7, kind: "ops.neg" },
    { symbol: "^", fixity: "infix", prec: 8, assoc: "right", kind: "ops.pow" },
  ],
  literals: { words: { true: true, false: false, null: null, undefined: undefined, NaN: NaN, Infinity: Infinity } },
  calls: {
    forms: [
      { name: "if", kind: "if", fields: ["test", "then", "else"], min: 2 },
      { name: "list", kind: "list" },
    ],
  },
  header: { bind: "=" },
  constructs: { record: "record", let: "let", fn: "fn", call: "call" },
} satisfies SyntaxProfile);

// === The compiled profile ===

interface Op {
  readonly symbol: string;
  readonly fixity: SyntaxFixity;
  readonly prec: number;
  readonly assoc: SyntaxAssoc;
  readonly type: Json;
  readonly kindKey: string;
  readonly word: boolean;
}

interface Form {
  readonly name: string;
  readonly type: Json;
  readonly args: SyntaxFormArgs;
  readonly fields: readonly string[] | undefined;
  readonly min: number;
  /** The arguments that take a document: `true` for each, or the names of the fields. */
  readonly wrap: boolean | ReadonlySet<string>;
  /** The domain of a form literal of `ext.domain` (D141). */
  readonly domain: string | undefined;
  /** The fields that take data with documents in it (D177). */
  readonly data: ReadonlySet<string>;
}

/** The type of a data envelope, and its key for a comparison with the path of a type. */
interface EnvelopeKind {
  readonly type: Json;
  readonly key: string;
}

interface Pattern {
  readonly sticky: RegExp;
  readonly whole: RegExp;
  readonly read: (text: string) => readonly Key[];
  readonly write: (path: readonly unknown[]) => string | undefined;
}

interface Compiled {
  readonly prefix: ReadonlyMap<string, Op>;
  readonly binary: ReadonlyMap<string, Op>;
  readonly prefixSymbols: readonly string[];
  readonly binarySymbols: readonly string[];
  readonly byKind: ReadonlyMap<string, readonly Op[]>;
  readonly numbers: boolean;
  readonly signed: boolean;
  /** `true` when a minus sign can stand before a space and before the word of a number (D291). */
  readonly signedWords: boolean;
  readonly quote: string | undefined;
  readonly doubled: boolean;
  readonly words: ReadonlyMap<string, unknown>;
  readonly envelopes: { readonly number?: EnvelopeKind; readonly text?: EnvelopeKind; readonly bool?: EnvelopeKind } | undefined;
  readonly bare: string;
  readonly roots: ReadonlySet<string>;
  readonly fields: boolean;
  readonly patterns: readonly Pattern[];
  readonly ops: true | ReadonlySet<string>;
  readonly forms: ReadonlyMap<string, Form>;
  readonly formsByKind: ReadonlyMap<string, readonly Form[]>;
  readonly separator: string;
  readonly bind: string | undefined;
  /** The type of the document of each construct that has a text form. */
  readonly constructs: { readonly [Name in keyof SyntaxConstructs]?: Json };
  /** The construct of each kind, by the path of the kind as a JSON text. */
  readonly constructKinds: ReadonlyMap<string, keyof SyntaxConstructs>;
  readonly reserved: ReadonlySet<string>;
  readonly opWords: ReadonlySet<string>;
  readonly maxDepth: number;
  /** `true` when a form has a field of data (D177). Such a field reads brackets and braces. */
  readonly brackets: boolean;
  readonly hex: boolean;
  /** `true` when lists and records of data are literals (D291). */
  readonly data: boolean;
  /** The kind of a number as its exact text (D292). */
  readonly decimal: EnvelopeKind | undefined;
  /** `true` when the name of a call is one name, plain or in backticks (D291). */
  readonly quoted: boolean;
  /** The pattern of a whole name of a reference, and its sticky form. */
  readonly name: RegExp;
  readonly nameAt: RegExp;
  /** The pattern of the whole name of a call, and the sticky form of a word operator. They have no `-`. */
  readonly callName: RegExp;
  readonly wordAt: RegExp;
  /** The pattern of the whole name of a key, a parameter or a header, and its sticky form. */
  readonly key: RegExp;
  readonly keyAt: RegExp;
  /** The pattern of a character that continues the text of a pattern of references. */
  readonly more: RegExp;
  /** `true` when a name that is not plain goes between brackets, not between backticks (D382). */
  readonly bracketed: boolean;
  /** `true` when a number can start with its point or with a zero (D382). */
  readonly loose: boolean;
  /** The words of the profile by their lower case, when the words have no case (D382). */
  readonly wordNames: ReadonlyMap<string, string> | undefined;
  /** The kind of an index step and of a filter step, with the path of the kind as a JSON text. */
  readonly index: { readonly type: Json; readonly key: string } | undefined;
  readonly filter: { readonly type: Json; readonly key: string } | undefined;
  /** The kind of a call step (D382). */
  readonly callStep: { readonly type: Json; readonly key: string } | undefined;
  /** The name of each form and operation by its lower case, when the calls have no case. */
  readonly callNames: ReadonlyMap<string, string> | undefined;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NAME_AT = /[A-Za-z_][A-Za-z0-9_]*/y;
const DASH_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const DASH_NAME_AT = /[A-Za-z_][A-Za-z0-9_-]*/y;
const DOLLAR_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const DOLLAR_NAME_AT = /[A-Za-z_$][A-Za-z0-9_$]*/y;
const DOLLAR_DASH_NAME = /^[A-Za-z_$][A-Za-z0-9_$-]*$/;
const DOLLAR_DASH_NAME_AT = /[A-Za-z_$][A-Za-z0-9_$-]*/y;
const UNICODE_NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const UNICODE_NAME_AT = /[\p{L}_][\p{L}\p{N}_]*/uy;
const MORE = /[A-Za-z0-9_$(]/;
const UNICODE_MORE = /[\p{L}\p{N}_$(]/u;
const HEX_AT = /0[xX][0-9a-fA-F]+/y;
const DIGITS_AT = /[0-9]+/y;
const NUMBER_AT = /(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const LOOSE_NUMBER_AT = /(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/y;
const LOOSE_DECIMAL = /^(-?)(?:(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|(0[xX][0-9a-fA-F]+))$/;
const DECIMAL = /^(-?)(?:(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|(0[xX][0-9a-fA-F]+))$/;
const SYMBOL = /^[^\sA-Za-z0-9_"'`()$.]+$/;
const DEFAULT_WORDS: Readonly<Record<string, unknown>> = { true: true, false: false, null: null };
const DEFAULT_ROOTS: readonly string[] = ["self", "world", "event", "caps"];
const FORM_ARGS: readonly SyntaxFormArgs[] = ["list", "fields", "named", "literal", "pairs"];
const CONSTRUCTS: readonly (keyof SyntaxConstructs)[] = ["record", "let", "fn", "call"];

const compiledProfiles = new WeakMap<SyntaxProfile, Compiled>();

function typeOfKind(kind: string): { readonly type: Json; readonly key: string } {
  const keys = kind.split(".");
  if (kind === "" || keys.some((key) => key === "")) throw new TypeError(`The kind "${kind}" of a syntax profile has an empty key.`);
  return { type: keys.length === 1 ? (keys[0] as string) : keys, key: JSON.stringify(keys) };
}

function addTo<V>(map: Map<string, V[]>, key: string, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

function compileOps(profile: SyntaxProfile, separator: string, plain: RegExp): Pick<Compiled, "prefix" | "binary" | "prefixSymbols" | "binarySymbols" | "byKind" | "opWords"> {
  const prefix = new Map<string, Op>();
  const binary = new Map<string, Op>();
  const byKind = new Map<string, Op[]>();
  const assocAt = new Map<number, SyntaxAssoc>();
  const opWords = new Set<string>();
  for (const given of profile.operators ?? []) {
    const word = plain.test(given.symbol);
    if (!word && (!SYMBOL.test(given.symbol) || given.symbol.includes(separator))) {
      throw new TypeError(`The operator "${given.symbol}" is not a plain name or a group of symbols.`);
    }
    if (!Number.isFinite(given.prec)) throw new TypeError(`The operator "${given.symbol}" has no finite precedence.`);
    const { type, key } = typeOfKind(given.kind);
    const op: Op = { symbol: given.symbol, fixity: given.fixity, prec: given.prec, assoc: given.assoc ?? "left", type, kindKey: key, word };
    const table = op.fixity === "prefix" ? prefix : binary;
    if (table.has(op.symbol)) throw new TypeError(`The operator "${op.symbol}" has two entries of the same place.`);
    table.set(op.symbol, op);
    if (op.fixity === "infix") {
      const assoc = assocAt.get(op.prec);
      if (assoc !== undefined && assoc !== op.assoc) throw new TypeError(`The infix operators of the precedence ${String(op.prec)} have different groupings.`);
      assocAt.set(op.prec, op.assoc);
    }
    if (word) opWords.add(op.symbol);
    addTo(byKind, key, op);
  }
  const longestFirst = (table: Map<string, Op>): string[] =>
    [...table.keys()].filter((symbol) => !plain.test(symbol)).sort((a, b) => b.length - a.length);
  return { prefix, binary, prefixSymbols: longestFirst(prefix), binarySymbols: longestFirst(binary), byKind, opWords };
}

/** This function examines the bind symbol of a header. A text with the symbol after a name was not valid before. */
function compileBind(bind: string | undefined, separator: string, binary: ReadonlyMap<string, Op>): string | undefined {
  if (bind === undefined) return undefined;
  if (!SYMBOL.test(bind) || bind.includes(separator)) throw new TypeError(`The bind symbol "${bind}" is not a group of symbols.`);
  for (const symbol of binary.keys()) {
    if (bind.startsWith(symbol)) throw new TypeError(`The bind symbol "${bind}" starts with the operator "${symbol}".`);
  }
  return bind;
}

/** This function gives the types of the construct forms (K145). An operator that reads the same text throws. */
function compileConstructs(given: SyntaxConstructs | undefined, ops: Pick<Compiled, "prefixSymbols" | "binarySymbols" | "opWords">): Pick<Compiled, "constructs" | "constructKinds"> {
  const constructs: { -readonly [Name in keyof SyntaxConstructs]?: Json } = {};
  const constructKinds = new Map<string, keyof SyntaxConstructs>();
  for (const name of CONSTRUCTS) {
    const kind = given?.[name];
    if (kind === undefined) continue;
    const { type, key } = typeOfKind(kind);
    constructs[name] = type;
    constructKinds.set(key, name);
  }
  const braces = constructs.record !== undefined || constructs.let !== undefined;
  for (const symbol of [...ops.prefixSymbols, ...ops.binarySymbols]) {
    if ((braces && /^[{}]/.test(symbol)) || (constructs.fn !== undefined && symbol.startsWith("=>"))) throw new TypeError(`The operator "${symbol}" reads the text of a construct form.`);
  }
  if (constructs.let !== undefined && ops.opWords.has("let")) throw new TypeError('The operator "let" reads the text of a construct form.');
  return { constructs, constructKinds };
}

/** This function examines the field `domain` of a call form (D141). A form `literal` of `ext.domain` needs a name, and each other form refuses it. */
function compileDomain(given: SyntaxForm, args: SyntaxFormArgs): string | undefined {
  const writes = args === "literal" && given.kind === "ext.domain";
  if (writes && (typeof given.domain !== "string" || given.domain === "")) throw new TypeError(`The call form "${given.name}" of ext.domain needs the name of its domain.`);
  if (!writes && given.domain !== undefined) throw new TypeError(`The call form "${given.name}" takes no domain: only a form literal of ext.domain has one.`);
  return given.domain;
}

/** This function examines the field `wrap` of a call form (K159). A name that is not a field of the form throws. */
function compileWrap(given: SyntaxForm, args: SyntaxFormArgs): boolean | ReadonlySet<string> {
  const wrap = given.wrap;
  if (wrap === undefined || wrap === false) return false;
  if (args === "literal") throw new TypeError(`The call form "${given.name}" with the arguments literal takes no wrap.`);
  if (wrap === true) return true;
  if (args === "list") throw new TypeError(`The call form "${given.name}" with the arguments list takes only the wrap true.`);
  for (const name of wrap) {
    if (given.fields !== undefined && !given.fields.includes(name)) throw new TypeError(`The call form "${given.name}" has no field ${name} for its wrap.`);
  }
  return new Set(wrap);
}

/** This function gives the types of the data envelopes of a profile (K159), or `undefined` without them. */
/** This function examines the field `data` of a call form (D177). Each name is a field of the form, and no name is in `wrap`. */
function compileData(given: SyntaxForm, wrap: boolean | ReadonlySet<string>): ReadonlySet<string> {
  const data = given.data ?? [];
  if (data.length > 0 && given.args === "pairs") throw new TypeError(`The call form "${given.name}" with the arguments pairs takes no data.`);
  if (data.length > 0 && given.fields === undefined) throw new TypeError(`The call form "${given.name}" takes data only with fields.`);
  for (const name of data) {
    if (given.fields?.includes(name) !== true) throw new TypeError(`The call form "${given.name}" has no field ${name} for its data.`);
    if (wrap === true || (wrap !== false && wrap.has(name))) throw new TypeError(`The call form "${given.name}" has the field ${name} in wrap and in data.`);
  }
  return new Set(data);
}

/** This function examines the field `decimal` of the literals (D292). A second rule for a number, or another use of the kind, throws. */
function compileDecimal(literals: SyntaxLiterals, used: ReadonlySet<string>): EnvelopeKind | undefined {
  if (literals.decimal === undefined) return undefined;
  if (literals.numbers === false) throw new TypeError("The kind of a decimal needs the numbers.");
  if (literals.data === true || literals.envelopes?.number !== undefined) throw new TypeError("The kind of a decimal takes no literals of data and no data envelope of a number.");
  const kind = typeOfKind(literals.decimal);
  if (used.has(kind.key)) throw new TypeError(`The kind "${literals.decimal}" of a decimal has an operator, a form, a construct or a step too.`);
  return kind;
}

function compileEnvelopes(given: SyntaxEnvelopes | undefined): Compiled["envelopes"] {
  if (given === undefined) return undefined;
  const out: { number?: EnvelopeKind; text?: EnvelopeKind; bool?: EnvelopeKind } = {};
  for (const key of ["number", "text", "bool"] as const) {
    const kind = given[key];
    if (kind !== undefined) out[key] = typeOfKind(kind);
  }
  return out;
}

/** This function gives the patterns of the names of a profile: a name of a reference, a name of a call, and a key. */
function compileNames(refs: SyntaxRefs): Pick<Compiled, "name" | "nameAt" | "callName" | "wordAt" | "key" | "keyAt" | "more"> {
  const { dash = false, dollar = false, unicode = false } = refs;
  if (unicode) {
    const name = (more: string): RegExp => new RegExp(`^[\\p{L}_${dollar ? "$" : ""}][\\p{L}\\p{N}_${more}]*$`, "u");
    const at = (more: string): RegExp => new RegExp(`[\\p{L}_${dollar ? "$" : ""}][\\p{L}\\p{N}_${more}]*`, "uy");
    const sign = dollar ? "$" : "";
    const word = sign === "" ? { callName: UNICODE_NAME, wordAt: UNICODE_NAME_AT } : { callName: name(sign), wordAt: at(sign) };
    const full = dash ? { name: name(`${sign}\\-`), nameAt: at(`${sign}\\-`) } : { name: word.callName, nameAt: word.wordAt };
    return { ...full, ...word, key: UNICODE_NAME, keyAt: UNICODE_NAME_AT, more: UNICODE_MORE };
  }
  const [name, nameAt] = dollar ? (dash ? [DOLLAR_DASH_NAME, DOLLAR_DASH_NAME_AT] : [DOLLAR_NAME, DOLLAR_NAME_AT]) : dash ? [DASH_NAME, DASH_NAME_AT] : [NAME, NAME_AT];
  return { name, nameAt, callName: dollar ? DOLLAR_NAME : NAME, wordAt: dollar ? DOLLAR_NAME_AT : NAME_AT, key: NAME, keyAt: NAME_AT, more: MORE };
}

/**
 * This function gives each word of a profile by its lower case, for a profile with words without case (D382). Two words
 * that differ only in case throw.
 */
function compileWordNames(caseless: boolean | undefined, words: Iterable<string>): ReadonlyMap<string, string> | undefined {
  if (caseless !== true) return undefined;
  const names = new Map<string, string>();
  for (const word of words) {
    const other = names.get(word.toLowerCase());
    if (other !== undefined && other !== word) throw new TypeError(`The words "${other}" and "${word}" differ only in case.`);
    names.set(word.toLowerCase(), word);
  }
  return names;
}

/** This function gives the word of the profile for a word of the text (D382). Another name stays the same. */
function wordOf(syn: Compiled, name: string): string {
  return syn.wordNames?.get(name.toLowerCase()) ?? name;
}

/** This function compiles the index steps, the filter steps and the call steps of a profile. */
function compileSteps(
  refs: SyntaxRefs,
  ops: ReturnType<typeof compileOps>,
  formsByKind: ReadonlyMap<string, readonly Form[]>,
  constructs: SyntaxConstructs | undefined,
): Pick<Compiled, "index" | "filter" | "callStep"> {
  if (refs.dash === true && ops.binary.get("-")?.fixity === "infix") throw new TypeError('A name with "-" takes the text of the operator "-".');
  if (refs.filter !== undefined && refs.index === undefined) throw new TypeError("A filter step needs an index step.");
  if (refs.call !== undefined && refs.index === undefined) throw new TypeError("A call step needs an index step.");
  if (refs.call !== undefined && refs.fields === false) throw new TypeError("A call step needs the field steps.");
  const used = new Set([...ops.byKind.keys(), ...formsByKind.keys(), ...Object.values(constructs ?? {}).flatMap((kind) => (kind === undefined ? [] : [typeOfKind(kind).key]))]);
  const stepKind = (kind: string | undefined, what: string): { readonly type: Json; readonly key: string } | undefined => {
    if (kind === undefined) return undefined;
    const compiled = typeOfKind(kind);
    if (used.has(compiled.key)) throw new TypeError(`The kind "${kind}" of the ${what} step has an operator, a form or a construct too.`);
    used.add(compiled.key);
    return compiled;
  };
  const index = stepKind(refs.index, "index");
  const filter = stepKind(refs.filter, "filter");
  const callStep = stepKind(refs.call, "call");
  for (const symbol of index === undefined && refs.quotes !== "brackets" ? [] : [...ops.prefixSymbols, ...ops.binarySymbols]) {
    if (/^[[\]]/.test(symbol)) throw new TypeError(`The operator "${symbol}" takes the text of ${refs.quotes === "brackets" ? "a name between brackets" : "an index step"}.`);
  }
  return { index, filter, callStep };
}

/** This function gives the name of each form and operation by its lower case, for a profile with calls without case. */
function compileCallNames(calls: SyntaxCalls, forms: ReadonlyMap<string, Form>): ReadonlyMap<string, string> | undefined {
  if (calls.caseless !== true) return undefined;
  if (!Array.isArray(calls.ops)) throw new TypeError("Calls without case need a list of the operations in ops.");
  const names = new Map<string, string>();
  for (const name of [...forms.keys(), ...(calls.ops as readonly string[])]) {
    const other = names.get(name.toLowerCase());
    if (other !== undefined && other !== name) throw new TypeError(`The call names "${other}" and "${name}" differ only in case.`);
    names.set(name.toLowerCase(), name);
  }
  return names;
}

function compileProfile(profile: SyntaxProfile): Compiled {
  const cached = compiledProfiles.get(profile);
  if (cached !== undefined) return cached;
  const calls = profile.calls ?? {};
  const separator = calls.separator ?? ",";
  const refs = profile.refs ?? {};
  const names = compileNames(refs);
  const ops = compileOps(profile, separator, names.key);
  const literals = profile.literals ?? {};
  const strings = literals.strings === false ? undefined : (literals.strings ?? {});
  const words = new Map(Object.entries(literals.words ?? DEFAULT_WORDS));
  const roots = new Set(refs.roots ?? DEFAULT_ROOTS);
  const forms = new Map<string, Form>();
  const formsByKind = new Map<string, Form[]>();
  for (const given of calls.forms ?? []) {
    const keys = given.name.split(".");
    if (!keys.every((key) => names.key.test(key))) throw new TypeError(`The call form "${given.name}" is not a plain name or a path of plain names.`);
    if (keys.length > 1 && calls.quoted === true) throw new TypeError(`The call form "${given.name}" has dots, but the name of a call is one name in this syntax.`);
    if (keys.length > 1 && refs.call !== undefined) throw new TypeError(`The call form "${given.name}" has dots, but a name before a call is a call step in this syntax.`);
    if (keys.length > 1 && refs.fields === false) throw new TypeError(`The call form "${given.name}" has dots, but the syntax has no field steps.`);
    if (keys.length > 1 && ops.opWords.has(keys[0] as string)) throw new TypeError(`The call form "${given.name}" starts with the word operator "${keys[0] as string}".`);
    const { type, key } = typeOfKind(given.kind);
    const args = given.args ?? (given.fields === undefined ? "list" : "fields");
    if (!FORM_ARGS.includes(args)) throw new TypeError(`The call form "${given.name}" has the unknown arguments ${String(args)}.`);
    if ((args === "fields") !== (given.fields !== undefined) && args !== "named" && args !== "pairs") throw new TypeError(`The call form "${given.name}" with the arguments ${args} ${args === "fields" ? "needs" : "takes no"} fields.`);
    if (given.min !== undefined && (args === "named" || args === "literal" || args === "pairs")) throw new TypeError(`The call form "${given.name}" with the arguments ${args} takes no min.`);
    const wrap = compileWrap(given, args);
    const form: Form = { name: given.name, type, args, fields: given.fields, min: given.min ?? given.fields?.length ?? 0, wrap, domain: compileDomain(given, args), data: compileData(given, wrap) };
    forms.set(form.name, form);
    addTo(formsByKind, key, form);
  }
  // A field of data and a literal of data read brackets and braces, thus no operator starts with one of them (D177).
  const data = literals.data ?? false;
  if (data && strings === undefined) throw new TypeError("The literals of data need the texts, because each key of a record is a text.");
  if (data && profile.constructs?.record !== undefined) throw new TypeError("The literals of data take the text of the construct form record.");
  const brackets = data || [...forms.values()].some((form) => form.data.size > 0);
  for (const symbol of brackets ? [...ops.prefixSymbols, ...ops.binarySymbols] : []) {
    if (/^[[\]{}]/.test(symbol)) throw new TypeError(`The operator "${symbol}" reads the text of a field of data.`);
  }
  if (literals.signed === "words" && ops.prefix.has("-")) throw new TypeError('The prefix operator "-" takes the text of the minus sign of a number.');
  if (refs.quotes === "brackets" && brackets) throw new TypeError("The names between brackets take the text of a list of data.");
  const steps = compileSteps(refs, ops, formsByKind, profile.constructs);
  const callNames = compileCallNames(calls, forms);
  const constructs = compileConstructs(profile.constructs, ops);
  const stepKeys = [steps.index, steps.filter, steps.callStep].flatMap((step) => (step === undefined ? [] : [step.key]));
  const decimal = compileDecimal(literals, new Set([...ops.byKind.keys(), ...formsByKind.keys(), ...constructs.constructKinds.keys(), ...stepKeys]));
  const compiled: Compiled = {
    ...ops,
    ...names,
    ...steps,
    callNames,
    bracketed: refs.quotes === "brackets",
    loose: literals.numbers === "loose",
    wordNames: compileWordNames(profile.caseless, [...ops.opWords, ...words.keys(), ...roots]),
    hex: literals.hex ?? false,
    data,
    decimal,
    quoted: calls.quoted ?? false,
    numbers: literals.numbers !== false,
    signed: (literals.signed ?? true) !== false,
    signedWords: literals.signed === "words",
    quote: strings === undefined ? undefined : (strings.quote ?? '"'),
    doubled: strings !== undefined && strings.escape === "double",
    words,
    envelopes: compileEnvelopes(literals.envelopes),
    bare: refs.bare ?? "names",
    roots,
    fields: refs.fields ?? true,
    patterns: (refs.patterns ?? []).map((p) => {
      const flags = p.pattern.flags.replace(/[gy]/g, "");
      return { sticky: new RegExp(p.pattern.source, `${flags}y`), whole: new RegExp(`^(?:${p.pattern.source})$`, flags), read: p.read, write: p.write };
    }),
    ops: calls.ops === undefined || calls.ops === true ? true : new Set(calls.ops === false ? [] : calls.ops),
    forms,
    formsByKind,
    separator,
    bind: compileBind(profile.header?.bind, separator, ops.binary),
    ...constructs,
    reserved: new Set([...words.keys(), ...ops.opWords, ...roots]),
    maxDepth: profile.maxDepth ?? 256,
    brackets,
  };
  compiledProfiles.set(profile, compiled);
  return compiled;
}

// === Parse ===

/** The stop of a parse. The parser throws it, and `parse` gives its issue. */
class Stop {
  readonly issue: SyntaxIssue;

  constructor(issue: SyntaxIssue) {
    this.issue = issue;
  }
}

function literalDoc(value: unknown): Json {
  return encodeValue({}, value);
}

/** This function gives one text for each reference to the same type: the JSON of the path. */
function typeKey(type: TypeRef): string | undefined {
  return JSON.stringify(typePath(type));
}

/** The keys of the types that the syntax kit reads itself: a literal, the two extensions of a literal and a reference. */
const LIT_KEY = '["lit"]';
const UNDEFINED_KEY = '["ext","undefined"]';
const NUMBER_KEY = '["ext","number"]';
const REF_KEY = '["ref"]';

/** This function gives the number that JSON does not write, from the value of its document `ext.number` (D40). */
function specialNumber(value: unknown): number | undefined {
  return value === "NaN" || value === "Infinity" || value === "-Infinity" || value === "-0" ? Number(value) : undefined;
}

/** This function tells if a value is a list, a record or an envelope. Such a value of `lit` has no text. */
function isContainer(value: unknown): boolean {
  return Array.isArray(value) || isRecord(value);
}

/** This function tells if a text can hold a value as a literal: a scalar of JSON, each other number, or `undefined`. */
function isLiteral(value: unknown): value is string | number | boolean | null | undefined {
  return value === undefined || typeof value === "number" || isScalar(value);
}

/** This function gives the literal that a document `lit`, `ext.number` or `ext.undefined` holds. It does not read the header. */
function literalOf(doc: Envelope): { readonly value: unknown } | undefined {
  const key = typeKey(doc.type);
  if (key === UNDEFINED_KEY) return { value: undefined };
  if (key === NUMBER_KEY) {
    const special = specialNumber(doc.value);
    return special === undefined ? undefined : { value: special };
  }
  return key === LIT_KEY && isLiteral(doc.value) ? { value: doc.value } : undefined;
}

/** This function gives a literal as `parse` gives it (SYNTAX.NORMAL-FORM). Each other document stays the same value. */
function plainLiteral(doc: unknown): unknown {
  if (!isEnvelope(doc)) return isLiteral(doc) && !isScalar(doc) ? literalDoc(doc) : doc;
  if (doc.name !== undefined || doc.own !== undefined) return doc;
  const literal = literalOf(doc);
  return literal === undefined ? doc : literalDoc(literal.value);
}

function opDoc(op: Op | Form, value: Json): Json {
  return { type: op.type, value };
}

/** This function gives the kind of the data envelope of a literal (K159), or `undefined` when the literal has none. */
function envelopeOf(syn: Compiled, value: unknown): EnvelopeKind | undefined {
  const kinds = syn.envelopes;
  if (kinds === undefined || !isScalar(value)) return undefined;
  return typeof value === "string" ? kinds.text : typeof value === "number" ? kinds.number : typeof value === "boolean" ? kinds.bool : undefined;
}

/** This function gives a literal in a place that takes a document its data envelope (K159). Each other document stays. */
function envelop(syn: Compiled, doc: Json): Json {
  const kind = isEnvelope(doc) ? undefined : envelopeOf(syn, doc);
  return kind === undefined ? doc : { type: kind.type, value: doc };
}

/** This function tells if an argument of a form takes a document (K159). */
function wraps(form: Form, key: Key): boolean {
  return form.wrap === true || (form.wrap !== false && form.wrap.has(String(key)));
}

/** This function tells if a value is a literal that JSON writes exactly: a text, a finite number, a truth value or `null`. */
function isScalar(value: unknown): value is string | number | boolean | null {
  return value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0));
}

function setOwn(target: Record<string, Json>, key: string, value: Json): void {
  if (key === "__proto__") Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
  else target[key] = value;
}

const ESCAPES: Readonly<Record<string, string>> = { '"': '"', "'": "'", "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

class Parser {
  protected readonly syn: Compiled;
  protected readonly text: string;
  protected pos = 0;
  /** The level of the expression that the parser reads. */
  protected depth = 0;
  /** The deepest level of the expression so far. An operator after a term moves the term down one level. */
  protected reach = 0;

  constructor(syn: Compiled, text: string) {
    this.syn = syn;
    this.text = text;
  }

  parse(): Json {
    this.skip();
    if (this.pos >= this.text.length) this.stop("The text is empty.", 0, 0);
    const doc = this.bound();
    this.skip();
    if (this.pos < this.text.length) this.stop("The text continues after the expression.", this.pos);
    // The whole text is a document, thus a literal gets its data envelope (K159).
    return envelop(this.syn, doc);
  }

  position(): number {
    return this.pos;
  }

  /**
   * This method stops at a span. Without a length, the span is the token at its offset. The span stays inside the
   * text, thus a host can mark it (SYNTAX.SPAN).
   */
  protected stop(message: string, offset: number, length: number = this.tokenLength(offset)): never {
    throw new Stop({ offset, length: Math.min(length, this.text.length - offset), message });
  }

  /** This method counts one more level around the term before the position. `at` and `length` are the span of the step. */
  private nest(at: number, length: number): void {
    this.reach += 1;
    if (this.reach > this.syn.maxDepth) this.tooDeep(at, length);
  }

  private tooDeep(at: number, length: number): never {
    return this.stop(`The text is deeper than ${String(this.syn.maxDepth)} levels.`, at, length);
  }

  /**
   * This method tells the place of one part: the text from `from` to `to` is the item `key` of `container`. The class
   * `Located` keeps it (D382), and a read without places does nothing.
   */
  protected spot(_container: object, _key: Key, _from: number, _to: number = this.pos): void {}

  /** This method tells that the items of `from` are the items of `to`, with a new first index or with the keys of a form. */
  protected respot(_from: object, _to: object, _keys: number | readonly string[]): void {}

  /** This method reads one more term of an operator into `terms`. */
  private operandOf(terms: Json[], min: number): void {
    const at = this.pos;
    terms.push(this.expr(min));
    this.spot(terms, terms.length - 1, at);
  }

  protected skip(): void {
    while (this.pos < this.text.length && /\s/.test(this.text[this.pos] as string)) this.pos += 1;
  }

  private at(pattern: RegExp, pos: number = this.pos): string | undefined {
    pattern.lastIndex = pos;
    return pattern.exec(this.text)?.[0];
  }

  /** This method gives the character at an offset, with both halves of a surrogate pair. The end of the text gives "". */
  private charAt(pos: number): string {
    const code = this.text.codePointAt(pos);
    return code === undefined ? "" : String.fromCodePoint(code);
  }

  private tokenLength(pos: number): number {
    return (this.at(this.syn.wordAt, pos) ?? this.at(DIGITS_AT, pos) ?? this.charAt(pos)).length;
  }

  /**
   * This method reads an expression that can have a header name: `name = expr` (D62). The bind symbol of the profile
   * follows the name. A longer operator that starts with the symbol wins, for example `==` over `=`.
   */
  protected bound(): Json {
    const name = this.bindingName();
    if (name === undefined) return this.expr(0);
    this.skip();
    const start = this.pos;
    const doc = this.expr(0);
    if (isEnvelope(doc)) {
      if (doc.name !== undefined) this.stop(`The document already has the name ${doc.name}.`, start, this.pos - start);
      return { ...doc, name };
    }
    const kind = envelopeOf(this.syn, doc);
    return kind === undefined ? { type: "lit", value: doc, name } : { type: kind.type, value: doc, name };
  }

  /** This method reads a name and the bind symbol after it. Without them, it gives `undefined` and keeps the position. */
  private bindingName(): string | undefined {
    const bind = this.syn.bind;
    if (bind === undefined) return undefined;
    this.skip();
    const back = this.pos;
    let name: string | undefined;
    if (this.quoteAt()) {
      try {
        name = this.quoted();
      } catch (error) {
        if (!(error instanceof Stop)) throw error;
      }
    } else {
      name = this.at(this.syn.keyAt);
      if (name !== undefined) this.pos += name.length;
    }
    if (name !== undefined) {
      this.skip();
      const longer = this.syn.binarySymbols.some((symbol) => symbol.length > bind.length && symbol.startsWith(bind) && this.text.startsWith(symbol, this.pos));
      if (this.text.startsWith(bind, this.pos) && !longer) {
        this.pos += bind.length;
        return name;
      }
    }
    this.pos = back;
    return undefined;
  }

  /** This method reads an expression by precedence climbing. It stops at an operator below `min`. */
  private expr(min: number): Json {
    const outer = this.reach;
    this.depth += 1;
    this.reach = this.depth;
    if (this.depth > this.syn.maxDepth) this.tooDeep(this.pos, 0);
    const from = this.pos;
    let left = this.operand();
    for (;;) {
      const end = this.pos;
      this.skip();
      const found = this.operatorAt();
      if (found === undefined || found.op.prec < min) break;
      const op = found.op;
      this.nest(this.pos, found.length);
      this.pos += found.length;
      const terms = [left];
      this.spot(terms, 0, from, end);
      left = opDoc(op, terms);
      if (op.fixity === "postfix") continue;
      if (op.assoc === "flat") {
        this.operandOf(terms, op.prec + 1);
        for (;;) {
          this.skip();
          const next = this.operatorAt();
          if (next === undefined || next.op.fixity !== "infix" || next.op.kindKey !== op.kindKey || next.op.prec !== op.prec) break;
          this.pos += next.length;
          this.operandOf(terms, op.prec + 1);
        }
        continue;
      }
      this.operandOf(terms, op.assoc === "right" ? op.prec : op.prec + 1);
      if (op.assoc === "none") {
        this.skip();
        const next = this.operatorAt();
        if (next !== undefined && next.op.fixity === "infix" && next.op.prec === op.prec) {
          this.stop(`The operator ${next.op.symbol} does not chain after ${op.symbol}. Add parentheses.`, this.pos, next.length);
        }
      }
    }
    this.depth -= 1;
    this.reach = Math.max(outer, this.reach);
    return left;
  }

  /** This method finds an infix or a postfix operator at the position. */
  private operatorAt(): { readonly op: Op; readonly length: number } | undefined {
    const name = this.at(this.syn.wordAt);
    if (name !== undefined) {
      const op = this.syn.binary.get(wordOf(this.syn, name));
      return op !== undefined && op.word ? { op, length: name.length } : undefined;
    }
    for (const symbol of this.syn.binarySymbols) {
      if (this.text.startsWith(symbol, this.pos)) return { op: this.syn.binary.get(symbol) as Op, length: symbol.length };
    }
    return undefined;
  }

  /** This method reads a term and its index and filter steps. */
  private operand(): Json {
    const from = this.pos;
    const doc = this.term();
    return this.syn.index === undefined ? doc : this.steps(doc, from);
  }

  /**
   * This method reads the index steps `[key]`, the filter steps `.*` and the later name steps after a term. A literal
   * key of a reference extends its path. A name step after a filter step adds the name to the filter. `from` is the
   * offset of the term.
   */
  private steps(start: Json, from: number): Json {
    const index = this.syn.index as { readonly type: Json };
    let doc = start;
    let filter: Json[] | undefined;
    const around = (type: Json, key: Json, at: number, keyFrom: number, keyTo: number): void => {
      this.nest(at, this.pos - at);
      const value = [doc, key];
      this.spot(value, 0, from, at);
      this.spot(value, 1, keyFrom, keyTo);
      doc = { type, value };
    };
    const step = (key: string | number, at: number, keyFrom: number, keyTo: number): void => {
      if (filter !== undefined) {
        filter.push(key);
        this.spot(filter, filter.length - 1, keyFrom, keyTo);
      } else if (isEnvelope(doc) && doc.type === "ref" && Array.isArray(doc.value)) {
        const path = [...(doc.value as Json[]), key];
        this.respot(doc.value, path, 0);
        this.spot(path, path.length - 1, keyFrom, keyTo);
        doc = { type: "ref", value: path };
      } else around(index.type, key, at, keyFrom, keyTo);
    };
    for (;;) {
      const back = this.pos;
      this.skip();
      const c = this.text[this.pos];
      if (c === "[" && !this.syn.bracketed) {
        const open = this.pos;
        this.pos += 1;
        this.skip();
        const keyFrom = this.pos;
        if (this.text[this.pos] === "]") this.stop("A key is missing between the brackets.", this.pos, 1);
        // The key is next to the term, thus its levels do not move down with the term.
        const reach = this.reach;
        this.reach = 0;
        const key = this.expr(0);
        const inKey = this.reach;
        this.reach = reach;
        this.skip();
        if (this.text[this.pos] !== "]") {
          if (this.pos >= this.text.length) this.stop("A closing bracket is missing.", open, 1);
          this.noEnd("]", false);
        }
        const keyTo = this.pos;
        this.pos += 1;
        filter = undefined;
        if (typeof key === "string" || typeof key === "number") step(key, open, keyFrom, keyTo);
        else around(index.type, key, open, keyFrom, keyTo);
        this.reach = Math.max(this.reach, inKey);
        continue;
      }
      if (c === "." && this.syn.fields) {
        const dot = this.pos;
        this.pos += 1;
        this.skip();
        if (this.syn.filter !== undefined && this.text[this.pos] === "*") {
          this.pos += 1;
          this.nest(dot, this.pos - dot);
          filter = [doc];
          this.spot(filter, 0, from, dot);
          doc = { type: this.syn.filter.type, value: filter };
          continue;
        }
        const start = this.pos;
        if (this.syn.bracketed && this.quoteAt()) {
          step(this.quoted(), dot, start, this.pos);
          continue;
        }
        const name = this.at(this.syn.nameAt) ?? this.stop(this.syn.filter === undefined ? "A name is missing after the dot." : "A name or * is missing after the dot.", this.pos, 0);
        this.pos += name.length;
        if (this.syn.callStep !== undefined && this.callFollows(this.pos)) {
          this.skip();
          // The arguments are next to the term, thus their levels do not move down with the term.
          const reach = this.reach;
          this.reach = 0;
          const call = this.call(name, start, name.length);
          const inCall = this.reach;
          this.reach = reach;
          filter = undefined;
          around(this.syn.callStep.type, call, dot, start, this.pos);
          this.reach = Math.max(this.reach, inCall);
          continue;
        }
        step(name, dot, start, this.pos);
        continue;
      }
      this.pos = back;
      return doc;
    }
  }

  private term(): Json {
    this.skip();
    const start = this.pos;
    const c = this.text[start];
    if (c === undefined) return this.stop("A term is missing at the end of the text.", start, 0);
    for (const pattern of this.syn.patterns) {
      const match = this.at(pattern.sticky);
      if (match !== undefined && match !== "" && !this.syn.more.test(this.charAt(start + match.length))) {
        this.pos += match.length;
        return { type: "ref", value: pattern.read(match) as Json };
      }
    }
    if (this.digitAt(start)) return this.number(false);
    if (c === "-" && this.syn.signed && this.digitAt(start + 1)) return this.number(true);
    if (c === "-" && this.syn.signedWords) return this.negative();
    if (c === this.syn.quote) return this.string();
    if (c === "(") return this.parenthesized();
    if (c === "{" && this.syn.constructs.record !== undefined) return { type: this.syn.constructs.record, value: this.entries(undefined) };
    if (this.syn.data && (c === "[" || c === "{")) return this.dataLiteral();
    if (this.quoteAt() || this.at(this.syn.nameAt) !== undefined) return this.named();
    for (const symbol of this.syn.prefixSymbols) {
      if (this.text.startsWith(symbol, start)) {
        this.pos += symbol.length;
        return this.prefixed(this.syn.prefix.get(symbol) as Op);
      }
    }
    if (c === ")" || this.text.startsWith(this.syn.separator, start)) return this.stop("A term is missing.", start, 0);
    const char = this.charAt(start);
    return this.stop(`The text "${char}" cannot start a term.`, start, char.length);
  }

  /** This method reads the term of a prefix operator. */
  private prefixed(op: Op): Json {
    const terms: Json[] = [];
    this.operandOf(terms, op.prec + 1);
    return opDoc(op, terms);
  }

  /** This method tells if a number starts at an offset. In a loose syntax, a point and a digit start a number too (D382). */
  private digitAt(pos: number): boolean {
    const c = this.text[pos] ?? "";
    return /[0-9]/.test(c) || (this.syn.loose && c === "." && /[0-9]/.test(this.text[pos + 1] ?? ""));
  }

  private number(negative: boolean): Json {
    const start = this.pos;
    if (negative) this.pos += 1;
    const digits = (this.syn.hex ? this.at(HEX_AT) : undefined) ?? (this.at(this.syn.loose ? LOOSE_NUMBER_AT : NUMBER_AT) as string);
    this.pos += digits.length;
    if (!this.syn.numbers) this.stop("This syntax has no numbers.", start, this.pos - start);
    if (this.syn.decimal !== undefined) return { type: this.syn.decimal.type, value: negative ? `-${digits}` : digits };
    const value = Number(digits);
    return literalDoc(negative ? -value : value);
  }

  /** This method reads a minus sign before a space or the word of a number, when the profile permits it (D291). */
  private negative(): Json {
    const start = this.pos;
    this.pos += 1;
    this.skip();
    if (this.digitAt(this.pos)) {
      const digits = this.number(false);
      if (isEnvelope(digits) && this.syn.decimal !== undefined) return { ...digits, value: `-${digits.value as string}` };
      return literalDoc(typeof digits === "number" ? -digits : Number.NEGATIVE_INFINITY);
    }
    const word = this.at(this.syn.nameAt);
    const value = word === undefined ? undefined : this.syn.words.get(wordOf(this.syn, word));
    if (word === undefined || typeof value !== "number") {
      const other = this.syn.binary.get("-")?.fixity === "infix" ? " For another value, write 0 - x." : "";
      return this.stop(`A minus sign is valid only before a number.${other}`, start, 1);
    }
    this.pos += word.length;
    return literalDoc(-value);
  }

  /**
   * This method reads a list or a record of data (D291). A record with the shape of a document gets the
   * envelope `lit`. The kernel reads such a bare record as a document.
   */
  private dataLiteral(): Json {
    const value = this.dataItem();
    return isEnvelope(value) ? { type: "lit", value } : value;
  }

  private dataItem(): Json {
    this.skip();
    const start = this.pos;
    const c = this.text[start];
    if (c === "[" || c === "{") {
      this.depth += 1;
      this.reach = Math.max(this.reach, this.depth);
      if (this.depth > this.syn.maxDepth) this.tooDeep(start, 0);
      const value = c === "[" ? this.argumentsOf(() => this.dataItem(), "]") : this.dataRecord();
      this.depth -= 1;
      return value;
    }
    const value = this.term();
    if (!isScalar(value)) this.stop("Each item of a literal of data is a literal that JSON writes, not a document.", start, this.pos - start);
    return value;
  }

  private dataRecord(): Json {
    const value: Record<string, Json> = {};
    this.argumentsOf(() => {
      this.skip();
      const at = this.pos;
      const key = this.text[at] === this.syn.quote ? this.string() : undefined;
      const end = this.pos;
      this.skip();
      if (typeof key !== "string" || this.text[this.pos] !== ":") this.stop('Each entry of a record of data is a text, a ":" and a literal.', at, key === undefined ? undefined : end - at);
      if (Object.hasOwn(value, key)) this.stop(`The record of data has the key ${key} two times.`, at, end - at);
      this.pos += 1;
      const from = this.pos;
      setOwn(value, key, this.dataItem());
      this.spot(value, key, from);
    }, "}");
    return value;
  }

  private string(): Json {
    const start = this.pos;
    const quote = this.syn.quote as string;
    let out = "";
    this.pos += 1;
    for (;;) {
      const c = this.text[this.pos];
      if (c === undefined) return this.stop("A closing quote is missing.", start, this.text.length - start);
      if (c === quote) {
        if (this.syn.doubled && this.text[this.pos + 1] === quote) {
          out += quote;
          this.pos += 2;
          continue;
        }
        this.pos += 1;
        return literalDoc(out);
      }
      if (c === "\\" && !this.syn.doubled) {
        out += this.escape();
        continue;
      }
      out += c;
      this.pos += 1;
    }
  }

  protected escape(): string {
    const start = this.pos;
    const c = this.charAt(start + 1);
    if (c === "u") {
      const hex = this.text.slice(start + 2, start + 6);
      if (!/^[0-9A-Fa-f]{4}$/.test(hex)) return this.stop("The escape \\u needs four hex digits.", start, 2);
      this.pos += 6;
      return String.fromCharCode(Number.parseInt(hex, 16));
    }
    const out = Object.hasOwn(ESCAPES, c) ? ESCAPES[c] : undefined;
    if (out === undefined) return this.stop(`The escape \\${c} is not valid.`, start, 1 + c.length);
    this.pos += 2;
    return out;
  }

  /** This method reads a function `(x) => x`, or a group with the calls of a value after it (K145). */
  private parenthesized(): Json {
    const from = this.pos;
    const { fn, call } = this.syn.constructs;
    const params = fn === undefined ? undefined : this.arrowParams();
    if (fn !== undefined && params !== undefined) {
      this.skip();
      const at = this.pos;
      const value = { params, body: this.bound() };
      this.spot(value, "body", at);
      return { type: fn, value };
    }
    let out = this.group();
    if (call === undefined) return out;
    for (;;) {
      const back = this.pos;
      this.skip();
      if (this.text[this.pos] !== "(") {
        this.pos = back;
        return out;
      }
      this.nest(this.pos, 1);
      const value = { fn: out, args: this.argumentsOf(() => this.bound()) };
      this.spot(value, "fn", from, back);
      out = { type: call, value };
    }
  }

  /** This method reads `(a, b) =>` and gives the names. Without that text, it gives `undefined` and keeps the position. */
  private arrowParams(): string[] | undefined {
    const back = this.pos;
    const params: string[] = [];
    this.pos += 1;
    for (let first = true; ; first = false) {
      this.skip();
      if (first && this.text[this.pos] === ")") break;
      const at = this.pos;
      const name = this.key();
      if (name !== undefined) {
        params.push(name);
        this.spot(params, params.length - 1, at);
      }
      this.skip();
      if (name !== undefined && this.text[this.pos] === ")") break;
      if (name === undefined || !this.text.startsWith(this.syn.separator, this.pos)) {
        this.pos = back;
        return undefined;
      }
      this.pos += this.syn.separator.length;
    }
    this.pos += 1;
    this.skip();
    if (!this.text.startsWith("=>", this.pos)) {
      this.pos = back;
      return undefined;
    }
    this.pos += 2;
    return params;
  }

  /** This method reads the bindings between braces, the word `in` and the body of a `let` (K145). */
  private letTerm(type: Json): Json {
    const bind = this.entries(undefined);
    this.skip();
    if (this.at(NAME_AT) !== "in") this.stop('The word "in" is missing after the bindings of let.', this.pos);
    this.pos += 2;
    const at = this.pos;
    const value = { bind, body: this.bound() };
    this.spot(value, "body", at);
    return { type, value };
  }

  protected group(): Json {
    const open = this.pos;
    this.pos += 1;
    const inner = this.bound();
    this.skip();
    if (this.text[this.pos] !== ")") {
      if (this.pos >= this.text.length) this.stop("A closing parenthesis is missing.", open, 1);
      this.noEnd(")", false);
    }
    this.pos += 1;
    return inner;
  }

  /** This method tells if a quoted name starts at the position: a backtick, or a bracket in a syntax with such names. */
  private quoteAt(): boolean {
    return this.text[this.pos] === (this.syn.bracketed ? "[" : "`");
  }

  /** This method tells if arguments in parentheses follow the offset. */
  private callFollows(pos: number): boolean {
    let at = pos;
    while (/\s/.test(this.text[at] ?? "")) at += 1;
    return this.text[at] === "(";
  }

  /** This method reads a name between brackets, without the white space at its two ends (D382). */
  private bracketed(): string {
    const start = this.pos;
    const end = this.text.indexOf("]", start);
    if (end < 0) return this.stop("A closing bracket is missing.", start, this.text.length - start);
    const name = this.text.slice(start + 1, end).trim();
    if (name === "") return this.stop("A name is missing between the brackets.", start, end + 1 - start);
    this.pos = end + 1;
    return name;
  }

  /** This method reads a name in backticks or between brackets. Two backticks in the name are one backtick. */
  private quoted(): string {
    if (this.syn.bracketed) return this.bracketed();
    const start = this.pos;
    let out = "";
    this.pos += 1;
    for (;;) {
      const c = this.text[this.pos];
      if (c === undefined) return this.stop("A closing backtick is missing.", start, this.text.length - start);
      if (c === "`") {
        if (this.text[this.pos + 1] !== "`") {
          this.pos += 1;
          return out;
        }
        this.pos += 1;
      }
      out += c;
      this.pos += 1;
    }
  }

  /** This method reads a plain name or a quoted name. Without a name, it gives `undefined`. */
  private key(): string | undefined {
    if (this.quoteAt()) return this.quoted();
    const name = this.at(this.syn.keyAt);
    if (name !== undefined) this.pos += name.length;
    return name;
  }

  /** This method reads a name: a word operator, a call, a literal word or a reference. */
  private named(): Json {
    const start = this.pos;
    const plain = !this.quoteAt();
    const first = plain ? (this.at(this.syn.nameAt) as string) : this.quoted();
    const word = plain ? wordOf(this.syn, first) : first;
    if (plain) {
      this.pos += first.length;
      const prefix = this.syn.prefix.get(word);
      if (prefix !== undefined && prefix.word) return this.prefixed(prefix);
      if (this.syn.binary.get(word)?.word === true) this.stop(`A term is missing before ${first}.`, start, first.length);
      // The word `let` starts a form only before a brace, thus `let` stays a good name (D127).
      const construct = first === "let" ? this.syn.constructs.let : undefined;
      if (construct !== undefined) {
        const back = this.pos;
        this.skip();
        if (this.text[this.pos] === "{") return this.letTerm(construct);
        this.pos = back;
      }
    }
    const path: Json[] = [first];
    this.spot(path, 0, start);
    let allPlain = plain;
    for (;;) {
      const back = this.pos;
      this.skip();
      if (!this.syn.fields || this.text[this.pos] !== ".") {
        this.pos = back;
        break;
      }
      this.pos += 1;
      this.skip();
      // The filter step `.*` is a step of the method steps.
      if (this.syn.filter !== undefined && this.text[this.pos] === "*") {
        this.pos = back;
        break;
      }
      const at = this.pos;
      // A step in parentheses is a document, for example `self.parent.(nearest(type: "panel"))` (SYNTAX.STEP).
      if (this.text[this.pos] === "(") {
        path.push(this.group());
        this.spot(path, path.length - 1, at);
        allPlain = false;
        continue;
      }
      if (this.quoteAt()) {
        path.push(this.quoted());
        this.spot(path, path.length - 1, at);
        allPlain = false;
        continue;
      }
      const name = this.at(this.syn.nameAt);
      // The call step `.f(x)` is a step of the method steps too (D382).
      if (name !== undefined && this.syn.callStep !== undefined && this.callFollows(this.pos + name.length)) {
        this.pos = back;
        break;
      }
      const digits = name === undefined ? this.at(DIGITS_AT) : undefined;
      if (name === undefined && digits === undefined) this.stop(this.syn.filter === undefined ? "A name is missing after the dot." : "A name or * is missing after the dot.", this.pos, 0);
      this.pos += (name ?? (digits as string)).length;
      // Digits that a number does not write again stay a text, for example `007` (D291).
      path.push(name ?? (String(Number(digits)) === digits ? Number(digits) : (digits as string)));
      this.spot(path, path.length - 1, at);
      if (name === undefined) allPlain = false;
    }
    const back = this.pos;
    this.skip();
    if (this.text[this.pos] === "(") {
      if (this.syn.quoted && path.length > 1) this.stop("The name of a call has no dots. Write the name in backticks.", start, back - start);
      if (this.syn.quoted && !plain) return this.quotedCall(first, start, back - start);
      if (!allPlain) this.stop("Each key of the name of a call is a plain name.", start, back - start);
      return this.call(path.join("."), start, back - start);
    }
    this.pos = back;
    if (plain && path.length === 1 && this.syn.words.has(word)) return literalDoc(this.syn.words.get(word));
    if (plain && this.syn.roots.has(word)) {
      path[0] = word;
      return { type: "ref", value: path };
    }
    const full = [this.syn.bare, ...path];
    this.respot(path, full, 1);
    return { type: "ref", value: full };
  }

  /** This method stops at a token where a group or a list must end. A list can also continue with its separator. */
  protected noEnd(close: string, list: boolean): never {
    const closer = closerName(close);
    const before = list ? `"${this.syn.separator}" or a ` : "";
    return this.stop(`A ${before}closing ${closer} is missing.`, this.pos);
  }

  /** This method reads the arguments of a call in parentheses. `item` reads one argument. `close` ends the arguments. */
  protected argumentsOf<T>(item: () => T, close = ")"): T[] {
    const open = this.pos;
    const args: T[] = [];
    this.pos += 1;
    this.skip();
    if (this.text[this.pos] === close) {
      this.pos += 1;
      return args;
    }
    for (;;) {
      const at = this.pos;
      args.push(item());
      this.spot(args, args.length - 1, at);
      this.skip();
      if (this.text.startsWith(this.syn.separator, this.pos)) {
        this.pos += this.syn.separator.length;
        continue;
      }
      if (this.text[this.pos] === close) {
        this.pos += 1;
        return args;
      }
      if (this.pos >= this.text.length) this.stop(`A closing ${closerName(close)} is missing.`, open, 1);
      this.noEnd(close, true);
    }
  }

  /**
   * This method reads the argument of a field of data (D177): a list between brackets, a record between braces, or a
   * document. A literal in it stays its data.
   */
  private data(): Json {
    this.skip();
    const start = this.pos;
    const c = this.text[start];
    if (c !== "[" && c !== "{") return this.bound();
    this.depth += 1;
    this.reach = Math.max(this.reach, this.depth);
    if (this.depth > this.syn.maxDepth) this.tooDeep(start, 0);
    const value = c === "[" ? this.argumentsOf(() => this.data(), "]") : this.entries(undefined, true);
    this.depth -= 1;
    return value;
  }

  /**
   * This method reads the entries `key: expr` into a record. The record is the arguments of a form `named`
   * (SYNTAX.RECORD), or the entries between braces (SYNTAX.RECORD-TEXT). It is also a record of data (D177).
   */
  private entries(form: Form | undefined, data = false): Record<string, Json> {
    const owner = data ? "record of data" : form === undefined ? "record" : `form ${form.name}`;
    const value: Record<string, Json> = {};
    const entry = (): void => {
      this.skip();
      const at = this.pos;
      const key = this.key();
      const end = this.pos;
      this.skip();
      if (key === undefined || this.text[this.pos] !== ":") {
        this.stop(`Each ${form === undefined ? "entry" : "argument"} of the ${owner} is a key, a ":" and a document.`, at, key === undefined ? undefined : end - at);
      }
      if (form?.fields !== undefined && !form.fields.includes(key)) this.stop(`The form ${form.name} has no field ${key}.`, at, end - at);
      if (data && key === "type") this.stop("A record of data has no key type, because the key type makes a document.", at, end - at);
      if (Object.hasOwn(value, key)) this.stop(`The ${owner} has the field ${key} two times.`, at, end - at);
      this.pos += 1;
      const from = this.pos;
      const arg = data || form?.data.has(key) === true ? this.data() : this.bound();
      this.spot(value, key, from);
      setOwn(value, key, form !== undefined && wraps(form, key) ? envelop(this.syn, arg) : arg);
    };
    this.argumentsOf(entry, form === undefined ? "}" : ")");
    return value;
  }

  /** This method reads the arguments of an operation in backticks (D291). Such a name selects no form. */
  private quotedCall(name: string, start: number, nameLength: number): Json {
    const args = this.argumentsOf(() => this.bound());
    if (this.syn.ops !== true && !this.syn.ops.has(name)) this.stop(`This syntax has no function ${name}.`, start, nameLength);
    return { type: ["ops", ...name.split(".")], value: args };
  }

  /** This method reads the arguments of a form `pairs` (D291): a text and a document in turn. */
  private pairs(form: Form): Json {
    const value: Record<string, Json> = {};
    this.argumentsOf(() => {
      this.skip();
      const at = this.pos;
      const key = this.text[at] === this.syn.quote ? this.string() : undefined;
      const end = this.pos;
      this.skip();
      if (typeof key !== "string" || !this.text.startsWith(this.syn.separator, this.pos)) {
        this.stop(`The arguments of the form ${form.name} are a text and a document in turn.`, at, key === undefined ? undefined : end - at);
      }
      if (form.fields !== undefined && !form.fields.includes(key)) this.stop(`The form ${form.name} has no field ${key}.`, at, end - at);
      if (Object.hasOwn(value, key)) this.stop(`The form ${form.name} has the field ${key} two times.`, at, end - at);
      this.pos += this.syn.separator.length;
      const from = this.pos;
      const arg = this.bound();
      this.spot(value, key, from);
      setOwn(value, key, wraps(form, key) ? envelop(this.syn, arg) : arg);
    });
    return value;
  }

  private call(written: string, start: number, nameLength: number): Json {
    const name = this.syn.callNames?.get(written.toLowerCase()) ?? written;
    const form = this.syn.forms.get(name);
    if (form?.args === "named") return opDoc(form, this.entries(form));
    if (form?.args === "pairs") return opDoc(form, this.pairs(form));
    let index = 0;
    const args = this.argumentsOf(() => {
      const key = form?.fields?.[index];
      index += 1;
      return key !== undefined && form?.data.has(key) === true ? this.data() : this.bound();
    });
    if (form?.args === "literal") {
      const [only] = args;
      if (args.length !== 1 || !isScalar(only)) this.stop(`The form ${name} takes one literal that JSON writes.`, start, this.pos - start);
      return opDoc(form, form.domain === undefined ? only : { domain: form.domain, data: only });
    }
    if (form !== undefined) {
      const most = form.fields?.length ?? Number.POSITIVE_INFINITY;
      if (args.length < form.min || args.length > most) {
        const range = most === form.min ? String(most) : most === Number.POSITIVE_INFINITY ? `${String(form.min)} or more` : `${String(form.min)} to ${String(most)}`;
        this.stop(`The form ${name} takes ${range} arguments.`, start, this.pos - start);
      }
      if (form.fields === undefined) {
        if (form.wrap !== true) return opDoc(form, args);
        const wrapped = args.map((arg) => envelop(this.syn, arg));
        this.respot(args, wrapped, 0);
        return opDoc(form, wrapped);
      }
      const value: Record<string, Json> = {};
      this.respot(args, value, form.fields);
      args.forEach((arg, index) => {
        const key = form.fields?.[index] as string;
        value[key] = wraps(form, key) ? envelop(this.syn, arg) : arg;
      });
      return opDoc(form, value);
    }
    if (this.syn.ops !== true && !this.syn.ops.has(name)) this.stop(`This syntax has no function ${written}.`, start, nameLength);
    return { type: ["ops", ...name.split(".")], value: args };
  }
}

// === Recovery after the first issue (D138) ===

/** The end of a recovery. The class `Recovery` throws it, and its method `run` catches it. */
class End {}

function hasBraces(syn: Compiled): boolean {
  return syn.constructs.record !== undefined || syn.constructs.let !== undefined || syn.brackets;
}

/** This function tells if a bracket opens a list or an index step. A bracket around a name is a quote (D382). */
function hasSquares(syn: Compiled): boolean {
  return !syn.bracketed && (syn.brackets || syn.index !== undefined);
}

/** This function gives the name of a closer in a message. */
function closerName(close: string): string {
  return close === ")" ? "parenthesis" : close === "]" ? "bracket" : "brace";
}

/** This function gives the closer of an opening bracket of a profile, or `undefined` for each other character. */
function closerOf(syn: Compiled, c: string | undefined): string | undefined {
  if (c === "(") return ")";
  if (c === "[" && hasSquares(syn)) return "]";
  return c === "{" && hasBraces(syn) ? "}" : undefined;
}

function isCloser(syn: Compiled, c: string | undefined): boolean {
  return c === ")" || (c === "]" && hasSquares(syn)) || (c === "}" && hasBraces(syn));
}

/** This function gives the position after a quoted text at `at`, or after one other character. An open quote gives `Infinity`. */
function pastToken(syn: Compiled, text: string, at: number): number {
  const c = text[at];
  if (c === "[" && syn.bracketed) {
    const end = text.indexOf("]", at);
    return end < 0 ? Number.POSITIVE_INFINITY : end + 1;
  }
  if (c !== syn.quote && (c !== "`" || syn.bracketed)) return at + 1;
  for (let end = at + 1; end < text.length; end += 1) {
    if (text[end] === "\\" && c === syn.quote && !syn.doubled) end += 1;
    else if (text[end] === c) return end + 1;
  }
  return Number.POSITIVE_INFINITY;
}

/** This function tells if each quote of a text closes, and each bracket closes in the order of the brackets. */
function balanced(syn: Compiled, text: string): boolean {
  const open: (string | undefined)[] = [];
  let at = 0;
  while (at < text.length) {
    const c = text[at];
    const closer = closerOf(syn, c);
    if (closer !== undefined) open.push(closer);
    else if (isCloser(syn, c) && open.pop() !== c) return false;
    at = pastToken(syn, text, at);
  }
  return at === text.length && open.length === 0;
}

/**
 * This parser reads a text again after its first issue and collects the later issues (SYNTAX.ISSUES-SYNC). A fault in
 * a group or in a list moves the position to a synchronising token of that bracket. The first read has no part of
 * this class, thus a valid text does not pay for it.
 */
class Recovery extends Parser {
  private readonly issues: SyntaxIssue[];
  /** The offset of the token after the last synchronising token. An issue at this token can be a result of the fault. */
  private quiet = -1;

  constructor(syn: Compiled, text: string, issues: SyntaxIssue[]) {
    super(syn, text);
    this.issues = issues;
  }

  /** This method reads the text and gives the issues. An error of a host in the later text ends the read. */
  run(): readonly SyntaxIssue[] {
    try {
      this.parse();
    } catch (error) {
      if (error instanceof Stop) this.note(error.issue);
    }
    return this.issues;
  }

  /** An item at the offset of the item before tells that no step moved forward, thus the read ends (SYNTAX.ISSUES-BOUND). */
  protected override argumentsOf<T>(item: () => T, close = ")"): T[] {
    let last = -1;
    return super.argumentsOf(() => {
      if (this.pos === last) throw new End();
      last = this.pos;
      return this.attempt(item, close, true);
    }, close);
  }

  protected override group(): Json {
    this.pos += 1;
    const inner = this.attempt(() => this.bound(), ")", false);
    this.pos += 1;
    return inner;
  }

  /** A bad escape stays inside its text, thus the read continues after the escape. */
  protected override escape(): string {
    try {
      return super.escape();
    } catch (error) {
      this.note((error as Stop).issue);
      this.pos += 2;
      return "";
    }
  }

  /**
   * This method reads one item of a bracket. A fault moves to the next synchronising token, and the item is then `null`.
   * A colon in a list tells that the name of a form has a fault, thus the method skips the other items of the list. A
   * separator in a group tells that a function has a fault, thus the fault also ends the item around the group.
   */
  private attempt<T>(item: () => T, close: string, list: boolean): T {
    const { depth, reach } = this;
    try {
      const made = item();
      this.skip();
      if (this.text[this.pos] !== close && !(list && this.atSeparator())) this.noEnd(close, list);
      return made;
    } catch (error) {
      if (!(error instanceof Stop)) throw error;
      this.depth = depth;
      this.reach = reach;
      this.note(error.issue);
      const tuple = !list && this.atSeparator();
      this.sync(close, list && this.text[this.pos] !== ":");
      if (tuple) {
        this.pos += 1;
        throw error;
      }
      return null as T;
    }
  }

  private atSeparator(): boolean {
    return this.text.startsWith(this.syn.separator, this.pos);
  }

  /**
   * This method keeps a later issue (SYNTAX.ISSUES-CASCADE). The offsets rise, because an issue that starts at or before
   * the last issue can come from the removed text. The count of the arguments of a form is an example. An issue at the
   * first token after a synchronising token can come from the same fault, for example a comma inside a number.
   */
  private note(issue: SyntaxIssue): void {
    const last = this.issues[this.issues.length - 1] as SyntaxIssue;
    if (issue.offset > last.offset && issue.offset !== this.quiet && this.issues.length < MAX_SYNTAX_ISSUES) this.issues.push(issue);
  }

  /** This method moves to the closer `close` of the bracket, or to a separator of a list, and skips each inner bracket. */
  private sync(close: string, list: boolean): void {
    if (this.issues.length >= MAX_SYNTAX_ISSUES) throw new End();
    let depth = 0;
    while (this.pos < this.text.length) {
      const at = this.pos;
      const c = this.text[at];
      if (depth === 0 && (c === close || (list && this.atSeparator()))) {
        this.pos += c === close ? 1 : this.syn.separator.length;
        this.skip();
        this.quiet = this.pos;
        this.pos = at;
        return;
      }
      if (closerOf(this.syn, c) !== undefined) depth += 1;
      else if (isCloser(this.syn, c)) depth -= 1;
      this.pos = pastToken(this.syn, this.text, at);
    }
    throw new End();
  }
}

/**
 * This function gives each issue of a bad text, with the issue of the first read as the first issue (SYNTAX.ISSUES-FIRST).
 * Open quotes or brackets make each synchronising token unsure, thus such a text keeps only the first issue.
 */
function issuesOf(syn: Compiled, text: string, first: SyntaxIssue): readonly SyntaxIssue[] {
  return balanced(syn, text) ? new Recovery(syn, text, [first]).run() : [first];
}

/** The places of the items of one list or record while the parser reads: each key with its start and its end. */
type Spots = Map<string, readonly [from: number, to: number]>;

/**
 * This parser keeps the place of each part (SYNTAX.SPANS). A list or a record holds its parts, thus it is the key of
 * their places, and a literal needs no object. The other reads have no part of this class.
 */
class Located extends Parser {
  private readonly spots = new Map<object, Spots>();

  protected override spot(container: object, key: Key, from: number, to: number = this.pos): void {
    let spots = this.spots.get(container);
    if (spots === undefined) this.spots.set(container, (spots = new Map()));
    spots.set(String(key), this.trimmed(from, to));
  }

  protected override respot(from: object, to: object, keys: number | readonly string[]): void {
    const spots: Spots = new Map();
    let index = 0;
    for (const [key, spot] of this.spots.get(from) ?? []) {
      spots.set(typeof keys === "number" ? String(Number(key) + keys) : (keys[index] as string), spot);
      index += 1;
    }
    this.spots.set(to, spots);
  }

  /** This method gives a span without the white space at its two ends. */
  private trimmed(from: number, to: number): readonly [from: number, to: number] {
    let [start, end] = [from, to];
    while (start < end && /\s/.test(this.text[start] as string)) start += 1;
    while (end > start && /\s/.test(this.text[end - 1] as string)) end -= 1;
    return [start, end];
  }

  /** This method gives the places of a document as a tree. It has a stack of its own, because a chain can be deep. */
  tree(doc: Json): SyntaxSpan {
    const root = spanOf(this.trimmed(0, this.text.length));
    const work: [value: unknown, span: SpanDraft][] = [[isEnvelope(doc) ? doc.value : doc, root]];
    for (let item = work.pop(); item !== undefined; item = work.pop()) {
      const [value, span] = item;
      if (typeof value !== "object" || value === null) continue;
      const spots = this.spots.get(value);
      const parts: Record<string, SpanDraft> = {};
      for (const [key, child] of Object.entries(value)) {
        const inner: unknown = isEnvelope(child) ? child.value : child;
        const spot = spots?.get(key) ?? this.hull(inner);
        if (spot === undefined) continue;
        const part = spanOf(spot);
        Object.defineProperty(parts, key, { value: part, enumerable: true, writable: true, configurable: true });
        work.push([inner, part]);
      }
      if (Object.keys(parts).length > 0) span.parts = parts;
    }
    return root;
  }

  /** This method gives the span of a list that has no place of its own, for example the arguments. The span goes from its first part to its last part. */
  private hull(value: unknown): readonly [from: number, to: number] | undefined {
    const spots = typeof value === "object" && value !== null ? [...(this.spots.get(value)?.values() ?? [])] : [];
    const [first] = spots;
    const last = spots[spots.length - 1];
    return first === undefined || last === undefined ? undefined : [first[0], last[1]];
  }
}

/** A span while its parts are not complete. */
interface SpanDraft {
  readonly offset: number;
  readonly length: number;
  parts?: Record<string, SpanDraft>;
}

function spanOf([from, to]: readonly [from: number, to: number]): SpanDraft {
  return { offset: from, length: to - from };
}

/** This function runs one read and gives its answer, or the issues of the text. */
function readWith<P extends Parser, T>(syn: Compiled, text: string, parser: P, read: (parser: P) => T): T | { readonly ok: false; readonly issues: readonly SyntaxIssue[] } {
  try {
    return read(parser);
  } catch (error) {
    if (error instanceof Stop) return { ok: false, issues: issuesOf(syn, text, error.issue) };
    if (isStackOverflow(error)) {
      countOverflow();
      return { ok: false, issues: [{ offset: parser.position(), length: 0, message: "The text is too deep for the stack of the host." }] };
    }
    throw error;
  }
}

/**
 * This function reads a text into a document with the rules of a profile (SYNTAX.PARSE). It does not throw for a
 * bad text. Each issue gives the offset, the length and a message (SYNTAX.SPAN). The field `issues` gives at most
 * `MAX_SYNTAX_ISSUES` issues (SYNTAX.ISSUES-ALL). A host that reads the first issue reads the first fault of the text.
 *
 * @param profile - The syntax profile.
 * @param text - The text.
 * @returns The document, or the issues of the text.
 * @throws {TypeError} The profile is not valid, for example an operator has two entries of the same place.
 */
export function parse(profile: SyntaxProfile, text: string): ParseResult {
  const syn = compileProfile(profile);
  return readWith(syn, text, new Parser(syn, text), (parser): ParseResult => ({ ok: true, doc: parser.parse() }));
}

/**
 * This function reads a text as `parse` reads it, and it also gives the place of each part of the document
 * (SYNTAX.SPANS, D382). A host uses it to mark the part of a formula that failed at evaluation. It costs more than
 * `parse`, thus a host that needs only the document calls `parse`.
 *
 * @param profile - The syntax profile.
 * @param text - The text.
 * @returns The document with the places, or the issues of the text.
 * @throws {TypeError} The profile is not valid.
 */
export function parseSpans(profile: SyntaxProfile, text: string): SpannedResult {
  const syn = compileProfile(profile);
  return readWith(syn, text, new Located(syn, text), (parser): SpannedResult => {
    const doc = parser.parse();
    return { ok: true, doc, spans: parser.tree(doc) };
  });
}

/**
 * This function gives the span of the part at a place, for example at the place of an `EvalError` (SYNTAX.SPANS). A key
 * without a span ends the walk, thus the answer is then the nearest part around the place.
 *
 * @param spans - The places that `parseSpans` gives.
 * @param place - The keys from the root document to the part.
 * @returns The span of the part.
 */
export function spanAt(spans: SyntaxSpan, place: readonly Key[]): SyntaxSpan {
  let span = spans;
  for (const key of place) {
    const { parts } = span;
    const next = parts !== undefined && Object.hasOwn(parts, key) ? parts[key] : undefined;
    if (next === undefined) return span;
    span = next;
  }
  return span;
}

// === Print ===

/**
 * The text of a part, from its document and its path in the value of the parent. `wrapped` is `true` when the place
 * of the part takes a document (K159).
 */
type SubText = (child: unknown, path: readonly Key[], wrapped?: boolean) => Result<string>;

type Shape =
  | { readonly tag: "text"; readonly text: string }
  | { readonly tag: "op"; readonly op: Op; readonly terms: readonly unknown[] }
  | { readonly tag: "call"; readonly name: string; readonly args: readonly (readonly [Key, unknown, boolean?, boolean?])[]; readonly keys?: "names" | "texts" }
  | { readonly tag: "path"; readonly segments: readonly (string | readonly [Key, unknown])[] }
  | { readonly tag: "bind"; readonly name: string; readonly doc: unknown }
  | { readonly tag: "index"; readonly term: unknown; readonly key: unknown; readonly dot: boolean }
  | { readonly tag: "filter"; readonly term: unknown; readonly keys: readonly string[] }
  | { readonly tag: "callStep"; readonly term: unknown; readonly call: unknown }
  | ConstructShape
  | { readonly tag: "none"; readonly reason: string };

/** The shape of a construct form (K145). The tag `apply` is a call of a value. */
type ConstructShape =
  | { readonly tag: "record"; readonly entries: JsonRecord }
  | { readonly tag: "let"; readonly bind: JsonRecord; readonly body: unknown }
  | { readonly tag: "fn"; readonly params: readonly string[]; readonly body: unknown }
  | { readonly tag: "apply"; readonly target: unknown; readonly args: readonly unknown[] };

function none(reason: string): Shape {
  return { tag: "none", reason };
}

/** This function writes a name that is not plain. A name with `]` or with white space at an end has no text between brackets. */
function quoteName(syn: Compiled, name: string): string | undefined {
  if (syn.bracketed) return name === "" || name.includes("]") || name !== name.trim() ? undefined : `[${name}]`;
  return `\`${name.replaceAll("`", "``")}\``;
}

function wordFor(syn: Compiled, value: unknown): string | undefined {
  for (const [word, held] of syn.words) if (Object.is(held, value)) return word;
  return undefined;
}

function textOfString(syn: Compiled, value: string): string | undefined {
  const quote = syn.quote;
  if (quote === undefined) return undefined;
  if (syn.doubled) return `${quote}${value.replaceAll(quote, quote + quote)}${quote}`;
  const json = JSON.stringify(value);
  return quote === '"' ? json : `'${json.slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`;
}

function textOfNumber(syn: Compiled, value: number): string | undefined {
  if (!syn.numbers || (syn.decimal !== undefined && Number.isFinite(value))) return wordFor(syn, value);
  const negative = value < 0 || Object.is(value, -0);
  if (negative && !syn.signed) return wordFor(syn, value);
  if (Number.isFinite(value)) return negative ? `-${String(-value)}` : String(value);
  const word = wordFor(syn, value);
  if (word !== undefined) return word;
  const positive = negative && syn.signedWords ? wordFor(syn, -value) : undefined;
  return positive !== undefined ? `-${positive}` : (Number.isNaN(value) || syn.decimal !== undefined ? undefined : negative ? "-1e999" : "1e999");
}

/** This function gives the text of a number that the document holds as its exact text (D292). */
function decimalShape(syn: Compiled, value: unknown): Shape {
  const [, sign, hex] = (typeof value === "string" ? (syn.loose ? LOOSE_DECIMAL : DECIMAL).exec(value) : null) ?? [];
  if (sign === undefined || (hex !== undefined && !syn.hex)) return none("The value of a decimal is not the text of a number.");
  if (sign !== "" && !syn.signed) return none("This syntax has no text for a decimal with a minus sign.");
  return { tag: "text", text: value as string };
}

function literalShape(syn: Compiled, value: unknown): Shape {
  const text = typeof value === "string" ? textOfString(syn, value) : typeof value === "number" ? textOfNumber(syn, value) : wordFor(syn, value);
  return text === undefined ? none(`This syntax has no text for the literal ${describe(value)}.`) : { tag: "text", text };
}

/** This function tells if a list or a record is data that JSON writes. A computed value, for example a date, is not. */
function isData(value: unknown): value is Json {
  if (Array.isArray(value)) return value.every(isData);
  return isRecord(value) ? Object.values(value).every(isData) : isScalar(value);
}

/** This function writes a literal of data (D291). Without texts for each part, it gives `undefined`. */
function textOfData(syn: Compiled, value: Json): string | undefined {
  const all = (texts: readonly (string | undefined)[]): string | undefined => (texts.includes(undefined) ? undefined : texts.join(`${syn.separator} `));
  if (Array.isArray(value)) {
    const items = all(value.map((item: Json) => textOfData(syn, item)));
    return items === undefined ? undefined : `[${items}]`;
  }
  if (isRecord(value)) {
    const entries = all(
      Object.entries(value as Readonly<Record<string, Json>>).map(([key, item]) => {
        const text = textOfData(syn, item);
        return text === undefined ? undefined : `${textOfString(syn, key) as string}: ${text}`;
      }),
    );
    return entries === undefined ? undefined : `{${entries}}`;
  }
  const literal = literalShape(syn, value);
  return literal.tag === "text" ? literal.text : undefined;
}

function dataShape(syn: Compiled, value: unknown): Shape {
  const text = syn.data && isData(value) ? textOfData(syn, value) : undefined;
  return text === undefined ? none("This syntax has no text for a list or a record literal.") : { tag: "text", text };
}

function plainSegment(syn: Compiled, name: string): boolean {
  return syn.name.test(name) && !syn.reserved.has(wordOf(syn, name)) && !syn.patterns.some((p) => p.whole.test(name));
}

/**
 * This function gives the text of a later step of a path with its dot or brackets. A step that is a document gives
 * the step and its index. A profile with index steps writes a key that is not a name between brackets.
 */
function laterSegment(syn: Compiled, step: unknown, index: number): string | readonly [Key, unknown] | undefined {
  if (typeof step === "string" && syn.name.test(step)) return `.${step}`;
  if (isEnvelope(step)) return [index, step];
  if (syn.index !== undefined && !syn.bracketed && (typeof step === "string" || typeof step === "number")) {
    const key = literalShape(syn, step);
    return key.tag === "text" ? `[${key.text}]` : undefined;
  }
  if (typeof step === "string") {
    const name = quoteName(syn, step);
    return name === undefined ? undefined : `.${name}`;
  }
  return typeof step === "number" && Number.isSafeInteger(step) && step >= 0 ? `.${String(step)}` : undefined;
}

function refShape(syn: Compiled, value: unknown): Shape {
  if (!Array.isArray(value) || value.length === 0) return none("The path of the reference is empty.");
  for (const pattern of syn.patterns) {
    const text = pattern.write(value);
    if (text !== undefined) return { tag: "text", text };
  }
  const [root, ...rest] = value as readonly unknown[];
  const many = rest.length > 1 || (root !== syn.bare && rest.length > 0);
  if (many && !syn.fields) return none("This syntax has no field steps.");
  let first: string | undefined;
  let tail: (string | readonly [Key, unknown] | undefined)[] = [];
  if (root === syn.bare && typeof rest[0] === "string") {
    first = plainSegment(syn, rest[0]) ? rest[0] : quoteName(syn, rest[0]);
    tail = rest.slice(1).map((step, index) => laterSegment(syn, step, index + 2));
  } else if (typeof root === "string" && syn.roots.has(root) && !syn.patterns.some((p) => p.whole.test(root))) {
    first = root;
    tail = rest.map((step, index) => laterSegment(syn, step, index + 1));
  }
  if (first === undefined || tail.includes(undefined)) return none("This syntax has no text for the path of the reference.");
  const segments = [first, ...(tail as (string | readonly [Key, unknown])[])];
  return segments.every((segment) => typeof segment === "string") ? { tag: "text", text: segments.join("") } : { tag: "path", segments };
}

/** This function gives the one name of a call (D291). A name that is not plain, and the name of a form, goes in backticks. */
function quotedCallName(syn: Compiled, keys: readonly Key[]): string | undefined {
  if (keys.length === 0 || !keys.every((key) => typeof key === "string" && !key.includes("."))) return undefined;
  const name = keys.join(".");
  if (syn.ops !== true && !syn.ops.has(name)) return undefined;
  const plain = syn.callName.test(name) && !syn.forms.has(name) && !syn.opWords.has(wordOf(syn, name));
  return plain ? name : quoteName(syn, name);
}

function callName(syn: Compiled, keys: readonly Key[]): string | undefined {
  if (syn.quoted) return quotedCallName(syn, keys);
  if (keys.length === 0 || !keys.every((key) => typeof key === "string" && syn.callName.test(key))) return undefined;
  // `parse` reads the dots of a call name as field steps, thus a profile without them has no such text (D142).
  if (keys.length > 1 && (!syn.fields || syn.callStep !== undefined)) return undefined;
  const name = keys.join(".");
  if (syn.forms.has(name) || syn.opWords.has(wordOf(syn, keys[0] as string))) return undefined;
  return syn.ops === true || syn.ops.has(name) ? name : undefined;
}

const WRAPPED = "This syntax reads a literal in this place as its data envelope, thus a bare literal has no text here.";

/**
 * This function gives the text of a document in a place that takes a document (K159). A data envelope of a literal
 * is the bare literal. A literal without its envelope has no text, because `parse` gives it the envelope. The
 * function gives `undefined` for each other document.
 */
function wrappedShape(syn: Compiled, doc: unknown): Shape | undefined {
  if (syn.envelopes === undefined) return undefined;
  if (!isEnvelope(doc)) return envelopeOf(syn, doc) === undefined ? undefined : none(WRAPPED);
  if (doc.name !== undefined || doc.own !== undefined || !Object.hasOwn(doc, "value")) return undefined;
  const path = typePath(doc.type);
  if (path === undefined) return undefined;
  const key = JSON.stringify(path);
  if (key === JSON.stringify(["lit"])) return envelopeOf(syn, doc.value) === undefined ? undefined : none(WRAPPED);
  if (envelopeOf(syn, doc.value)?.key !== key) return undefined;
  const literal = literalShape(syn, doc.value);
  return literal.tag === "text" ? literal : undefined;
}

/** This function tells if a value of `ext.domain` is a record with this domain and its data, and no other key. */
function holdsDomain(value: unknown, domain: string): boolean {
  return isRecord(value) && value["domain"] === domain && Object.hasOwn(value, "data") && Object.keys(value).length === 2;
}

function formShape(syn: Compiled, form: Form, value: unknown): Shape | undefined {
  if (form.args === "literal") {
    if (form.domain !== undefined && !holdsDomain(value, form.domain)) return undefined;
    const data = form.domain === undefined ? value : (value as Readonly<Record<string, unknown>>)["data"];
    if (!isScalar(data)) return undefined;
    const literal = literalShape(syn, data);
    return literal.tag === "text" ? { tag: "text", text: `${form.name}(${literal.text})` } : undefined;
  }
  if (form.args === "named" || form.args === "pairs") {
    if (!isRecord(value)) return undefined;
    const keys = Object.keys(value);
    if (form.fields !== undefined && !keys.every((key) => form.fields?.includes(key) === true)) return undefined;
    return { tag: "call", name: form.name, args: keys.map((key) => [key, value[key], wraps(form, key), form.data.has(key)] as const), keys: form.args === "named" ? "names" : "texts" };
  }
  if (form.fields === undefined) {
    if (!Array.isArray(value) || value.length < form.min) return undefined;
    return { tag: "call", name: form.name, args: value.map((item, index) => [index, item, wraps(form, index)] as const) };
  }
  if (!isRecord(value)) return undefined;
  // The fields that the value holds must be the first fields of the form, because the arguments go in order.
  const count = Object.keys(value).length;
  const present = form.fields.slice(0, count);
  if (count < form.min || present.length < count || !present.every((key) => Object.hasOwn(value, key))) return undefined;
  return { tag: "call", name: form.name, args: present.map((key) => [key, value[key], wraps(form, key), form.data.has(key)] as const) };
}

/** This function tells if a record has exactly these two keys. */
function hasKeys(value: JsonRecord, first: string, second: string): boolean {
  return Object.keys(value).length === 2 && Object.hasOwn(value, first) && Object.hasOwn(value, second);
}

/** This function gives the shape of a construct, or `undefined` when its form does not write the value. */
function constructShape(construct: keyof SyntaxConstructs, value: unknown): ConstructShape | undefined {
  if (!isRecord(value)) return undefined;
  if (construct === "record") return { tag: "record", entries: value };
  const { bind, params, args } = value;
  if (construct === "let") return hasKeys(value, "bind", "body") && isRecord(bind) ? { tag: "let", bind, body: value["body"] } : undefined;
  if (construct === "fn") {
    const names = Array.isArray(params) && params.every((param) => typeof param === "string") ? (params as readonly string[]) : undefined;
    return hasKeys(value, "params", "body") && names !== undefined ? { tag: "fn", params: names, body: value["body"] } : undefined;
  }
  return hasKeys(value, "fn", "args") && Array.isArray(args) ? { tag: "apply", target: value["fn"], args } : undefined;
}

function opShape(syn: Compiled, key: string, terms: readonly unknown[]): Shape | undefined {
  for (const op of syn.byKind.get(key) ?? []) {
    const fits = op.fixity === "infix" ? terms.length === 2 || (op.assoc === "flat" && terms.length > 2) : terms.length === 1;
    if (fits) return { tag: "op", op, terms };
  }
  return undefined;
}

/** This function gives the shape of a document: a literal or a reference, an operator, a call, or no text. */
function shapeOf(syn: Compiled, doc: unknown): Shape {
  if (!isEnvelope(doc)) return Array.isArray(doc) || isRecord(doc) ? dataShape(syn, doc) : literalShape(syn, doc);
  if (doc.own !== undefined) return none("This syntax has no text for the own entries of a document.");
  if (doc.name !== undefined) {
    if (syn.bind === undefined) return none("This syntax has no text for the name of a document.");
    const { name, ...rest } = doc;
    return { tag: "bind", name, doc: rest };
  }
  const path = typePath(doc.type);
  if (path === undefined) return none("This syntax has no text for a computed type.");
  const value: unknown = doc.value;
  const key = JSON.stringify(path);
  if (key === LIT_KEY) return isContainer(value) ? dataShape(syn, value) : literalShape(syn, value);
  if (key === UNDEFINED_KEY) return literalShape(syn, undefined);
  if (key === NUMBER_KEY) {
    const special = specialNumber(value);
    return special === undefined ? none("The value of ext.number is not valid.") : literalShape(syn, special);
  }
  if (key === REF_KEY) return refShape(syn, value);
  if (key === syn.decimal?.key) return decimalShape(syn, value);
  const step = Array.isArray(value) ? stepShape(syn, key, value) : undefined;
  if (step !== undefined) return step;
  const op = Array.isArray(value) ? opShape(syn, key, value) : undefined;
  if (op !== undefined) return op;
  for (const form of syn.formsByKind.get(key) ?? []) {
    const shape = formShape(syn, form, value);
    if (shape !== undefined) return shape;
  }
  const construct = syn.constructKinds.get(key);
  const written = construct === undefined ? undefined : constructShape(construct, value);
  if (written !== undefined) return written;
  const called = path[0] === "ops" && Array.isArray(value) ? callName(syn, path.slice(1)) : undefined;
  if (called !== undefined) return { tag: "call", name: called, args: (value as readonly unknown[]).map((item, index) => [index, item] as const) };
  return none(`This syntax has no text for the kind ${path.join(".")}.`);
}

/**
 * This function gives the shape of an index step or a filter step. A literal key of a reference has no text, because
 * `parse` reads it as a step of the reference. A name key after a filter step goes between brackets.
 */
function stepShape(syn: Compiled, key: string, value: readonly unknown[]): Shape | undefined {
  // A literal in `lit` is the bare literal here, because `parse` reads its text as the bare literal.
  const [term, ...keys] = value.map(plainLiteral);
  if (key === syn.filter?.key && value.length >= 1) {
    return keys.every((each) => typeof each === "string" && syn.name.test(each)) ? { tag: "filter", term, keys: keys as string[] } : none("Each key of a filter step is a name.");
  }
  if (key === syn.callStep?.key && value.length === 2) {
    const call = shapeOf(syn, keys[0]);
    return call.tag === "call" && syn.callName.test(call.name) ? { tag: "callStep", term, call: keys[0] } : none("The second part of a call step is a call with a plain name.");
  }
  if (key !== syn.index?.key || value.length !== 2) return undefined;
  const [index] = keys;
  const literal = typeof index === "string" || typeof index === "number";
  const type = isEnvelope(term) ? typeKey(term.type) : undefined;
  if (literal && type === REF_KEY) return none("This syntax reads a literal key of a reference as a step of the reference.");
  // A name step after a word literal reads as a reference, for example `true.a`. Thus only a document takes a name step.
  const after = isEnvelope(term) && literalOf(term) === undefined;
  if (syn.bracketed) {
    const written = after && typeof index === "string" && (syn.name.test(index) || quoteName(syn, index) !== undefined);
    return written ? { tag: "index", term, key: index, dot: true } : none("The key of an index step is a name after a document in this syntax.");
  }
  const named = after && typeof index === "string" && syn.name.test(index);
  return { tag: "index", term, key: index, dot: named && type !== syn.filter?.key };
}

/** This function writes an index step or a filter step after its term. */
function stepText(syn: Compiled, shape: Extract<Shape, { tag: "index" | "filter" | "callStep" }>, sub: SubText): Result<string> {
  const term = sub(shape.term, [0]);
  if (!term.ok) return term;
  const head = levelOf(syn, shape.term) === Number.POSITIVE_INFINITY ? term.value : `(${term.value})`;
  if (shape.tag === "filter") return ok(`${head}.*${shape.keys.map((key) => `.${key}`).join("")}`);
  if (shape.tag === "callStep") {
    const call = sub(shape.call, [1]);
    return call.ok ? ok(`${head}.${call.value}`) : call;
  }
  if (shape.dot) return ok(`${head}.${syn.name.test(shape.key as string) ? (shape.key as string) : (quoteName(syn, shape.key as string) as string)}`);
  const key = sub(shape.key, [1]);
  return key.ok ? ok(`${head}[${key.value}]`) : key;
}

function levelOf(syn: Compiled, doc: unknown): number {
  const shape = shapeOf(syn, doc);
  // A document with a name binds more loosely than each operator, thus it needs parentheses as a term. The body of a
  // let or a function goes as far as it can, thus these forms need parentheses too (D127).
  if (shape.tag === "bind" || shape.tag === "let" || shape.tag === "fn") return Number.NEGATIVE_INFINITY;
  return shape.tag === "op" ? shape.op.prec : Number.POSITIVE_INFINITY;
}

/** This function tells if a term needs parentheses in its position, so that `parse` reads the same tree. */
function needsGroup(op: Op, index: number, level: number): boolean {
  if (op.fixity === "postfix") return level < op.prec;
  if (op.fixity === "prefix" || op.assoc === "none" || op.assoc === "flat") return level <= op.prec;
  const looser = op.assoc === "left" ? index === 0 : index !== 0;
  return looser ? level < op.prec : level <= op.prec;
}

function opText(syn: Compiled, op: Op, terms: readonly unknown[], sub: SubText): Result<string> {
  const texts: string[] = [];
  for (let index = 0; index < terms.length; index += 1) {
    const term = terms[index];
    const result = sub(term, [index]);
    if (!result.ok) return result;
    let text = result.value;
    const signedDigit = op.fixity === "prefix" && op.symbol === "-" && syn.signed && /^[0-9]/.test(text);
    if (needsGroup(op, index, levelOf(syn, term)) || signedDigit) text = `(${text})`;
    texts.push(text);
  }
  const [only = ""] = texts;
  if (op.fixity === "prefix") return ok(op.word || /^[^A-Za-z0-9_("'`$]/.test(only) ? `${op.symbol} ${only}` : `${op.symbol}${only}`);
  if (op.fixity === "postfix") return ok(op.word ? `${only} ${op.symbol}` : `${only}${op.symbol}`);
  return ok(texts.join(` ${op.symbol} `));
}

/** This function writes the name of a key, a parameter or a header. A name without a text between brackets gives an error. */
function keyText(syn: Compiled, key: string): Result<string> {
  const text = syn.key.test(key) ? key : quoteName(syn, key);
  return text === undefined ? fail("#VALUE!", `This syntax has no text for the name ${describe(key)}.`) : ok(text);
}

function keyTexts(syn: Compiled, keys: readonly string[]): Result<readonly string[]> {
  const texts: string[] = [];
  for (const key of keys) {
    const text = keyText(syn, key);
    if (!text.ok) return text;
    texts.push(text.value);
  }
  return ok(texts);
}

/** This function gives the text of each part. `path` is the place of the parts in the value of their document. */
function partTexts(parts: readonly (readonly [Key, unknown])[], path: readonly Key[], sub: SubText): Result<readonly string[]> {
  const texts: string[] = [];
  for (const [key, part] of parts) {
    const result = sub(part, [...path, key]);
    if (!result.ok) return result;
    texts.push(result.value);
  }
  return ok(texts);
}

/** This function writes a record between braces. `path` is the place of the record in the value of its document. */
function bracesText(syn: Compiled, record: JsonRecord, path: readonly Key[], sub: SubText): Result<string> {
  const keys = Object.keys(record);
  const texts = partTexts(keys.map((key) => [key, record[key]] as const), path, sub);
  if (!texts.ok) return texts;
  const names = keyTexts(syn, keys);
  if (!names.ok) return names;
  return ok(`{${texts.value.map((text, index) => `${names.value[index] as string}: ${text}`).join(`${syn.separator} `)}}`);
}

/**
 * This function writes the argument of a field of data (D177): a list between brackets, or a record between braces.
 * The function `sub` writes a literal and a document. A record that is an envelope is a document. The parser reads a
 * bracket or a brace at the start of the argument as data. Thus a document with such a text gets parentheses.
 */
function dataText(syn: Compiled, value: unknown, path: readonly Key[], sub: SubText): Result<string> {
  const each: SubText = (child, at) => dataText(syn, child, at, sub);
  if (Array.isArray(value)) {
    const texts = partTexts(value.map((item, index) => [index, item] as const), path, each);
    return texts.ok ? ok(`[${texts.value.join(`${syn.separator} `)}]`) : texts;
  }
  // A record with the key type that is not an envelope goes to sub, which gives no text for it. The parser refuses its text.
  if (isRecord(value) && !isEnvelope(value) && !Object.hasOwn(value, "type")) return bracesText(syn, value, path, each);
  const text = sub(value, path);
  return text.ok && /^[[{]/.test(text.value) ? ok(`(${text.value})`) : text;
}

/** This function writes a construct form (K145). */
function constructText(syn: Compiled, shape: ConstructShape, sub: SubText): Result<string> {
  if (shape.tag === "record") return bracesText(syn, shape.entries, [], sub);
  if (shape.tag === "apply") {
    const target = sub(shape.target, ["fn"]);
    if (!target.ok) return target;
    const args = partTexts(shape.args.map((arg, index) => [index, arg] as const), ["args"], sub);
    if (!args.ok) return args;
    // A call of a value follows a group, or another call of a value.
    const head = shapeOf(syn, shape.target).tag === "apply" ? target.value : `(${target.value})`;
    return ok(`${head}(${args.value.join(`${syn.separator} `)})`);
  }
  const params = shape.tag === "fn" ? keyTexts(syn, shape.params) : undefined;
  if (params?.ok === false) return params;
  const head = shape.tag === "fn" ? ok(`(${(params?.value ?? []).join(`${syn.separator} `)}) =>`) : bracesText(syn, shape.bind, ["bind"], sub);
  if (!head.ok) return head;
  const body = sub(shape.body, ["body"]);
  if (!body.ok) return body;
  return ok(shape.tag === "fn" ? `${head.value} ${body.value}` : `let ${head.value} in ${body.value}`);
}

/** This function writes one document. `sub` gives the text of each part. */
function printNode(syn: Compiled, doc: unknown, sub: SubText): Result<string> {
  const shape = shapeOf(syn, doc);
  if (shape.tag === "text") return ok(shape.text);
  if (shape.tag === "none") return fail("#VALUE!", shape.reason);
  if (shape.tag === "op") return opText(syn, shape.op, shape.terms, sub);
  if (shape.tag === "record" || shape.tag === "let" || shape.tag === "fn" || shape.tag === "apply") return constructText(syn, shape, sub);
  if (shape.tag === "bind") {
    // The document after a header name takes a document, thus a data envelope of a literal is the bare literal (K159).
    const head = wrappedShape(syn, shape.doc);
    const inner = head === undefined ? printNode(syn, shape.doc, sub) : head.tag === "text" ? ok(head.text) : fail("#VALUE!", WRAPPED);
    if (!inner.ok) return inner;
    const name = keyText(syn, shape.name);
    return name.ok ? ok(`${name.value} ${syn.bind as string} ${inner.value}`) : name;
  }
  if (shape.tag === "path") {
    const texts: string[] = [];
    for (const segment of shape.segments) {
      if (typeof segment === "string") {
        texts.push(segment);
        continue;
      }
      const result = sub(segment[1], [segment[0]]);
      if (!result.ok) return result;
      texts.push(`.(${result.value})`);
    }
    return ok(texts.join(""));
  }
  if (shape.tag === "index" || shape.tag === "filter" || shape.tag === "callStep") return stepText(syn, shape, sub);
  const texts: string[] = [];
  for (const [key, arg, wrapped, data] of shape.args) {
    const result = data === true ? dataText(syn, arg, [key], sub) : sub(arg, [key], wrapped);
    if (!result.ok) return result;
    if (shape.keys === undefined) texts.push(result.value);
    else if (shape.keys === "names") {
      const name = keyText(syn, String(key));
      if (!name.ok) return name;
      texts.push(`${name.value}: ${result.value}`);
    } else {
      const text = textOfString(syn, String(key));
      if (text === undefined) return fail("#VALUE!", "This syntax has no texts for the keys of the form.");
      texts.push(text, result.value);
    }
  }
  return ok(`${shape.name}(${texts.join(`${syn.separator} `)})`);
}

function printTree(syn: Compiled, doc: unknown, place: readonly Key[]): Result<string> {
  const result = printNode(syn, doc, (child, path, wrapped) => (wrapped === true ? printPlace : printTree)(syn, child, [...place, ...path]));
  return result.ok || result.error.place !== undefined ? result : fail(result.error.code, result.error.reason, { place });
}

/** This function writes a document in a place that takes a document, for example the whole text (K159). */
function printPlace(syn: Compiled, doc: unknown, place: readonly Key[]): Result<string> {
  const shape = wrappedShape(syn, doc);
  if (shape === undefined) return printTree(syn, doc, place);
  return shape.tag === "text" ? ok(shape.text) : fail("#VALUE!", WRAPPED, { place });
}

/**
 * This function writes a document as text with the rules of a profile (SYNTAX.PRINT). It writes the fewest
 * parentheses that keep the tree. `parse` reads the text back to the normal form of the document (SYNTAX.ROUNDTRIP),
 * which `normalForm` gives.
 *
 * @param profile - The syntax profile.
 * @param doc - The document.
 * @returns The text, or `#VALUE!` at the place of a document that the profile cannot write.
 * @throws {TypeError} The profile is not valid.
 */
export function print(profile: SyntaxProfile, doc: unknown): Result<string> {
  const syn = compileProfile(profile);
  try {
    return printPlace(syn, doc, []);
  } catch (error) {
    if (isStackOverflow(error)) {
      countOverflow();
      return fail("#DEPTH!", "The document is too deep for the stack of the host.", { cause: error });
    }
    throw error;
  }
}

/**
 * How `normalForm` reads a value. `doc`: an envelope is a document. `fields`: a record has names as its keys, thus the
 * names `type` and `value` do not make a document. `let`: the value of a `let`, which has such a record in `bind`.
 */
type Reading = "doc" | "fields" | "let";

/** One value of `normalForm` that waits for its copy, with the place of the copy. */
interface Waiting {
  readonly reading: Reading;
  readonly from: unknown;
  readonly into: object;
  readonly key: string;
}

/** This function gives the copy of one value in the normal form. It puts each value in it on the list of the waiting values. */
function normalCopy(syn: Compiled, from: unknown, reading: Reading, waiting: Waiting[]): unknown {
  const named = reading !== "doc" && isRecord(from);
  const plain = named ? from : plainLiteral(from);
  if (plain !== from) return plain;
  // A profile with literals of data reads a list and a record bare. A record with the shape of a document keeps its `lit`.
  if (syn.data && !named && isEnvelope(from) && from.name === undefined && from.own === undefined && typeKey(from.type) === LIT_KEY && isContainer(from.value) && !isEnvelope(from.value)) return from.value;
  if (Array.isArray(from)) {
    const into: unknown[] = Array.from({ length: from.length }, () => null);
    for (let index = 0; index < from.length; index += 1) waiting.push({ from: from[index], into, key: String(index), reading: "doc" });
    return into;
  }
  const into: Record<string, Json> = {};
  if (named || !isEnvelope(from)) {
    if (!isRecord(from)) return from;
    for (const key of Object.keys(from)) {
      setOwn(into, key, null);
      waiting.push({ from: from[key], into, key, reading: reading === "let" && key === "bind" ? "fields" : "doc" });
    }
    return into;
  }
  const { type, value, name, own } = from;
  const path = typePath(type);
  const [only] = path ?? [];
  into["type"] = path === undefined ? (type as Json) : path.length === 1 && typeof only === "string" ? only : [...path];
  // A literal with a header keeps its envelope, because a bare literal has no place for the header.
  const literal = literalOf(from);
  const bare = literal === undefined ? undefined : literalDoc(literal.value);
  if (isEnvelope(bare)) Object.assign(into, bare);
  else if (literal !== undefined || typeKey(type) === LIT_KEY) into["value"] = value;
  else {
    into["value"] = null;
    const bind = syn.constructKinds.get(typeKey(type) ?? "") === "let";
    waiting.push({ from: value, into, key: "value", reading: bind ? "let" : "fields" });
  }
  if (name !== undefined) into["name"] = name;
  if (own !== undefined) into["own"] = own as Json;
  return into;
}

/**
 * This function gives the normal form of a document for its text (SYNTAX.NORMAL-FORM, D279). Some documents have the same
 * meaning and the same text, and `parse` gives only one of them. The normal form is that one:
 *
 * - A type of one key is a text, and a longer type is a list of its keys.
 * - A `lit` with a text, a number, a truth value or `null` is the bare literal. With a header name, it stays `lit`.
 * - `NaN`, an infinity, `-0` and `undefined` have their documents `ext.number` and `ext.undefined`.
 * - A header with the value `undefined` is absent.
 *
 * Thus `parse(profile, print(profile, doc))` gives `normalForm(profile, doc)` for each document that the profile
 * writes. The function does not know the contracts of a machine, thus it reads each list and each record in a value. The
 * keys of a record that is the value of a document are names. The same is true for the `bind` of the `let` of the profile.
 * The value of a `lit` with a list or a record stays as it is. With the literals of data of the profile, such a `lit` is the
 * bare list or record. Use the form to compare documents.
 *
 * The function does not use the stack for the depth. A list or a record in two places has one copy.
 *
 * @param profile - The syntax profile.
 * @param doc - The document.
 * @returns The normal form. A value that is not JSON stays as it is.
 */
export function normalForm(profile: SyntaxProfile, doc: unknown): unknown {
  const syn = compileProfile(profile);
  const root: { doc?: unknown } = {};
  const copies: Readonly<Record<Reading, Map<unknown, unknown>>> = { doc: new Map(), fields: new Map(), let: new Map() };
  const waiting: Waiting[] = [{ from: doc, into: root, key: "doc", reading: "doc" }];
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    const made = copies[next.reading];
    let copy = made.get(next.from);
    if (copy === undefined) {
      copy = normalCopy(syn, next.from, next.reading, waiting);
      if (isContainer(next.from)) made.set(next.from, copy);
    }
    setOwn(next.into as Record<string, Json>, next.key, copy as Json);
  }
  return root.doc;
}

/**
 * This function makes the part of a merge that adds the verb `format` to a machine (D23, D41). Its default writes
 * each document with the printer of the profile. A part gives its own text through the ladder, thus an own entry or
 * a kind entry of `format` still wins.
 *
 * @param profile - The syntax profile.
 * @returns The part for `mergeMachines`.
 */
export function syntaxFormat(profile: SyntaxProfile): MachinePart {
  const syn = compileProfile(profile);
  const code: EvalFn = ({ doc, parts, place }) => {
    const byPath = new Map<string, Part>(parts.map((part) => [JSON.stringify(part.path), part]));
    return printNode(syn, doc, (child, path, wrapped) => {
      const own = wrapped === true ? wrappedShape(syn, child) : undefined;
      if (own !== undefined) return own.tag === "text" ? ok(own.text) : fail("#VALUE!", WRAPPED, { place: [...place, ...path] });
      const part = byPath.get(JSON.stringify(path));
      if (part === undefined) return printTree(syn, child, [...place, ...path]);
      const result = part.evaluate();
      if (!result.ok) return result;
      return typeof result.value === "string" ? ok(result.value) : fail("#VALUE!", `The verb format of a part gave ${describe(result.value)}, not a text.`, { place: [...place, ...path] });
    });
  };
  return { world: { defaults: { format: "syntax.format" } }, evaluators: { "syntax.format": code } };
}

// === The check of a profile ===

/**
 * The name of a finding of `checkSyntax` (D140). Each name holds a rule of the parser or the printer.
 *
 * - `invalid`: `parse` throws a `TypeError` for the profile. The reason is its message.
 * - `operator`: the document of one operator does not come back. A negative precedence stops an infix operator,
 *   because an expression starts at the precedence `0`. The kinds `ref`, `lit` and `ext.number` have their own text.
 *   A second symbol of one kind has no document of its own, thus the check reads its text (D335).
 * - `grouping`: an operator with a second operator in a term does not come back. The parser reads a term from the
 *   precedence plus `1`, and the printer compares precedences, thus a gap under `1` loses the tree. A postfix operator
 *   at the precedence of a `right` infix operator loses it too.
 * - `longest-match`: the printer writes two postfix operators without a space, and a longer symbol reads their text.
 * - `word`: a word of `literals.words` does not read as its value. A word operator reads first, and a word that is
 *   not a plain name has no token.
 * - `root`: a root does not come back. A word operator reads first, and a literal word reads a root without steps.
 * - `pattern`: a pattern of references reads a text that has another meaning, because the parser tries patterns first.
 * - `form`: the document of a call form does not come back. A word operator reads first, the last form of a name
 *   hides the others, and a `min` above the fields permits no text. A list, a record and a record construct in a field
 *   of data also come back.
 * - `call`: a name of `calls.ops` does not come back. A form of the name wins, a word operator reads first, and a name
 *   with dots needs the field steps.
 * - `separator`: the separator does not end an argument, and a neutral separator keeps the same document. An operator
 *   reads first, the parser skips a space before it, or a name or a bracket at its start changes the term.
 * - `construct`: the document of a construct form does not come back, for example two forms have one kind.
 */
export type SyntaxFindingCode = "invalid" | "operator" | "grouping" | "longest-match" | "word" | "root" | "pattern" | "form" | "call" | "separator" | "construct";

/** One fault of a syntax profile: its name, its place in the profile and the reason (D140). */
export interface SyntaxFinding {
  /** The name of the fault. */
  readonly code: SyntaxFindingCode;
  /** The keys from the root of the profile to the entry, for example `["operators", 3]`. A default list has keys too. */
  readonly place: readonly Key[];
  /** The rule that the entry breaks, and the text that shows it. */
  readonly reason: string;
}

/** The state of one check: the profile, its compiled form, a leaf document and the two functions that record a fault. */
interface ProfileCheck {
  readonly profile: SyntaxProfile;
  readonly syn: Compiled;
  readonly leaf: Json;
  /** This function adds a finding. A pattern that reads the start of `text` takes the code and the place. */
  readonly report: (code: SyntaxFindingCode, place: readonly Key[], text: string, reason: string) => void;
  /** This function reports a document that breaks the law, and it tells if the law holds. `start` stands for a refused text. */
  readonly keeps: (code: SyntaxFindingCode, place: readonly Key[], rule: string, doc: Json, start?: string) => boolean;
}

/** This function tells how a document breaks SYNTAX.ROUNDTRIP. It gives `undefined` when its normal form comes back. */
function lawBreak(profile: SyntaxProfile, doc: Json): { readonly text: string | undefined; readonly why: string } | undefined {
  const printed = print(profile, doc);
  if (!printed.ok) return { text: undefined, why: printed.error.reason };
  const text = printed.value;
  const back = parse(profile, text);
  if (back.ok) return docEquals(back.doc, normalForm(profile, doc)) ? undefined : { text, why: `The text ${text} reads as ${JSON.stringify(back.doc)}.` };
  return { text, why: `The text ${text} gives the issue: ${back.issues[0]?.message ?? ""}` };
}

/** This function gives the index of the first pattern that `parse` uses at the start of a text, or `-1`. */
function patternAt(syn: Compiled, text: string): number {
  return syn.patterns.findIndex(({ sticky }) => {
    sticky.lastIndex = 0;
    const match = sticky.exec(text)?.[0];
    return match !== undefined && match !== "" && !syn.more.test(String.fromCodePoint(text.codePointAt(match.length) ?? 0x20));
  });
}

/** This function gives each small document of an operator with `term` in one term. A `flat` operator also has three terms. */
function operatorDocs(op: Op, term: Json, leaf: Json): readonly Json[] {
  if (op.fixity !== "infix") return [opDoc(op, [term])];
  const pairs = [[term, leaf], [leaf, term]];
  return (op.assoc === "flat" ? [...pairs, [term, leaf, leaf], [leaf, term, leaf]] : pairs).map((terms) => opDoc(op, terms));
}

/** This function gives the longer symbol that reads two postfix operators without a space, or `undefined`. */
function gluedSymbol(syn: Compiled, outer: Op, inner: Op): string | undefined {
  if (outer.word || inner.word || outer.fixity !== "postfix" || inner.fixity !== "postfix") return undefined;
  const glued = inner.symbol + outer.symbol;
  const read = syn.binarySymbols.find((symbol) => glued.startsWith(symbol));
  return read === inner.symbol ? undefined : read;
}

/**
 * This function examines the operators that `print` does not write, because an earlier operator has their kind. No
 * document of the other probes has their symbol, thus each probe here is a text with the document that it must give.
 */
function checkSpellings(ops: readonly Op[], { profile, syn, leaf, report }: ProfileCheck): void {
  const name = print(profile, leaf);
  if (!name.ok) return;
  const a = name.value;
  const reads = (code: SyntaxFindingCode, op: Op, text: string, doc: Json): void => {
    const back = parse(profile, text);
    if (back.ok && docEquals(back.doc, doc)) return;
    const why = back.ok ? `reads as ${JSON.stringify(back.doc)}` : `gives the issue: ${back.issues[0]?.message ?? ""}`;
    report(code, ["operators", ops.indexOf(op)], a, `The operator ${op.symbol} is a second symbol of its kind. The text ${text} ${why}.`);
  };
  const second = (op: Op): boolean => syn.byKind.get(op.kindKey)?.find((other) => other.fixity === op.fixity) !== op;
  for (const op of ops.filter(second)) {
    const text = op.fixity === "infix" ? `${a} ${op.symbol} ${a}` : op.fixity === "prefix" ? `${op.symbol} ${a}` : `${a} ${op.symbol}`;
    reads("operator", op, text, opDoc(op, op.fixity === "infix" ? [leaf, leaf] : [leaf]));
    for (const other of ops) {
      if (op.fixity !== "infix" || other.fixity !== "infix" || op.prec === other.prec || Math.min(op.prec, other.prec) < 0) continue;
      const [loose, tight] = op.prec < other.prec ? [op, other] : [other, op];
      const pair = opDoc(tight, [leaf, leaf]);
      reads("grouping", op, `${a} ${tight.symbol} ${a} ${loose.symbol} ${a}`, opDoc(loose, [pair, leaf]));
      reads("grouping", op, `${a} ${loose.symbol} ${a} ${tight.symbol} ${a}`, opDoc(loose, [leaf, pair]));
    }
  }
}

function checkOperators(check: ProfileCheck): void {
  const { profile, syn, leaf, keeps } = check;
  const ops = (profile.operators ?? []).map((given) => (given.fixity === "prefix" ? syn.prefix : syn.binary).get(given.symbol) as Op);
  const sound = ops.filter((op, index) => operatorDocs(op, leaf, leaf).every((doc) => keeps("operator", ["operators", index], `The operator ${op.symbol} does not come back.`, doc)));
  for (const outer of sound) {
    const place = ["operators", ops.indexOf(outer)];
    for (const inner of sound) {
      const glued = gluedSymbol(syn, outer, inner);
      const code = glued === undefined ? "grouping" : "longest-match";
      const rule = glued === undefined ? `The operator ${outer.symbol} with ${inner.symbol} in a term loses the tree.` : `The symbol ${glued} reads the postfix operators ${inner.symbol} and ${outer.symbol}.`;
      for (const term of operatorDocs(inner, leaf, leaf)) for (const doc of operatorDocs(outer, term, leaf)) keeps(code, place, rule, doc);
    }
  }
  checkSpellings(ops, check);
}

function checkLiterals({ profile, syn, report }: ProfileCheck): void {
  for (const [word, value] of syn.words) {
    const back = parse(profile, word);
    if (!back.ok || !docEquals(back.doc, envelop(syn, literalDoc(value)))) report("word", ["literals", "words", word], word, `The word ${word} does not read as its value.`);
  }
  const numbers = syn.decimal === undefined ? [0, -1].map((value) => literalShape(syn, value)) : ["0", "-1"].map((value) => decimalShape(syn, value));
  for (const shape of [...numbers, literalShape(syn, "a")]) {
    if (shape.tag === "text" && patternAt(syn, shape.text) >= 0) report("pattern", [], shape.text, `The literal ${shape.text} reads as a reference.`);
  }
}

function checkRoots({ profile, syn, keeps }: ProfileCheck): void {
  (profile.refs?.roots ?? DEFAULT_ROOTS).forEach((root, index) => {
    for (const path of syn.fields ? [[root], [root, "x"]] : [[root]]) {
      keeps("root", ["refs", "roots", index], `The root ${root} does not come back.`, { type: "ref", value: path }, path.join("."));
    }
  });
}

/** This function gives a value that a call form writes: the fewest arguments, and at least one. `field` is one of them. */
function formValue(given: SyntaxForm, leaf: Json, field?: string): Json {
  const args = given.args ?? (given.fields === undefined ? "list" : "fields");
  const least = Math.max(given.min ?? given.fields?.length ?? 0, 1);
  if (args === "literal") return 1;
  if (args === "list") return Array.from({ length: least }, () => leaf);
  const fields = given.fields ?? ["x"];
  const keys = args === "named" || args === "pairs" ? [field ?? (fields[0] as string)] : fields.slice(0, Math.max(least, field === undefined ? 0 : fields.indexOf(field) + 1));
  return Object.fromEntries(keys.map((key) => [key, leaf]));
}

function checkCalls({ profile, syn, leaf, keeps }: ProfileCheck): void {
  const calls = profile.calls ?? {};
  (calls.forms ?? []).forEach((form, index) => {
    const place = ["calls", "forms", index];
    const type = typeOfKind(form.kind).type;
    keeps("form", place, `The form ${form.name} does not come back.`, { type, value: formValue(form, leaf) });
    // A field of data gets a list and a record, because a later form of the same name can read the field as a document.
    // It also gets a record construct, which has the text of a record of data without parentheses.
    const { record } = syn.constructs;
    const made: Json | undefined = record === undefined ? undefined : { type: record, value: { x: leaf } };
    const items: readonly Json[] = made === undefined ? [[leaf], { k: leaf }] : [[leaf], { k: leaf }, made, [made], { k: made }];
    for (const field of form.data ?? []) {
      for (const item of items) {
        const value = { ...(formValue(form, leaf, field) as Readonly<Record<string, Json>>), [field]: item };
        keeps("form", place, `The field ${field} of the form ${form.name} loses a document in its data.`, { type, value });
      }
    }
  });
  // The dotted text of a call name needs the field steps. A profile with `ops: true` and no field steps has no dotted call.
  if (syn.ops === true && syn.fields && syn.callStep === undefined) keeps("call", ["calls", "ops"], "A call name with a dot does not come back.", { type: ["ops", "m", "p"], value: [leaf] });
  if (typeof calls.ops === "boolean" || calls.ops === undefined) return;
  calls.ops.forEach((name, index) => {
    keeps("call", ["calls", "ops", index], `The call ${name} does not come back.`, { type: ["ops", ...name.split(".")], value: [leaf] });
  });
}

/** This function writes two terms with the separator. It blames the separator only when a neutral separator keeps the document. */
function checkSeparator({ profile, syn, leaf, report }: ProfileCheck): void {
  if (syn.ops !== true && syn.ops.size === 0 && syn.forms.size === 0 && syn.constructKinds.size === 0) return;
  const open: SyntaxProfile = { ...profile, calls: { ...profile.calls, ops: true } };
  const neutral: SyntaxProfile = { ...profile, calls: { ...open.calls, separator: "\u0001" } };
  const postfix = [...syn.binary.values()].filter((op) => op.fixity === "postfix").map((op) => opDoc(op, [leaf]));
  const terms: Json[] = [leaf, { type: "ref", value: [syn.bare, "b c"] }, "a", 1, ...postfix];
  const docs = terms.map((term): Json => ({ type: ["ops", "probe__"], value: [term, leaf] }));
  const entries = { x: leaf, y: leaf };
  const { record, let: bind } = syn.constructs;
  if (record !== undefined) docs.push({ type: record, value: entries });
  if (bind !== undefined) docs.push({ type: bind, value: { bind: entries, body: leaf } });
  for (const doc of docs) {
    const broken = lawBreak(neutral, doc) === undefined ? lawBreak(open, doc) : undefined;
    if (broken !== undefined) report("separator", ["calls", "separator"], "", `The separator "${syn.separator}" does not end an argument. ${broken.why}`);
  }
}

function checkConstructs({ syn, leaf, keeps }: ProfileCheck): void {
  const entries = { x: leaf };
  const values: Readonly<Record<keyof SyntaxConstructs, Json>> = { record: entries, let: { bind: entries, body: leaf }, fn: { params: ["x"], body: leaf }, call: { fn: leaf, args: [leaf] } };
  for (const name of CONSTRUCTS) {
    const type = syn.constructs[name];
    if (type !== undefined) keeps("construct", ["constructs", name], `The form ${name} does not come back.`, { type, value: values[name] });
  }
}

/**
 * This function finds the faults of a syntax profile before a host uses it (SYNTAX.PROFILE-CHECK, D140). A fault is a
 * document of an entry that breaks `parse(print(doc))`, or a text of an entry that reads another way. The function
 * writes and reads one small document for each entry, for each pair of operators and for each root. Thus an empty list
 * tells that these small documents come back. It does not prove the law for each document. `parse` and `print` do not
 * call this function, thus it adds no cost to them.
 *
 * @param profile - The syntax profile.
 * @returns At most one finding for each code and place, in the order of the operators, the literals, the references, the calls and the constructs.
 * @throws An error of a `read` or a `write` function of a pattern.
 */
export function checkSyntax(profile: SyntaxProfile): readonly SyntaxFinding[] {
  // A small `maxDepth` is a limit that the host chose, not a fault, thus each probe has the default limit.
  const open: SyntaxProfile = { ...profile, maxDepth: 256 };
  let syn: Compiled;
  try {
    syn = compileProfile(open);
  } catch (error) {
    if (error instanceof TypeError) return [{ code: "invalid", place: [], reason: error.message }];
    throw error;
  }
  const found = new Map<string, SyntaxFinding>();
  const report: ProfileCheck["report"] = (code, place, text, reason) => {
    const index = patternAt(syn, text);
    const finding: SyntaxFinding = index < 0 ? { code, place, reason } : { code: "pattern", place: ["refs", "patterns", index], reason: `The pattern reads the start of the text ${text}. ${reason}` };
    const key = JSON.stringify([finding.code, finding.place]);
    if (!found.has(key)) found.set(key, finding);
  };
  const keeps: ProfileCheck["keeps"] = (code, place, rule, doc, start = "") => {
    const broken = lawBreak(open, doc);
    if (broken !== undefined) report(code, place, broken.text ?? start, `${rule} ${broken.why}`);
    return broken === undefined;
  };
  const check: ProfileCheck = { profile: open, syn, leaf: { type: "ref", value: [syn.bare, "a"] }, report, keeps };
  checkOperators(check);
  checkLiterals(check);
  checkRoots(check);
  checkCalls(check);
  checkSeparator(check);
  checkConstructs(check);
  return [...found.values()];
}
