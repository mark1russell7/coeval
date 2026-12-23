import { describe, expect, it } from "vitest";
import { fnv1a32 } from "@mark1russell7/rigor-generators";
import { corpus, DEFAULT_RUN, scaled, seedAt } from "./corpus.test-support.ts";
import {
  type Json,
  type Random,
  type SyntaxForm,
  type SyntaxIssue,
  type SyntaxProfile,
  STD_CAPS,
  STD_MACHINE,
  STD_SYNTAX,
  STD_WORLD,
  WORLD_SYNTAX,
  type WorldEntry,
  MAX_SYNTAX_ISSUES,
  check,
  checkSyntax,
  docEquals,
  context,
  evaluate,
  formulaMachine,
  isAlias,
  isKind,
  isNamespace,
  makeContext,
  mergeMachines,
  normalForm,
  ok,
  parse,
  prepare,
  print,
  random,
  syntaxFormat,
} from "./index.ts";
import { overflowCount } from "./errors.ts";

const ref = (...path: Json[]): Json => ({ type: "ref", value: path });
const op = (name: string, ...args: Json[]): Json => ({ type: ["ops", ...name.split(".")], value: args });
const x = ref("names", "x");
const y = ref("names", "y");
const z = ref("names", "z");

function doc(profile: SyntaxProfile, text: string): Json {
  const result = parse(profile, text);
  if (!result.ok) throw new Error(`${text}: ${JSON.stringify(result.issues)}`);
  return result.doc;
}

function text(profile: SyntaxProfile, value: unknown): string {
  const result = print(profile, value);
  if (!result.ok) throw new Error(`${JSON.stringify(value)}: ${result.error.reason}`);
  return result.value;
}

function issue(profile: SyntaxProfile, source: string): unknown {
  const result = parse(profile, source);
  return result.ok ? result.doc : result.issues[0];
}

function issues(profile: SyntaxProfile, source: string): (readonly [number, string])[] {
  const result = parse(profile, source);
  return result.ok ? [] : result.issues.map((each) => [each.offset, each.message] as const);
}

/** A spreadsheet-like profile: A1 references, `&`, `^`, `<>`, a postfix `%` and `IF`. */
const SHEET: SyntaxProfile = {
  operators: [
    { symbol: "=", fixity: "infix", prec: 1, kind: "ops.eq" },
    { symbol: "<>", fixity: "infix", prec: 1, kind: "ops.ne" },
    { symbol: "<", fixity: "infix", prec: 1, kind: "ops.lt" },
    { symbol: "<=", fixity: "infix", prec: 1, kind: "ops.le" },
    { symbol: ">", fixity: "infix", prec: 1, kind: "ops.gt" },
    { symbol: ">=", fixity: "infix", prec: 1, kind: "ops.ge" },
    { symbol: "&", fixity: "infix", prec: 2, kind: "ops.concat" },
    { symbol: "+", fixity: "infix", prec: 3, kind: "ops.add" },
    { symbol: "-", fixity: "infix", prec: 3, kind: "ops.sub" },
    { symbol: "*", fixity: "infix", prec: 4, kind: "ops.mul" },
    { symbol: "/", fixity: "infix", prec: 4, kind: "ops.div" },
    { symbol: "^", fixity: "infix", prec: 5, kind: "ops.pow" },
    { symbol: "%", fixity: "postfix", prec: 6, kind: "ops.percent" },
    { symbol: "-", fixity: "prefix", prec: 7, kind: "ops.neg" },
    { symbol: ":", fixity: "infix", prec: 8, kind: "ops.range" },
  ],
  literals: { strings: { escape: "double" }, words: { TRUE: true, FALSE: false } },
  refs: {
    roots: [],
    fields: false,
    patterns: [
      {
        pattern: /\$?[A-Z]{1,3}\$?[0-9]+/,
        read: (cell) => ["world", cell],
        write: (path) => (path.length === 2 && path[0] === "world" && typeof path[1] === "string" && /^\$?[A-Z]{1,3}\$?[0-9]+$/.test(path[1]) ? path[1] : undefined),
      },
    ],
  },
  calls: { forms: [{ name: "IF", kind: "if", fields: ["test", "then", "else"], min: 2 }] },
};

/** An algebra-like profile: numbers, named knobs in `world`, four operators and only `min`, `max` and `floor`. */
const ALGEBRA: SyntaxProfile = {
  operators: [
    { symbol: "+", fixity: "infix", prec: 1, kind: "ops.add" },
    { symbol: "-", fixity: "infix", prec: 1, kind: "ops.sub" },
    { symbol: "*", fixity: "infix", prec: 2, kind: "ops.mul" },
    { symbol: "/", fixity: "infix", prec: 2, kind: "ops.div" },
    { symbol: "-", fixity: "prefix", prec: 3, kind: "ops.neg" },
  ],
  literals: { strings: false, words: {} },
  refs: { bare: "world", roots: [], fields: false },
  calls: { ops: ["min", "max", "floor"] },
};

/** The standard profile with two call forms under a path (K161): `math.product` with a list and `geo.point` with fields. */
const PATHS: SyntaxProfile = {
  ...STD_SYNTAX,
  calls: {
    forms: [
      ...(STD_SYNTAX.calls?.forms ?? []),
      { name: "math.product", kind: "math.product" },
      { name: "geo.point", kind: "geo.point", fields: ["x", "y"], min: 1 },
    ],
  },
};

/**
 * The standard profile with the forms of D63: the data envelopes `text`, `number` and `bool` with one literal, the
 * record kind `panel` with its fields, the construct `record` with each key, and the step `nearest`.
 */
const RECORDS: SyntaxProfile = {
  ...STD_SYNTAX,
  calls: {
    forms: [
      ...(STD_SYNTAX.calls?.forms ?? []),
      { name: "text", kind: "text", args: "literal" },
      { name: "number", kind: "number", args: "literal" },
      { name: "bool", kind: "bool", args: "literal" },
      { name: "panel", kind: "panel", args: "named", fields: ["width", "height", "children"] },
      { name: "record", kind: "record", args: "named" },
      { name: "nearest", kind: "nearest", args: "named", fields: ["type", "follow", "self"] },
    ],
  },
};

const NUMBERS: Readonly<Record<string, Json>> = {
  nan: { type: ["ext", "number"], value: "NaN" },
  inf: { type: ["ext", "number"], value: "Infinity" },
  ninf: { type: ["ext", "number"], value: "-Infinity" },
  nzero: { type: ["ext", "number"], value: "-0" },
};

describe("the syntax kit", () => {
  it("[SYNTAX.CALL-DOTTED] without field steps, print gives no dotted call, and a plain call still comes back", () => {
    const profile: SyntaxProfile = { refs: { fields: false } };
    const doc = (...keys: readonly string[]): Json => ({ type: ["ops", ...keys], value: [1] });
    expect(print(profile, doc("m", "p"))).toMatchObject({ ok: false, error: { code: "#VALUE!", place: [], reason: "This syntax has no text for the kind ops.m.p." } });
    expect(print({ refs: { fields: false }, calls: { ops: ["m.p"] } }, doc("m", "p"))).toMatchObject({ ok: false, error: { code: "#VALUE!", place: [], reason: "This syntax has no text for the kind ops.m.p." } });
    expect(parse(profile, "m.p(1)")).toMatchObject({ ok: false, issues: [{ offset: 1, length: 1, message: "The text continues after the expression." }] });
    expect(print(profile, doc("m"))).toEqual({ ok: true, value: "m(1)" });
    expect(parse(profile, "m(1)")).toEqual({ ok: true, doc: doc("m") });
    expect(print({}, doc("m", "p"))).toEqual({ ok: true, value: "m.p(1)" });
    expect(parse({}, "m.p(1)")).toEqual({ ok: true, doc: doc("m", "p") });
  });

  it("[SYNTAX.PARSE] parse reads a text of the standard profile into the documents of the formula kit", () => {
    expect(doc(STD_SYNTAX, "1 + 2 * 3")).toEqual(op("add", 1, op("mul", 2, 3)));
    expect(doc(STD_SYNTAX, "x - y - z")).toEqual(op("sub", op("sub", x, y), z));
    expect(doc(STD_SYNTAX, "x ^ y ^ z")).toEqual(op("pow", x, op("pow", y, z)));
    expect(doc(STD_SYNTAX, "x and y and z or not x")).toEqual({ type: "or", value: [{ type: "and", value: [x, y, z] }, op("not", x)] });
    expect(doc(STD_SYNTAX, "-x ^ 2")).toEqual(op("neg", op("pow", x, 2)));
    expect(doc(STD_SYNTAX, "x - -1")).toEqual(op("sub", x, -1));
    expect(doc(STD_SYNTAX, "(x + y) * z")).toEqual(op("mul", op("add", x, y), z));
    expect(doc(STD_SYNTAX, "self.price.0 + world.rate + `self` + `a b`")).toEqual(
      op("add", op("add", op("add", ref("self", "price", 0), ref("world", "rate")), ref("names", "self")), ref("names", "a b")),
    );
    expect(doc(STD_SYNTAX, 'if(x > 1, "big\\n", list(true, null))')).toEqual({ type: "if", value: { test: op("gt", x, 1), then: "big\n", else: { type: "list", value: [true, null] } } });
    expect(doc(STD_SYNTAX, "math.max(x, 2.5e3)")).toEqual(op("math.max", x, 2500));
    // A literal that is not JSON uses the standard extensions (D40).
    expect(doc(STD_SYNTAX, "list(NaN, -0, 1e999, undefined)")).toEqual({ type: "list", value: [NUMBERS["nan"] as Json, NUMBERS["nzero"] as Json, NUMBERS["inf"] as Json, { type: ["ext", "undefined"], value: null }] });
    const machine = formulaMachine({ ops: { add: (a: number, b: number) => a + b, mul: (a: number, b: number) => a * b, gt: (a: number, b: number) => a > b } });
    const value = (source: string, names: Record<string, unknown> = {}): unknown => prepare(machine, doc(STD_SYNTAX, source), { declaredType: "lit" }).evaluate(context({ names }));
    expect(value("1 + 2 * 3")).toEqual(ok(7));
    expect(value('if(x > 1, "big", "small")', { x: 3 })).toEqual(ok("big"));
  });

  it("[SYNTAX.SPAN] a bad text gives an issue with its offset, its length and a message, and parse does not throw", () => {
    expect(issue(STD_SYNTAX, "1 +")).toEqual({ offset: 3, length: 0, message: "A term is missing at the end of the text." });
    expect(issue(STD_SYNTAX, "")).toMatchObject({ offset: 0, length: 0 });
    expect(issue(STD_SYNTAX, "1 + #")).toEqual({ offset: 4, length: 1, message: 'The text "#" cannot start a term.' });
    expect(issue(STD_SYNTAX, "(1 + 2")).toMatchObject({ offset: 0, length: 1, message: "A closing parenthesis is missing." });
    expect(issue(STD_SYNTAX, 'x + "abc')).toMatchObject({ offset: 4, length: 4, message: "A closing quote is missing." });
    expect(issue(STD_SYNTAX, "x < y < z")).toMatchObject({ offset: 6, length: 1 });
    expect(issue(STD_SYNTAX, "x y")).toMatchObject({ offset: 2, length: 1, message: "The text continues after the expression." });
    expect(issue(STD_SYNTAX, "f(1,)")).toMatchObject({ offset: 4, length: 0, message: "A term is missing." });
    expect(issue(STD_SYNTAX, "if(x)")).toMatchObject({ offset: 0, length: 5, message: "The form if takes 2 to 3 arguments." });
    expect(issue(STD_SYNTAX, "x and and")).toMatchObject({ offset: 6, length: 3 });
    expect(issue(STD_SYNTAX, '"\\q"')).toMatchObject({ offset: 1, length: 2 });
    expect(issue(ALGEBRA, "gap + round(pad)")).toEqual({ offset: 6, length: 5, message: "This syntax has no function round." });
    expect(issue(ALGEBRA, '"a"')).toMatchObject({ offset: 0, length: 1 });
    expect(issue({ ...STD_SYNTAX, maxDepth: 3 }, "((((1))))")).toMatchObject({ message: "The text is deeper than 3 levels." });
  });

  it("[SYNTAX.SPAN] a span without its own length is the token at its offset, and it ends inside the text", () => {
    // Each of these spans went past the end of the text, had the length of another token, or cut a character in two.
    expect(issue(STD_SYNTAX, '"abc\\')).toEqual({ offset: 4, length: 1, message: "The escape \\ is not valid." });
    expect(issue(STD_SYNTAX, "{ab cde: 1}")).toMatchObject({ offset: 1, length: 2 });
    expect(issue(STD_SYNTAX, "{12: 1}")).toMatchObject({ offset: 1, length: 2 });
    expect(issue(STD_SYNTAX, "{a")).toMatchObject({ offset: 1, length: 1 });
    expect(issue(STD_SYNTAX, "{")).toMatchObject({ offset: 1, length: 0 });
    expect(issue(STD_SYNTAX, "let {a: 1}")).toMatchObject({ offset: 10, length: 0 });
    expect(issue(STD_SYNTAX, "1 + \u{1F600}")).toEqual({ offset: 4, length: 2, message: 'The text "\u{1F600}" cannot start a term.' });
    expect(issue(STD_SYNTAX, '"\\\u{1F600}"')).toMatchObject({ offset: 1, length: 3 });
    expect(issue({ ...STD_SYNTAX, literals: { numbers: false } }, "x + -12.5e3")).toMatchObject({ offset: 4, length: 7 });
  });

  it("[SYNTAX.SPAN] each span of a damaged or a cut text is inside the text", () => {
    const outside: string[] = [];
    let bad = 0;
    for (let index = 0; index < 400; index += 1) {
      for (const [name, gen] of [...Object.entries(GENERATORS), ["steps", { ...(GENERATORS["standard"] as Generator), profile: { ...STD_SYNTAX, refs: { index: "ops.at", filter: "ops.pluck" } } }] as const]) {
        const printed = print(gen.profile, generateDoc(gen, random(seedAt(1, index)), 0));
        if (!printed.ok) continue;
        const rng = random(seedAt(3, index * 11));
        for (const made of [printed.value.slice(0, rng.int(printed.value.length + 1)), `${printed.value.slice(0, rng.int(printed.value.length + 1))}\\`, damaged(rng, printed.value, 2), damaged(rng, `${printed.value}\u{1F600}`, 3)]) {
          const result = parse(gen.profile, made);
          if (result.ok) continue;
          bad += 1;
          if (result.issues.some((each) => each.offset < 0 || each.length < 0 || each.offset + each.length > made.length)) outside.push(`${name}: ${made} ${JSON.stringify(result.issues)}`);
        }
      }
    }
    expect(outside.slice(0, 3)).toEqual([]);
    expect(bad).toBeGreaterThan(1000);
  });

  it("[SYNTAX.DEPTH] maxDepth limits the depth of the document, also for a chain that nests to the left", () => {
    const steps: SyntaxProfile = { ...STD_SYNTAX, refs: { index: "ops.at", filter: "ops.pluck" }, operators: [...(STD_SYNTAX.operators ?? []), { symbol: "!", fixity: "postfix", prec: 9, kind: "ops.done" }] };
    const depth = (value: unknown): number => (Array.isArray(value) ? Math.max(0, ...value.map(depth)) : typeof value === "object" && value !== null ? ("type" in value ? 1 : 0) + Math.max(0, ...Object.entries(value).map(([key, part]) => (key === "type" ? 0 : depth(part)))) : 0);
    // Each text has a chain of n steps after x, thus the document has n + 1 levels.
    const chains: Readonly<Record<string, (n: number) => string>> = {
      infix: (n) => `x${" - x".repeat(n)}`,
      postfix: (n) => `x${"!".repeat(n)}`,
      index: (n) => `x${"[y]".repeat(n)}`,
      name: (n) => `x[y]${".a".repeat(n - 1)}`,
      right: (n) => `x${" ^ x".repeat(n)}`,
      prefix: (n) => `${"- ".repeat(n)}x`,
      nested: (n) => `x - y[${"- ".repeat(n - 2)}x]`,
      left: (n) => `${"- ".repeat(n - 1)}x - x`,
    };
    for (const [name, chain] of Object.entries(chains)) {
      const profile = { ...steps, maxDepth: 9 };
      const fits = doc(profile, chain(8));
      expect(depth(fits), name).toBe(9);
      expect(issue(profile, chain(9)), name).toMatchObject({ message: "The text is deeper than 9 levels." });
    }
    // The group of the first call is one level more, because each pair of parentheses counts.
    expect(depth(doc({ ...steps, maxDepth: 9 }, `(x)${"(y)".repeat(7)}`))).toBe(8);
    expect(issue({ ...steps, maxDepth: 9 }, `(x)${"(y)".repeat(8)}`)).toEqual({ offset: 24, length: 1, message: "The text is deeper than 9 levels." });
    // A sibling does not add its levels, and a flat chain is one level.
    expect(depth(doc({ ...steps, maxDepth: 5 }, "(x - x) + (x - x) + (x - x)"))).toBe(4);
    expect(depth(doc({ ...steps, maxDepth: 2 }, `x${" and x".repeat(500)}`))).toBe(2);
    expect(issue({ ...STD_SYNTAX, maxDepth: 3 }, "x - x - x - x")).toEqual({ offset: 10, length: 1, message: "The text is deeper than 3 levels." });
    // The default limit stays under the limit of the kernel, thus a text that parses does not give #DEPTH! at check.
    const text = (n: number): string => `1${" - 1".repeat(n)}`;
    expect(check(formulaMachine({ ops: { sub: (a: number, b: number) => a - b } }), doc(STD_SYNTAX, text(255)), {})).toEqual([]);
    expect(issue(STD_SYNTAX, text(256))).toMatchObject({ message: "The text is deeper than 256 levels." });
  });

  it("[SYNTAX.SPELLINGS] two symbols of one flat kind with two precedences do not make one chain", () => {
    const profile: SyntaxProfile = { operators: [{ symbol: "&&", fixity: "infix", prec: 5, assoc: "flat", kind: "and" }, { symbol: "and", fixity: "infix", prec: 1, assoc: "flat", kind: "and" }, { symbol: "+", fixity: "infix", prec: 3, kind: "ops.add" }] };
    const and = (...value: Json[]): Json => ({ type: "and", value });
    expect(doc(profile, "x && y and z + x")).toEqual(and(and(x, y), op("add", z, x)));
    expect(doc(profile, "x and y && z and x")).toEqual(and(x, and(y, z), x));
    const same: SyntaxProfile = { operators: (profile.operators ?? []).map((each) => (each.kind === "and" ? { ...each, prec: 1 } : each)) };
    expect(doc(same, "x && y and z")).toEqual(and(x, y, z));
  });

  it("[SYNTAX.DEPTH-OVERFLOW] a text or a document too deep for the stack of the host gives an issue or #DEPTH!, and the kernel counts each overflow", () => {
    // No limit of the profile stops the parse first. The depth is far more than each stack of the host holds.
    const depth = 200_000;
    const open = { ...STD_SYNTAX, maxDepth: Number.POSITIVE_INFINITY };
    const before = overflowCount();
    expect(issue(open, `${"(".repeat(depth)}1${")".repeat(depth)}`)).toMatchObject({ message: "The text is too deep for the stack of the host." });
    let nested: Json = 1;
    for (let index = 0; index < depth; index += 1) nested = op("neg", nested);
    expect(print(open, nested)).toMatchObject({ ok: false, error: { code: "#DEPTH!" } });
    // A cache compares two counts, thus it keeps no result that depends on the depth of the stack (DURABLE.OVERFLOW).
    expect(overflowCount() - before).toBe(2);
  });

  it("[SYNTAX.PRINT] print writes the fewest parentheses that keep the tree, and the verb format uses it by default", () => {
    expect(text(STD_SYNTAX, op("mul", op("add", x, 1), op("add", y, 2)))).toBe("(x + 1) * (y + 2)");
    expect(text(STD_SYNTAX, op("sub", x, op("sub", y, z)))).toBe("x - (y - z)");
    expect(text(STD_SYNTAX, op("pow", op("pow", x, y), z))).toBe("(x ^ y) ^ z");
    expect(text(STD_SYNTAX, { type: "and", value: [{ type: "and", value: [x, y] }, z] })).toBe("(x and y) and z");
    expect(text(STD_SYNTAX, op("neg", 1))).toBe("-(1)");
    expect(text(STD_SYNTAX, op("neg", -1))).toBe("- -1");
    expect(text(STD_SYNTAX, op("add", 1, 2, 3))).toBe("add(1, 2, 3)");
    expect(text(STD_SYNTAX, ref("names", "true", "a b"))).toBe("`true`.`a b`");
    expect(text(STD_SYNTAX, { type: "if", value: { test: true, then: "a\"b" } })).toBe('if(true, "a\\"b")');
    // A document without a text form gives #VALUE! at its place.
    expect(print(STD_SYNTAX, op("add", 1, { type: "mine", value: 1 }))).toMatchObject({ ok: false, error: { code: "#VALUE!", place: [1] } });
    expect(print(STD_SYNTAX, [1, 2])).toMatchObject({ ok: false, error: { code: "#VALUE!" } });
    expect(print(ALGEBRA, true)).toMatchObject({ ok: false, error: { code: "#VALUE!" } });
    // The verb format (D23): a merge adds it, and a part with its own entry gives its own text.
    const machine = mergeMachines(formulaMachine({}), syntaxFormat(STD_SYNTAX), { evaluators: { "mine.format": () => ok("MINE") } });
    const format = (value: unknown): unknown => prepare(machine, value, { declaredType: "lit", verb: "format" }).evaluate();
    const program = op("mul", op("add", x, 1), { type: "if", value: { test: op("not", y), then: NUMBERS["nan"] as Json, else: "z" } });
    expect(format(program)).toEqual(print(STD_SYNTAX, program));
    expect(format(program)).toEqual(ok('(x + 1) * if(not y, NaN, "z")'));
    expect(format(op("add", 1, { type: ["ops", "mul"], value: [2, 3], own: { format: "mine.format" } }))).toEqual(ok("1 + MINE"));
    expect(prepare(machine, op("mul", op("add", 1, 2), 3), { declaredType: "lit" }).evaluate()).toMatchObject({ ok: false, error: { code: "#NAME?" } });
  });

  it("[SYNTAX.PROFILE] a profile describes other languages: a spreadsheet-like syntax and an algebra-like syntax", () => {
    expect(doc(SHEET, 'SUM(A1:B2) & "x""y" <> $C$3^2%')).toEqual(
      op("ne", op("concat", op("SUM", op("range", ref("world", "A1"), ref("world", "B2"))), 'x"y'), op("pow", ref("world", "$C$3"), op("percent", 2))),
    );
    expect(doc(SHEET, "IF(rate > 1, TRUE, -A1)")).toEqual({ type: "if", value: { test: op("gt", ref("names", "rate"), 1), then: true, else: op("neg", ref("world", "A1")) } });
    expect(text(SHEET, op("add", ref("names", "A1"), ref("world", "B7")))).toBe("`A1` + B7");
    expect(text(SHEET, op("percent", op("neg", 2)))).toBe("-(2)%");
    expect(doc(ALGEBRA, "max(gap, floor(width / 3)) - -pad")).toEqual(
      op("sub", op("max", ref("world", "gap"), op("floor", op("div", ref("world", "width"), 3))), op("neg", ref("world", "pad"))),
    );
    expect(text(ALGEBRA, op("mul", op("add", ref("world", "a"), 1), op("min", 2, ref("world", "min"))))).toBe("(a + 1) * min(2, min)");
    expect(print(ALGEBRA, ref("world", "a", "b"))).toMatchObject({ ok: false, error: { code: "#VALUE!", place: [], reason: "This syntax has no field steps." } });
    // A profile that two readings can confuse throws when a function first uses it.
    expect(() => parse({ operators: [{ symbol: "!", fixity: "infix", prec: 1, kind: "a" }, { symbol: "!", fixity: "postfix", prec: 2, kind: "b" }] }, "1")).toThrow(TypeError);
    expect(() => parse({ operators: [{ symbol: "+", fixity: "infix", prec: 1, kind: "a" }, { symbol: "-", fixity: "infix", prec: 1, assoc: "right", kind: "b" }] }, "1")).toThrow(TypeError);
    expect(() => parse({ operators: [{ symbol: "a+", fixity: "infix", prec: 1, kind: "a" }] }, "1")).toThrow(TypeError);
  });

  it("[SYNTAX.HEADER] a profile with a bind symbol writes and reads the header name of a document", () => {
    const named = (value: Json, name: string): Json => ({ ...(value as Record<string, Json>), name });
    expect(doc(STD_SYNTAX, "total = 2 + 3")).toEqual(named(op("add", 2, 3), "total"));
    expect(doc(STD_SYNTAX, "list(a = x, b = 1, `a b` = -0)")).toEqual({
      type: "list",
      value: [named(x, "a"), { type: "lit", value: 1, name: "b" }, named(NUMBERS["nzero"] as Json, "a b")],
    });
    expect(doc(STD_SYNTAX, "(a = x) * 2")).toEqual(op("mul", named(x, "a"), 2));
    // A longer operator wins over the bind symbol, thus the texts of before read as before.
    expect(doc(STD_SYNTAX, "x == 1")).toEqual(op("eq", x, 1));
    expect(doc(SHEET, "rate = 1")).toEqual(op("eq", ref("names", "rate"), 1));
    // The printer writes the name before the document, with parentheses in the term of an operator.
    expect(text(STD_SYNTAX, named(op("add", 2, 3), "total"))).toBe("total = 2 + 3");
    expect(text(STD_SYNTAX, op("mul", named(op("add", x, 1), "a"), 2))).toBe("(a = x + 1) * 2");
    expect(text(STD_SYNTAX, op("neg", named(x, "if")))).toBe("-(if = x)");
    expect(text(STD_SYNTAX, { type: "list", value: [{ type: "lit", value: "s", name: "a b" }] })).toBe('list(`a b` = "s")');
    for (const source of ["total = 2 + 3", "(a = x + 1) * 2", "-(if = x)", 'list(`a b` = "s", not = not y)', "if(c = x > 1, a = 1)"]) {
      expect(text(STD_SYNTAX, doc(STD_SYNTAX, source))).toBe(source);
    }
    // A document has one name.
    expect(issue(STD_SYNTAX, "a = (b = 1)")).toEqual({ offset: 4, length: 7, message: "The document already has the name b." });
    expect(issue(STD_SYNTAX, "a = b = 1")).toMatchObject({ offset: 6, message: "The text continues after the expression." });
    // Without a bind symbol, a name has no text. The own entries have no text in each profile.
    expect(print(SHEET, named(op("add", 1, 2), "a"))).toMatchObject({ ok: false, error: { code: "#VALUE!", reason: "This syntax has no text for the name of a document." } });
    expect(print(STD_SYNTAX, op("add", 1, { type: "lit", value: 2, own: { format: "mine" } }))).toMatchObject({
      ok: false,
      error: { code: "#VALUE!", reason: "This syntax has no text for the own entries of a document.", place: [1] },
    });
    expect(issue({ ...STD_SYNTAX, header: {} }, "a = 1")).toMatchObject({ offset: 2, message: "The text continues after the expression." });
    // A bind symbol that an operator can read throws.
    expect(() => parse({ ...SHEET, header: { bind: "=" } }, "1")).toThrow(TypeError);
    expect(() => parse({ ...SHEET, header: { bind: ":=" } }, "1")).toThrow(TypeError);
    expect(() => parse({ ...SHEET, header: { bind: "<-" } }, "1")).toThrow(TypeError);
    expect(() => parse({ ...STD_SYNTAX, header: { bind: "as" } }, "1")).toThrow(TypeError);
    expect(doc({ ...SHEET, header: { bind: "~" } }, "rate ~ A1 <= 2")).toEqual(named(op("le", ref("world", "A1"), 2), "rate"));
    // The verb format writes the name, and a step with a name evaluates.
    const machine = mergeMachines(formulaMachine({ ops: { add: (a: number, b: number) => a + b } }), syntaxFormat(STD_SYNTAX));
    expect(prepare(machine, named(op("add", 1, x), "y"), { declaredType: "lit", verb: "format" }).evaluate()).toEqual(ok("y = 1 + x"));
    expect(prepare(machine, doc(STD_SYNTAX, "y = 1 + 2"), { declaredType: "lit" }).evaluate()).toEqual(ok(3));
  });

  it("[SYNTAX.FORM-PATH] a call form under a path reads and writes its full name, and a reference with dots stays a reference", () => {
    expect(doc(PATHS, "math.product(6, 7)")).toEqual({ type: ["math", "product"], value: [6, 7] });
    expect(doc(PATHS, "geo . point(1, x)")).toEqual({ type: ["geo", "point"], value: { x: 1, y: x } });
    expect(doc(PATHS, "math.max(1)")).toEqual(op("math.max", 1));
    expect(doc(PATHS, "math.product + geo")).toEqual(op("add", ref("names", "math", "product"), ref("names", "geo")));
    expect(text(PATHS, { type: ["math", "product"], value: [6, op("add", 1, 2)] })).toBe("math.product(6, 1 + 2)");
    expect(text(PATHS, { type: ["geo", "point"], value: { x: 1 } })).toBe("geo.point(1)");
    // The form hides the operation of the same name, thus that operation has no text.
    expect(print(PATHS, op("math.product", 1))).toMatchObject({ ok: false, error: { code: "#VALUE!" } });
    expect(issue(PATHS, "math.`p q`(1)")).toEqual({ offset: 0, length: 10, message: "Each key of the name of a call is a plain name." });
    expect(issue(PATHS, "geo.point(1, 2, 3)")).toMatchObject({ offset: 0, message: "The form geo.point takes 1 to 2 arguments." });
    // A name that the parser cannot read as a path throws.
    const withForm = (profile: SyntaxProfile, name: string): SyntaxProfile => ({ ...profile, calls: { forms: [{ name, kind: "k" }] } });
    for (const name of ["math.0", "a..b", "a.", "not.x", "a b"]) expect(() => parse(withForm(STD_SYNTAX, name), "1"), name).toThrow(TypeError);
    expect(() => parse(withForm(ALGEBRA, "math.product"), "1")).toThrow(TypeError);
  });

  it("[SYNTAX.DATA] a form with the arguments literal writes and reads a data envelope with one literal", () => {
    expect(doc(RECORDS, 'if(x > 10, text("big"), list(number(-2.5), bool(false), text("")))')).toEqual({
      type: "if",
      value: { test: op("gt", x, 10), then: { type: "text", value: "big" }, else: { type: "list", value: [{ type: "number", value: -2.5 }, { type: "bool", value: false }, { type: "text", value: "" }] } },
    });
    expect(doc(RECORDS, "number((7))")).toEqual({ type: "number", value: 7 });
    expect(doc(RECORDS, "text(null)")).toEqual({ type: "text", value: null });
    expect(text(RECORDS, { type: "text", value: 'a"b' })).toBe('text("a\\"b")');
    expect(text(RECORDS, { type: "number", value: 1e21 })).toBe("number(1e+21)");
    expect(text(RECORDS, op("add", { type: "number", value: -3 }, 1))).toBe("number(-3) + 1");
    // The bare literal keeps its text, thus each text of before reads as before.
    expect(doc(RECORDS, '"big"')).toBe("big");
    // The argument is one literal that JSON writes: not a document, not two literals, not NaN or -0.
    for (const source of ["text(x)", "text()", 'text("a", "b")', "number(NaN)", "number(-0)", "text(a = 1)", "number(1 + 2)"]) {
      expect(issue(RECORDS, source), source).toMatchObject({ offset: 0, length: source.length, message: `The form ${source.slice(0, source.indexOf("("))} takes one literal that JSON writes.` });
    }
    // A value that is not such a literal has no text, and a profile without texts has no text for a text.
    for (const value of [{ a: 1 }, [1], Number.NaN, -0, op("add", 1, 2), undefined]) {
      expect(print(RECORDS, { type: "number", value }), String(value)).toMatchObject({ ok: false, error: { code: "#VALUE!", reason: "This syntax has no text for the kind number." } });
    }
    const noStrings: SyntaxProfile = { ...ALGEBRA, calls: { forms: [{ name: "text", kind: "text", args: "literal" }] } };
    expect(print(noStrings, { type: "text", value: "a" })).toMatchObject({ ok: false, error: { code: "#VALUE!", place: [], reason: "This syntax has no text for the kind text." } });
    expect(text(noStrings, { type: "text", value: 4 })).toBe("text(4)");
    // A literal form takes no fields and no min.
    expect(() => parse({ calls: { forms: [{ name: "t", kind: "t", args: "literal", fields: ["a"] }] } }, "1")).toThrow(TypeError);
    expect(() => parse({ calls: { forms: [{ name: "t", kind: "t", args: "literal", min: 1 }] } }, "1")).toThrow(TypeError);
    expect(() => parse({ calls: { forms: [{ name: "t", kind: "t", args: "fields" }] } }, "1")).toThrow(TypeError);
    expect(() => parse({ calls: { forms: [{ name: "t", kind: "t", args: "list", fields: ["a"] }] } }, "1")).toThrow(TypeError);
    expect(() => parse({ calls: { forms: [{ name: "t", kind: "t", args: "other" as "list" }] } }, "1")).toThrow(TypeError);
  });

  it("[SYNTAX.RECORD] a form with the arguments named writes and reads a record of parts with a key for each argument", () => {
    const tree: Json = {
      type: "panel",
      value: { width: 300, children: { type: "list", value: [{ type: "panel", value: { children: { type: "list", value: [] }, width: op("add", ref("self", "parent", "width"), -20) } }] } },
    };
    const source = "panel(width: 300, children: list(panel(children: list(), width: self.parent.width + -20)))";
    expect(doc(RECORDS, source)).toEqual(tree);
    expect(text(RECORDS, tree)).toBe(source);
    // The construct record permits each key. A key in backticks, a reserved word and __proto__ are keys.
    const fields: Record<string, Json> = { if: 1, "a b": x, "": { type: "text", value: "t" }, not: op("not", y) };
    Object.defineProperty(fields, "__proto__", { value: 2, enumerable: true, writable: true, configurable: true });
    const record: Json = { type: "record", value: fields };
    const written = 'record(if: 1, `a b`: x, ``: text("t"), not: not y, __proto__: 2)';
    expect(text(RECORDS, record)).toBe(written);
    const back = doc(RECORDS, written);
    expect(docEquals(back, record)).toBe(true);
    expect(Object.hasOwn((back as { value: object }).value, "__proto__")).toBe(true);
    expect(doc(RECORDS, "record()")).toEqual({ type: "record", value: {} });
    expect(doc(RECORDS, "record(a: b = 1, c : x + 1)")).toEqual({ type: "record", value: { a: { type: "lit", value: 1, name: "b" }, c: op("add", x, 1) } });
    // A key is a name and a ":". A form with fields permits only those keys, each one time.
    expect(issue(RECORDS, "panel(300)")).toEqual({ offset: 6, length: 3, message: 'Each argument of the form panel is a key, a ":" and a document.' });
    expect(issue(RECORDS, "panel(width 300)")).toEqual({ offset: 6, length: 5, message: 'Each argument of the form panel is a key, a ":" and a document.' });
    expect(issue(RECORDS, "panel(depth: 1)")).toEqual({ offset: 6, length: 5, message: "The form panel has no field depth." });
    expect(issue(RECORDS, "panel(width: 1, width: 2)")).toEqual({ offset: 16, length: 5, message: "The form panel has the field width two times." });
    expect(issue(RECORDS, "panel(width: 1")).toMatchObject({ offset: 5, length: 1, message: "A closing parenthesis is missing." });
    // A value that is not a record, or a record with another key, has no text.
    expect(print(RECORDS, { type: "panel", value: [1] })).toMatchObject({ ok: false, error: { reason: "This syntax has no text for the kind panel." } });
    expect(print(RECORDS, { type: "panel", value: { depth: 1 } })).toMatchObject({ ok: false, error: { reason: "This syntax has no text for the kind panel." } });
    expect(print(RECORDS, { type: "panel" })).toMatchObject({ ok: false, error: { code: "#VALUE!", place: [], reason: "This syntax has no text for a list or a record literal." } });
    expect(print(RECORDS, { type: "panel", value: { width: [1] } })).toMatchObject({ ok: false, error: { place: ["width"] } });
    // A named form takes no min. A profile with the operator ":" reads a named form, because each argument has a key.
    expect(() => parse({ calls: { forms: [{ name: "p", kind: "p", args: "named", min: 1 }] } }, "1")).toThrow(TypeError);
    const sheet: SyntaxProfile = { ...SHEET, calls: { forms: [{ name: "BOX", kind: "box", args: "named" }] } };
    expect(doc(sheet, "BOX(area: A1:B2)")).toEqual({ type: "box", value: { area: op("range", ref("world", "A1"), ref("world", "B2")) } });
    expect(doc(sheet, "SUM(a:b)")).toEqual(op("SUM", op("range", ref("names", "a"), ref("names", "b"))));
    // The verb format writes a named form, and each field gives its text through the ladder.
    const machine = mergeMachines(formulaMachine({}), syntaxFormat(RECORDS));
    expect(prepare(machine, { type: "record", value: { a: op("add", 1, x) } }, { declaredType: "lit", verb: "format" }).evaluate()).toEqual(ok("record(a: 1 + x)"));
  });

  it("[SYNTAX.STEP] a step of a path in parentheses is a document, and print writes a step document in parentheses", () => {
    const nearest: Json = { type: "nearest", value: { type: "panel" } };
    expect(doc(RECORDS, 'self.parent.(nearest(type: "panel")).width')).toEqual(ref("self", "parent", nearest, "width"));
    expect(text(RECORDS, ref("self", "parent", nearest, "width"))).toBe('self.parent.(nearest(type: "panel")).width');
    expect(doc(STD_SYNTAX, "x . (y + 1) . 0")).toEqual(ref("names", "x", op("add", y, 1), 0));
    expect(text(STD_SYNTAX, ref("names", "x", op("add", y, 1), 0))).toBe("x.(y + 1).0");
    expect(text(STD_SYNTAX, ref("world", { type: "lit", value: 1, name: "a" }))).toBe("world.(a = 1)");
    expect(doc(STD_SYNTAX, "world.(a = 1)")).toEqual(ref("world", { type: "lit", value: 1, name: "a" }));
    // A literal in parentheses is the plain step, thus print writes the plain step.
    expect(doc(STD_SYNTAX, 'x.(1).("a b")')).toEqual(ref("names", "x", 1, "a b"));
    // A path with a step document is not the name of a call, and the first key after a bare root is a name.
    expect(issue(STD_SYNTAX, "x.(y)(1)")).toEqual({ offset: 0, length: 5, message: "Each key of the name of a call is a plain name." });
    expect(print(STD_SYNTAX, ref("names", op("add", 1, 2)))).toMatchObject({ ok: false, error: { reason: "This syntax has no text for the path of the reference." } });
    expect(print(STD_SYNTAX, ref("self", { type: "let", value: {} }))).toMatchObject({ ok: false, error: { place: [1] } });
    expect(issue(STD_SYNTAX, "x.(y")).toMatchObject({ message: "A closing parenthesis is missing." });
  });

  it("[SYNTAX.WORLD] WORLD_SYNTAX gives a text for each kind of STD_WORLD, or the kind has a pinned reason", () => {
    const kinds = worldKinds(STD_WORLD.kinds, []);
    const written = new Set([...(WORLD_SYNTAX.operators ?? []).map((operator) => operator.kind), ...(WORLD_SYNTAX.calls?.forms ?? []).map((form) => form.kind)]);
    // Each operator and each form of the profile names a kind of the world.
    expect([...written].filter((kind) => !kinds.includes(kind))).toEqual([]);
    // Each kind has a text by an operator, a form or the reference syntax, or a reason in the pinned lists.
    expect(kinds.filter((kind) => !written.has(kind) && !Object.hasOwn(OTHER_TEXT, kind) && !Object.hasOwn(NO_TEXT, kind))).toEqual([]);
    for (const kind of [...Object.keys(OTHER_TEXT), ...Object.keys(NO_TEXT)]) {
      expect(kinds, kind).toContain(kind);
      expect(written.has(kind), kind).toBe(false);
    }
    expect(Object.keys(NO_TEXT)).toEqual([]);
    // The text of each kind reads to a document of that kind, and print writes the same text.
    expect(Object.keys(WORLD_TEXTS).sort()).toEqual(kinds.filter((kind) => !Object.hasOwn(NO_TEXT, kind)).sort());
    for (const [kind, source] of Object.entries(WORLD_TEXTS)) {
      const read = doc(WORLD_SYNTAX, source);
      const type = (read as { type?: unknown }).type;
      expect(Array.isArray(type) ? type.join(".") : type, source).toBe(kind);
      expect(text(WORLD_SYNTAX, read), kind).toBe(source);
    }
    expect(Object.isFrozen(WORLD_SYNTAX)).toBe(true);
  });

  it("[SYNTAX.WORLD] STD_MACHINE evaluates a text of WORLD_SYNTAX, and a host profile extends it with its forms", () => {
    const run = (source: string, names: Readonly<Record<string, Json>> = {}): unknown => evaluate(STD_MACHINE, doc(WORLD_SYNTAX, source), makeContext(names, STD_CAPS)).result;
    expect(run("seq(a = 1 + 2, b = a * 10, b)")).toEqual(ok(30));
    expect(run('if(size > 10, text("big"), log("small"))', { size: 12 })).toEqual(ok("big"));
    expect(run("math.sum(2, 3) * math.product(6, 7)")).toEqual(ok(210));
    // The profile of the formula kit is another language: it reads + as ops.add.
    expect(doc(STD_SYNTAX, "1 + 2")).toEqual(op("add", 1, 2));
    expect(doc(WORLD_SYNTAX, "1 + 2")).toEqual({ type: "add", value: [1, 2] });
    // The profile has no call of an operation, thus a name that no form has gives an issue.
    expect(issue(WORLD_SYNTAX, "max(1, 2)")).toMatchObject({ offset: 0 });
    // A host with one more kind spreads the profile and adds its form.
    const host: SyntaxProfile = {
      ...WORLD_SYNTAX,
      calls: { ...WORLD_SYNTAX.calls, forms: [...(WORLD_SYNTAX.calls?.forms ?? []), { name: "card", kind: "card", args: "named", fields: ["title"] }] },
    };
    expect(doc(host, 'card(title: text("a"))')).toEqual({ type: "card", value: { title: { type: "text", value: "a" } } });
    expect(doc(host, "2 + 3")).toEqual({ type: "add", value: [2, 3] });
    expect(parse(WORLD_SYNTAX, 'card(title: text("a"))')).toMatchObject({ ok: false, issues: [{ offset: 10, length: 1, message: "A \",\" or a closing parenthesis is missing." }] });
    expect(issue(host, "max(1, 2)")).toMatchObject({ offset: 0 });
  });

  it("[SYNTAX.DATA-FIELD] a field of data reads lists and records with documents in them, and print writes them back", () => {
    const run = (source: string): unknown => evaluate(STD_MACHINE, doc(WORLD_SYNTAX, source), makeContext({}, STD_CAPS)).result;
    const t = (value: string): Json => ({ type: "text", value });
    // A literal in a field of data stays its data, and each other text is a document.
    const source = 'handle(with: [{op: "log", do: list(payload, "b")}], body: log("a"))';
    expect(doc(WORLD_SYNTAX, source)).toEqual({
      type: "handle",
      value: { with: [{ op: "log", do: { type: "list", value: [ref("names", "payload"), t("b")] } }], body: { type: "log", value: ["a"] } },
    });
    expect(text(WORLD_SYNTAX, doc(WORLD_SYNTAX, source))).toBe(source);
    expect(run(source)).toEqual(ok(["a", "b"]));
    // A clause abort stops the body, and the clause return reads the result of the body.
    expect(run('handle(with: [{op: ["log"], abort: text("stop")}], body: seq(log("a"), 5))')).toEqual(ok("stop"));
    expect(run("handle(with: [], return: result * 2, body: 21)")).toEqual(ok(42));
    // A list and a record of data nest, and they can be empty.
    const nested: SyntaxProfile = { calls: { forms: [{ name: "f", kind: "f", fields: ["a"], data: ["a"] }] } };
    expect(doc(nested, "f([[1, {}], {k: [true, null], `a b`: add(x, 1)}, []])")).toEqual({
      type: "f",
      value: { a: [[1, {}], { k: [true, null], "a b": op("add", ref("names", "x"), 1) }, []] },
    });
    for (const each of ["f([[1, {}], {k: [true, null], `a b`: add(x, 1)}, []])", "f({})", 'f(["a", -2])', "f(x)"]) expect(text(nested, doc(nested, each)), each).toBe(each);
    // A record construct in data gets parentheses, because the bare braces are a record of data. So does an operator that starts with one.
    const both: SyntaxProfile = { ...STD_SYNTAX, calls: { forms: [{ name: "f", kind: "f", fields: ["a"], data: ["a"] }] } };
    const record: Json = { type: "record", value: { k: 1 } };
    for (const [a, each] of [[record, "f(({k: 1}))"], [{ k: 1 }, "f({k: 1})"], [[record, { k: record }], "f([({k: 1}), {k: ({k: 1})}])"], [op("add", record, 1), "f(({k: 1} + 1))"]] as const) {
      expect(text(both, { type: "f", value: { a } })).toBe(each);
      expect(doc(both, each)).toEqual({ type: "f", value: { a } });
    }
    // A record with the key type is a document, thus print writes it as a document.
    expect(print(nested, { type: "f", value: { a: [op("add", 1, 2)] } })).toEqual(ok("f([add(1, 2)])"));
    expect(issue(nested, 'f({type: "x"})')).toEqual({ offset: 3, length: 4, message: "A record of data has no key type, because the key type makes a document." });
    // A record with the key type that is not a document has no text, because the parser refuses its text.
    const typed = print(nested, { type: "f", value: { a: [{ type: "x", extra: 1 }] } });
    expect(typed).toMatchObject({ ok: false, error: { code: "#VALUE!" } });
    expect(print(WORLD_SYNTAX, { type: "handle", value: { with: [{ op: "log", do: Number.NaN }], body: t("a") } })).toMatchObject({ ok: false, error: { place: ["with", 0, "do"] } });
    // An issue names the bracket or the brace that is missing, and recovery reads past each bracket.
    expect(issue(nested, "f([1, 2)")).toMatchObject({ message: 'A "," or a closing bracket is missing.' });
    expect(issue(nested, "f({k: 1)")).toMatchObject({ message: 'A "," or a closing brace is missing.' });
    expect(issue(nested, "f([")).toMatchObject({ message: "A term is missing at the end of the text." });
    const many = parse(nested, "f([1 2, {k: 3 4}, 5])");
    expect(many.ok ? [] : many.issues.map((each) => each.offset)).toEqual([5, 14]);
    // A deep list of data stops at the depth of the profile.
    expect(issue({ ...nested, maxDepth: 8 }, `f(${"[".repeat(9)}${"]".repeat(9)})`)).toMatchObject({ message: "The text is deeper than 8 levels." });
    // A form with data needs fields, each name of data is a field, a field of data is not in wrap, and no operator starts with a bracket or a brace.
    const form = (more: Omit<SyntaxForm, "name" | "kind">): SyntaxProfile => ({ calls: { forms: [{ name: "f", kind: "f", ...more }] } });
    expect(() => parse(form({ data: ["a"] }), "1")).toThrow("takes data only with fields");
    expect(() => parse(form({ fields: ["a"], data: ["b"] }), "1")).toThrow("has no field b for its data");
    expect(() => parse(form({ fields: ["a"], data: ["a"], wrap: ["a"] }), "1")).toThrow("in wrap and in data");
    expect(() => parse(form({ fields: ["a"], data: ["a"], wrap: true }), "1")).toThrow("in wrap and in data");
    expect(() => parse({ ...nested, operators: [{ symbol: "[[", fixity: "prefix", prec: 1, kind: "g" }] }, "1")).toThrow("reads the text of a field of data");
    expect(() => parse({ ...nested, operators: [{ symbol: "}", fixity: "postfix", prec: 1, kind: "g" }] }, "1")).toThrow("reads the text of a field of data");
    expect(parse({ ...form({ fields: ["a"] }), operators: [{ symbol: "[[", fixity: "prefix", prec: 1, kind: "g" }] }, "[[1").ok).toBe(true);
    expect(checkSyntax(nested)).toEqual([]);
  });

  it("[SYNTAX.ENVELOPE] a literal in a place that takes a document gets its data envelope, and STD_MACHINE evaluates it", () => {
    const run = (source: string, names: Readonly<Record<string, Json>> = {}): unknown => evaluate(STD_MACHINE, doc(WORLD_SYNTAX, source), makeContext(names, STD_CAPS)).result;
    const n = (value: number): Json => ({ type: "number", value });
    const t = (value: string): Json => ({ type: "text", value });
    // K159: a part of list and a branch of if declare no type. Before D65, a bare literal there gave #PART?.
    expect(doc(WORLD_SYNTAX, "list(1, 2)")).toEqual({ type: "list", value: [n(1), n(2)] });
    expect(run("list(1, 2)")).toEqual(ok([1, 2]));
    expect(doc(WORLD_SYNTAX, 'if(size > 10, "big", "small")')).toEqual({ type: "if", value: { test: { type: "greater", value: [ref("names", "size"), 10] }, then: t("big"), else: t("small") } });
    expect(run('if(size > 10, "big", "small")', { size: 12 })).toEqual(ok("big"));
    expect(run('if(size > 10, "big", "small")', { size: 3 })).toEqual(ok("small"));
    // The whole text and the document after a header name take a document too.
    expect(doc(WORLD_SYNTAX, "42")).toEqual(n(42));
    expect(run("true")).toEqual(ok(true));
    expect(doc(WORLD_SYNTAX, "seq(a = 1, a)")).toEqual({ type: "seq", value: [{ type: "number", value: 1, name: "a" }, ref("names", "a")] });
    expect(run('seq(a = 1, b = "x", list(a, b))')).toEqual(ok([1, "x"]));
    expect(run("pure(1)")).toEqual(ok(1));
    // The key of write is data, and a part with a declared type keeps its bare literal.
    expect(doc(WORLD_SYNTAX, 'write("k", 1)')).toEqual({ type: "write", value: { key: "k", value: n(1) } });
    expect(doc(WORLD_SYNTAX, 'list(1 + 2, log("x"), panel(width: 3))')).toEqual({ type: "list", value: [{ type: "add", value: [1, 2] }, { type: "log", value: ["x"] }, { type: "panel", value: { width: 3 } }] });
    // A literal without an envelope kind stays bare, and a literal form reads the same document.
    expect(doc(WORLD_SYNTAX, "list(null)")).toEqual({ type: "list", value: [null] });
    expect(doc(WORLD_SYNTAX, "list(number(1), (2))")).toEqual(doc(WORLD_SYNTAX, "list(1, 2)"));
    expect(doc(WORLD_SYNTAX, "a = null")).toEqual({ type: "lit", value: null, name: "a" });
    // print writes the envelope as the bare literal there. A bare literal there has no text, because parse wraps it.
    expect(text(WORLD_SYNTAX, { type: "list", value: [n(1), t("a"), { type: "bool", value: false }, null] })).toBe('list(1, "a", false, null)');
    expect(text(WORLD_SYNTAX, { type: "list", value: [{ type: "number", value: "x" }] })).toBe('list(number("x"))');
    expect(text(WORLD_SYNTAX, { type: "add", value: [n(1), 2] })).toBe("number(1) + 2");
    expect(text(WORLD_SYNTAX, { type: "number", value: 1, name: "a" })).toBe("a = 1");
    const reason = "This syntax reads a literal in this place as its data envelope, thus a bare literal has no text here.";
    expect(print(WORLD_SYNTAX, { type: "list", value: [n(1), 2] })).toEqual({ ok: false, error: { code: "#VALUE!", reason, place: [1] } });
    expect(print(WORLD_SYNTAX, "big")).toMatchObject({ ok: false, error: { reason, place: [] } });
    expect(print(WORLD_SYNTAX, { type: "seq", value: [{ type: "lit", value: 1, name: "a" }] })).toMatchObject({ ok: false, error: { reason, place: [0] } });
    // The rule is opt-in: STD_SYNTAX has no envelopes, thus its documents stay the same.
    expect(doc(STD_SYNTAX, "list(1, 2)")).toEqual({ type: "list", value: [1, 2] });
    expect(text(STD_SYNTAX, { type: "list", value: [1, 2] })).toBe("list(1, 2)");
    // A wrap that does not fit its form throws.
    const bad = (calls: NonNullable<SyntaxProfile["calls"]>): (() => unknown) => () => parse({ calls }, "x");
    expect(bad({ forms: [{ name: "n", kind: "n", args: "literal", wrap: true }] })).toThrow(TypeError);
    expect(bad({ forms: [{ name: "l", kind: "l", wrap: ["a"] }] })).toThrow(TypeError);
    expect(bad({ forms: [{ name: "f", kind: "f", fields: ["a"], wrap: ["b"] }] })).toThrow(TypeError);
  });

  it("[SYNTAX.FEW-TERMS] an operator document with fewer terms than its operator takes has a text by the form of its kind", () => {
    const run = (source: string): unknown => evaluate(STD_MACHINE, doc(WORLD_SYNTAX, source), makeContext({}, STD_CAPS)).result;
    // K163: an infix operator needs two terms, thus the form of the kind writes one term or none.
    for (const value of [{ type: "add", value: [5] }, { type: "add", value: [] }, { type: "multiply", value: [x] }, { type: "greater", value: [1, 2, 3] }] as const) {
      const source = text(WORLD_SYNTAX, value);
      expect(doc(WORLD_SYNTAX, source)).toEqual(value);
    }
    expect(text(WORLD_SYNTAX, { type: "add", value: [5] })).toBe("add(5)");
    expect(text(WORLD_SYNTAX, { type: "add", value: [] })).toBe("add()");
    expect(text(WORLD_SYNTAX, { type: "add", value: [{ type: "add", value: [5] }, 1] })).toBe("add(5) + 1");
    // The operator wins when it fits, thus a document with two terms keeps its text.
    expect(doc(WORLD_SYNTAX, "add(1, 2)")).toEqual(doc(WORLD_SYNTAX, "1 + 2"));
    expect(text(WORLD_SYNTAX, doc(WORLD_SYNTAX, "add(1, 2)"))).toBe("1 + 2");
    // The type is the kind, not the alias: math.sum(5) is another document.
    expect(doc(WORLD_SYNTAX, "math.sum(5)")).toEqual({ type: ["math", "sum"], value: [5] });
    // The evaluator decides a document without terms: the sum is 0, the product is 1, and greater gives #VALUE!.
    expect(run("add(5)")).toEqual(ok(5));
    expect(run("add()")).toEqual(ok(0));
    expect(run("multiply()")).toEqual(ok(1));
    expect(run("greater(1)")).toMatchObject({ ok: false, error: { code: "#VALUE!" } });
  });

  it("[SYNTAX.RECORD-TEXT] braces write and read a record of documents, and a key that is not a plain name goes in backticks", () => {
    const fields: Record<string, Json> = { a: 1, "b c": op("add", x, 1), if: "s", "": y, "0": { type: "lit", value: 2, name: "n" } };
    Object.defineProperty(fields, "__proto__", { value: 3, enumerable: true, writable: true, configurable: true });
    const record: Json = { type: "record", value: fields };
    const written = '{`0`: n = 2, a: 1, `b c`: x + 1, if: "s", ``: y, __proto__: 3}';
    expect(text(STD_SYNTAX, record)).toBe(written);
    const back = doc(STD_SYNTAX, written);
    expect(docEquals(back, record)).toBe(true);
    expect(Object.hasOwn((back as { value: object }).value, "__proto__")).toBe(true);
    expect(doc(STD_SYNTAX, "{}")).toEqual({ type: "record", value: {} });
    expect(doc(STD_SYNTAX, " { a : { b : 1 } } ")).toEqual({ type: "record", value: { a: { type: "record", value: { b: 1 } } } });
    // A record is one term, thus it needs no parentheses.
    expect(doc(STD_SYNTAX, "{a: 1} + 2")).toEqual(op("add", { type: "record", value: { a: 1 } }, 2));
    expect(text(STD_SYNTAX, op("neg", { type: "record", value: {} }))).toBe("- {}");
    expect(issue(STD_SYNTAX, "{a}")).toEqual({ offset: 1, length: 1, message: 'Each entry of the record is a key, a ":" and a document.' });
    expect(issue(STD_SYNTAX, "{1: 2}")).toEqual({ offset: 1, length: 1, message: 'Each entry of the record is a key, a ":" and a document.' });
    expect(issue(STD_SYNTAX, "{a: 1,}")).toEqual({ offset: 6, length: 1, message: 'Each entry of the record is a key, a ":" and a document.' });
    expect(issue(STD_SYNTAX, "{a: 1, a: 2}")).toEqual({ offset: 7, length: 1, message: "The record has the field a two times." });
    expect(issue(STD_SYNTAX, "{a: 1")).toEqual({ offset: 0, length: 1, message: "A closing brace is missing." });
    expect(issue(STD_SYNTAX, "{a: 1 b: 2}")).toEqual({ offset: 6, length: 1, message: 'A "," or a closing brace is missing.' });
    // A value that is not a record has no text, and a bad field gives its place.
    expect(print(STD_SYNTAX, { type: "record", value: [1] })).toMatchObject({ ok: false, error: { reason: "This syntax has no text for the kind record." } });
    expect(print(STD_SYNTAX, { type: "record", value: { a: [1] } })).toMatchObject({ ok: false, error: { place: ["a"] } });
    // A call form of the kind wins in print, and the two texts read to one document.
    const small: Json = { type: "record", value: { a: 1 } };
    expect(text(RECORDS, small)).toBe("record(a: 1)");
    expect(doc(RECORDS, "{a: 1}")).toEqual(small);
    expect(constructValue("{a: 1 + 2, b: x}", { x: 4 })).toEqual(ok({ a: 3, b: 4 }));
    expect(constructFormat({ type: "record", value: { a: op("add", 1, x) } })).toEqual(ok("{a: 1 + x}"));
  });

  it("[SYNTAX.LET-TEXT] let, a record of bindings, the word in and a body write and read the construct let", () => {
    const a = ref("names", "a");
    const b = ref("names", "b");
    const local = (bind: Readonly<Record<string, Json>>, body: Json): Json => ({ type: "let", value: { bind, body } });
    expect(doc(STD_SYNTAX, "let {a: 1, b: x} in a + b")).toEqual(local({ a: 1, b: x }, op("add", a, b)));
    expect(doc(STD_SYNTAX, "let {} in 1")).toEqual(local({}, 1));
    expect(doc(STD_SYNTAX, "let{a:1}in(a)")).toEqual(local({ a: 1 }, a));
    // The body goes as far as it can, thus the form needs parentheses as a term of an operator.
    expect(doc(STD_SYNTAX, "1 + let {a: 2} in a * 3")).toEqual(op("add", 1, local({ a: 2 }, op("mul", a, 3))));
    expect(text(STD_SYNTAX, op("add", 1, local({ a: 2 }, op("mul", a, 3))))).toBe("1 + (let {a: 2} in a * 3)");
    expect(text(STD_SYNTAX, op("add", local({ a: 1 }, a), 1))).toBe("(let {a: 1} in a) + 1");
    expect(text(STD_SYNTAX, local({ a: 1 }, op("add", a, 1)))).toBe("let {a: 1} in a + 1");
    // A separator or a closing brace ends the body.
    expect(doc(STD_SYNTAX, "f(let {} in 1, 2)")).toEqual(op("f", local({}, 1), 2));
    for (const source of ["let {a: let {b: 1} in b} in a", "f(let {} in 1, 2)", "let {a: b = 1} in c = a", "n = let {} in 1", "let {`a b`: 1, in: 2} in in"]) {
      expect(text(STD_SYNTAX, doc(STD_SYNTAX, source))).toBe(source);
    }
    expect(issue(STD_SYNTAX, "let {a: 1} a")).toEqual({ offset: 11, length: 1, message: 'The word "in" is missing after the bindings of let.' });
    expect(issue(STD_SYNTAX, "let {a: 1} input")).toEqual({ offset: 11, length: 5, message: 'The word "in" is missing after the bindings of let.' });
    expect(issue(STD_SYNTAX, "let {}")).toEqual({ offset: 6, length: 0, message: 'The word "in" is missing after the bindings of let.' });
    expect(issue(STD_SYNTAX, "let {} in")).toEqual({ offset: 9, length: 0, message: "A term is missing at the end of the text." });
    expect(issue(STD_SYNTAX, "let {a}")).toMatchObject({ offset: 5, message: 'Each entry of the record is a key, a ":" and a document.' });
    // Another value has no text, and a bad part gives its place.
    for (const value of [{ bind: {} }, { bind: 1, body: 1 }, { bind: {}, body: 1, more: 2 }, [1]]) {
      expect(print(STD_SYNTAX, { type: "let", value }), JSON.stringify(value)).toMatchObject({ ok: false, error: { reason: "This syntax has no text for the kind let." } });
    }
    expect(print(STD_SYNTAX, local({ a: [1] }, 1))).toMatchObject({ ok: false, error: { place: ["bind", "a"] } });
    expect(print(STD_SYNTAX, local({}, [1]))).toMatchObject({ ok: false, error: { place: ["body"] } });
    expect(constructValue("let {a: 2, b: 3} in a * b")).toEqual(ok(6));
    expect(constructFormat(local({ a: op("add", 1, 2) }, a))).toEqual(ok("let {a: 1 + 2} in a"));
  });

  it("[SYNTAX.FN-TEXT] names in parentheses, the symbol => and a body write and read the construct fn", () => {
    const fn = (params: readonly string[], body: Json): Json => ({ type: "fn", value: { params: [...params], body } });
    expect(doc(STD_SYNTAX, "(x, y) => x + y")).toEqual(fn(["x", "y"], op("add", x, y)));
    expect(doc(STD_SYNTAX, "() => 1")).toEqual(fn([], 1));
    expect(doc(STD_SYNTAX, "( x ) =>x")).toEqual(fn(["x"], x));
    // A parameter is a name in each case: a reserved word, a word operator or a name in backticks.
    expect(doc(STD_SYNTAX, "(`a b`, if, true, not, self, ``) => 1")).toEqual(fn(["a b", "if", "true", "not", "self", ""], 1));
    // Without the symbol, the text is the same group as before.
    expect(doc(STD_SYNTAX, "(x)")).toEqual(x);
    expect(doc(STD_SYNTAX, "(x) + 1")).toEqual(op("add", x, 1));
    expect(doc(STD_SYNTAX, "(x) >= 1")).toEqual(op("ge", x, 1));
    // The body goes as far as it can, thus the form needs parentheses as a term of an operator.
    expect(text(STD_SYNTAX, op("add", fn(["x"], x), 1))).toBe("((x) => x) + 1");
    expect(text(STD_SYNTAX, op("not", fn([], 1)))).toBe("not (() => 1)");
    for (const source of ["(x) => (y) => x + y", "f((x) => x, 2)", "g = (x) => x", "(x) => b = 1", "let {f: (x) => x, g: 1} in g", "(`a b`, if) => 1"]) {
      expect(text(STD_SYNTAX, doc(STD_SYNTAX, source))).toBe(source);
    }
    // The contract of fn refuses two equal names, not the text.
    expect(text(STD_SYNTAX, fn(["x", "x"], 1))).toBe("(x, x) => 1");
    expect(doc(STD_SYNTAX, "(x, x) => 1")).toEqual(fn(["x", "x"], 1));
    expect(issue(STD_SYNTAX, "(x) =>")).toEqual({ offset: 6, length: 0, message: "A term is missing at the end of the text." });
    expect(issue(STD_SYNTAX, "(x, 1) => 2")).toMatchObject({ offset: 2, message: "A closing parenthesis is missing." });
    expect(issue(STD_SYNTAX, "(x,) => 2")).toMatchObject({ offset: 2, message: "A closing parenthesis is missing." });
    expect(issue(STD_SYNTAX, "x => 1")).toMatchObject({ offset: 3, message: 'The text ">" cannot start a term.' });
    expect(issue(STD_SYNTAX, "(`x")).toMatchObject({ offset: 1, message: "A closing backtick is missing." });
    for (const value of [{ params: [1], body: 1 }, { params: "x", body: 1 }, { params: [] }, { params: [], body: 1, more: 2 }]) {
      expect(print(STD_SYNTAX, { type: "fn", value }), JSON.stringify(value)).toMatchObject({ ok: false, error: { reason: "This syntax has no text for the kind fn." } });
    }
    expect(print(STD_SYNTAX, fn(["x"], [1]))).toMatchObject({ ok: false, error: { place: ["body"] } });
    expect(constructValue("((x, y) => x * y)(3, 4)")).toEqual(ok(12));
    expect(constructFormat(fn(["x"], op("add", x, 1)))).toEqual(ok("(x) => x + 1"));
  });

  it("[SYNTAX.CALL-TEXT] arguments after a group write and read a call of a value, and a name before arguments stays an operation", () => {
    const f = ref("names", "f");
    const call = (target: Json, ...args: Json[]): Json => ({ type: "call", value: { fn: target, args } });
    expect(doc(STD_SYNTAX, "(f)(1, x)")).toEqual(call(f, 1, x));
    expect(doc(STD_SYNTAX, "f(1, x)")).toEqual(op("f", 1, x));
    expect(doc(STD_SYNTAX, "(f)()")).toEqual(call(f));
    expect(doc(STD_SYNTAX, "(f) (1)")).toEqual(call(f, 1));
    expect(doc(STD_SYNTAX, "(f)(1)(2)")).toEqual(call(call(f, 1), 2));
    expect(doc(STD_SYNTAX, "(f)(1) ^ 2")).toEqual(op("pow", call(f, 1), 2));
    expect(doc(STD_SYNTAX, "-(f)(1)")).toEqual(op("neg", call(f, 1)));
    for (const source of ["(f)(1, x)", "(f)(1)(2)", "((x) => x)(1)", "(let {g: f} in g)(1)", "(a = f)(1)", "(f(1))(2)", "(x + 1)()", "(f)(a = 1, (y) => y) + 2", "(1)(2)"]) {
      expect(text(STD_SYNTAX, doc(STD_SYNTAX, source))).toBe(source);
    }
    // Only a group comes before the arguments, thus these texts stay issues.
    expect(issue(STD_SYNTAX, "f(1)(2)")).toMatchObject({ offset: 4, message: "The text continues after the expression." });
    expect(issue(STD_SYNTAX, "1(2)")).toMatchObject({ offset: 1, message: "The text continues after the expression." });
    expect(issue(STD_SYNTAX, "(f)(1")).toEqual({ offset: 3, length: 1, message: "A closing parenthesis is missing." });
    // The text `(f)()` reads `args: []`, thus a document without `args` has no text.
    for (const value of [{ fn: f }, { fn: f, args: 1 }, { fn: f, args: [], more: 2 }, { args: [] }]) {
      expect(print(STD_SYNTAX, { type: "call", value }), JSON.stringify(value)).toMatchObject({ ok: false, error: { reason: "This syntax has no text for the kind call." } });
    }
    expect(print(STD_SYNTAX, call([1], 1))).toMatchObject({ ok: false, error: { place: ["fn"] } });
    expect(print(STD_SYNTAX, call(f, 1, [2]))).toMatchObject({ ok: false, error: { place: ["args", 1] } });
    expect(constructValue("let {double: (v) => v + v} in (double)(3)")).toEqual(ok(6));
    expect(constructValue("(f)(2)", { f: (v: number) => v + 1 })).toEqual(ok(3));
    expect(constructFormat(call(f, op("add", 1, x)))).toEqual(ok("(f)(1 + x)"));
  });

  it("[SYNTAX.CONSTRUCTS] the field constructs turns each form on, and each text of before reads as before", () => {
    const { constructs: _constructs, ...before } = STD_SYNTAX;
    // Without the field, each form stays an issue.
    const start = 'The text "{" cannot start a term.';
    const after = "The text continues after the expression.";
    const forms: readonly (readonly [string, number, number, string])[] = [
      ["{a: 1}", 0, 1, start],
      ["{}", 0, 1, start],
      ["let {} in 1", 4, 1, after],
      ["(x) => x", 4, 1, after],
      ["() => 1", 1, 0, "A term is missing."],
      ["(f)(1)", 3, 1, after],
      ["(f) (1)", 4, 1, after],
    ];
    for (const [source, offset, length, message] of forms) {
      expect(parse(before, source), source).toMatchObject({ ok: false, issues: [{ offset, length, message }] });
      expect(parse(STD_SYNTAX, source).ok, source).toBe(true);
    }
    expect(print(before, { type: "record", value: {} })).toMatchObject({ ok: false, error: { reason: "This syntax has no text for the kind record." } });
    // No name is reserved: `let`, `in`, `fn`, `call` and `record` stay names and operations.
    for (const name of ["let", "in", "fn", "call", "record"]) {
      for (const source of [name, `${name} + 1`, `${name} = 1`, `${name}.a`, `${name}(1, 2)`, `${name}()`, `${name} or x`]) {
        expect(doc(STD_SYNTAX, source), source).toEqual(doc(before, source));
        expect(text(STD_SYNTAX, doc(STD_SYNTAX, source)), source).toBe(text(before, doc(before, source)));
      }
    }
    expect(doc(STD_SYNTAX, "let(1, 2)")).toEqual(op("let", 1, 2));
    // Each generated document of the profile of before has one text, and two profiles read it to one document.
    const gen: Generator = { ...(GENERATORS["standard"] as Generator), profile: before };
    for (let seed = 1; seed <= scaled(300); seed += 1) {
      const made = generateDoc(gen, random(seedAt(seed)), 0);
      const source = text(before, made);
      expect(text(STD_SYNTAX, made), source).toBe(source);
      expect(doc(STD_SYNTAX, source), source).toEqual(doc(before, source));
    }
    // A form is one field, and a kind can be a path.
    const records: SyntaxProfile = { constructs: { record: "my.record" } };
    expect(doc(records, "{a: 1}")).toEqual({ type: ["my", "record"], value: { a: 1 } });
    expect(text(records, { type: ["my", "record"], value: { a: 1 } })).toBe("{a: 1}");
    expect(print(records, { type: "record", value: { a: 1 } })).toMatchObject({ ok: false, error: { code: "#VALUE!", place: [], reason: "This syntax has no text for the kind record." } });
    for (const [source, offset] of [["let {} in 1", 4], ["(x) => x", 4], ["(f)(1)", 3]] as const) expect(parse(records, source), source).toMatchObject({ ok: false, issues: [{ offset, length: 1, message: after }] });
    expect(doc({ constructs: { fn: "fn" } }, "(x)")).toEqual(x);
    expect(parse({ constructs: { fn: "fn" } }, "(f)(1)")).toMatchObject({ ok: false, issues: [{ offset: 3, length: 1, message: "The text continues after the expression." }] });
    expect(doc({ constructs: { call: "call" } }, "(f)(1)")).toEqual({ type: "call", value: { fn: ref("names", "f"), args: [1] } });
    expect(parse({ constructs: { call: "call" } }, "(x) => x")).toMatchObject({ ok: false, issues: [{ offset: 4, length: 1, message: "The text continues after the expression." }] });
    // An operator that reads the text of a form throws, and an operator beside the forms stays.
    const withOp = (symbol: string, fixity: "prefix" | "infix", constructs: SyntaxProfile["constructs"] = STD_SYNTAX.constructs): (() => unknown) => () =>
      parse({ operators: [{ symbol, fixity, prec: 1, kind: "k" }], ...(constructs === undefined ? {} : { constructs }) }, "1");
    expect(withOp("{", "prefix")).toThrow(TypeError);
    expect(withOp("}", "infix")).toThrow(TypeError);
    expect(withOp("=>", "infix")).toThrow(TypeError);
    expect(withOp("let", "prefix")).toThrow(TypeError);
    expect(() => parse({ constructs: { let: "" } }, "1")).toThrow(TypeError);
    expect(withOp("{", "prefix", { call: "call" })).not.toThrow();
    expect(withOp("=>", "infix", { record: "record" })).not.toThrow();
    expect(withOp("let", "prefix", { fn: "fn" })).not.toThrow();
  });

  it("[SYNTAX.NORMAL-FORM] normalForm gives the one document of the documents with the same text", () => {
    // The types of one key and of more keys, and a reference to a type.
    expect(normalForm(STD_SYNTAX, { type: ["if"], value: { test: { type: ["ops", "f"], value: [] } } })).toEqual({ type: "if", value: { test: op("f") } });
    expect(normalForm(STD_SYNTAX, { type: { type: "ref", value: ["world", "ops", "add"] }, value: [1, 2] })).toEqual(op("add", 1, 2));
    expect(normalForm(STD_SYNTAX, { type: { type: "ref", value: ["world", "list"] }, value: [] })).toEqual({ type: "list", value: [] });
    // A key with a dot is one key, thus it is another type.
    expect(normalForm(STD_SYNTAX, { type: "ext.number", value: "NaN" })).toEqual({ type: "ext.number", value: "NaN" });
    // The literals, with and without a header.
    expect(normalForm(STD_SYNTAX, { type: "lit", value: 1 })).toBe(1);
    expect(normalForm(STD_SYNTAX, { type: ["lit"], value: "a", name: undefined, own: undefined })).toBe("a");
    expect(normalForm(STD_SYNTAX, { type: ["lit"], value: 1, name: "a" })).toEqual({ type: "lit", value: 1, name: "a" });
    for (const [value, made] of [[Number.NaN, NUMBERS["nan"]], [-0, NUMBERS["nzero"]], [Number.POSITIVE_INFINITY, NUMBERS["inf"]], [undefined, { type: ["ext", "undefined"], value: null }]] as const) {
      expect(normalForm(STD_SYNTAX, value)).toEqual(made);
      expect(normalForm(STD_SYNTAX, { type: "lit", value })).toEqual(made);
      expect(normalForm(STD_SYNTAX, { type: "lit", value, name: "a" })).toEqual({ ...(made as object), name: "a" });
    }
    expect(normalForm(STD_SYNTAX, { type: ["ext", "undefined"], value: 5 })).toEqual({ type: ["ext", "undefined"], value: null });
    // The names of a record and of a `let` can be `type` and `value`, and an argument with these keys is a document.
    const fields = { type: "lit", value: 1 };
    expect(normalForm(STD_SYNTAX, { type: "record", value: fields })).toEqual({ type: "record", value: fields });
    expect(normalForm(STD_SYNTAX, { type: ["let"], value: { bind: fields, body: fields } })).toEqual({ type: "let", value: { bind: fields, body: 1 } });
    expect(normalForm({}, { type: "let", value: { bind: fields, body: fields } })).toEqual({ type: "let", value: { bind: 1, body: 1 } });
    // The content of a literal list or record stays, and so does a value that is not JSON.
    const held = [{ type: "lit", value: 1 }];
    expect(normalForm(STD_SYNTAX, { type: ["lit"], value: held })).toEqual({ type: "lit", value: held });
    const day = new Date(0);
    expect(normalForm(STD_SYNTAX, [day, { type: "lit", value: 1 }])).toEqual([day, 1]);
    // The form is its own form, and it does not change its input. A shared list has one copy, and a cycle stays a cycle.
    const shared = [{ type: "lit", value: 1 }];
    const twice = normalForm(STD_SYNTAX, Object.freeze([shared, shared])) as readonly unknown[];
    expect(twice).toEqual([[1], [1]]);
    expect(twice[0]).toBe(twice[1]);
    const cycle: unknown[] = [];
    cycle.push(cycle);
    const again = normalForm(STD_SYNTAX, cycle) as readonly unknown[];
    expect(again[0]).toBe(again);
    let deep: unknown = { type: "lit", value: 1 };
    let flat: unknown = 1;
    for (let level = 0; level < 100_000; level += 1) {
      deep = { type: ["list"], value: [deep] };
      flat = { type: "list", value: [flat] };
    }
    expect(docEquals(normalForm(STD_SYNTAX, deep), flat)).toBe(true);
    const keys = normalForm(STD_SYNTAX, JSON.parse('{"__proto__": {"type": "lit", "value": 1}}')) as object;
    expect(Object.entries(keys)).toEqual([["__proto__", 1]]);
  });

  it("[SYNTAX.ROUNDTRIP] a type path decides the text of a literal and of a reference, and lit is the bare literal in a step", () => {
    // The one key "ext.number" is not the path of the extension.
    for (const type of ["ext.number", "ext.undefined"]) expect(print(STD_SYNTAX, { type, value: "NaN" })).toMatchObject({ ok: false, error: { code: "#VALUE!" } });
    expect(print(STD_SYNTAX, { type: ["ref"], value: ["names", "x"] })).toEqual(ok("x"));
    const lit = (value: Json): Json => ({ type: "lit", value });
    // parse reads a literal key of a reference as a step, thus the index kind has no text here.
    expect(print(STEPS, op("at", x, lit("a")))).toMatchObject({ ok: false, error: { code: "#VALUE!" } });
    expect(print(STEPS, op("at", { type: ["ref"], value: ["names", "x"] }, "a"))).toMatchObject({ ok: false, error: { code: "#VALUE!" } });
    expect(print(STEPS, op("at", { type: ["lit"], value: true }, "a"))).toEqual(ok("true['a']"));
    const words: SyntaxProfile = { ...STEPS, literals: { ...STEPS.literals, words: { NaN: Number.NaN } } };
    expect(print(words, op("at", NUMBERS["nan"] as Json, "a"))).toEqual(ok("NaN['a']"));
  });

  it("[SYNTAX.ROUNDTRIP] parse(print(doc)) gives the normal form of each document that has a text", () => {
    const bad: string[] = [];
    for (const [name, gen] of Object.entries({ ...GENERATORS, ...MORE_GENERATORS })) {
      let printed = 0;
      for (let seed = 1; seed <= 300; seed += 1) {
        const made = generateDoc(gen, random(seed), 0);
        const original = gen.envelopes === true ? withEnvelopes(gen.profile, made, true) : made;
        const loose = loosened(random(seed), original);
        if (!docEquals(normalForm(gen.profile, original), original)) bad.push(`${name} ${String(seed)}: not normal ${JSON.stringify(original)}`);
        if (!docEquals(normalForm(gen.profile, loose), original)) bad.push(`${name} ${String(seed)}: normal ${JSON.stringify(loose)}`);
        const source = print(gen.profile, loose);
        if (!source.ok) continue;
        printed += 1;
        const back = parse(gen.profile, source.value);
        if (!back.ok || !docEquals(back.doc, original)) bad.push(`${name} ${String(seed)}: ${source.value} ${JSON.stringify(loose)}`);
      }
      expect(printed, name).toBeGreaterThan(100);
    }
    expect(bad.slice(0, 3)).toEqual([]);
  });

  it("[SYNTAX.ROUNDTRIP] parse(print(doc)) gives each generated document of a profile again", () => {
    const bad: string[] = [];
    for (const [name, gen] of Object.entries({ ...GENERATORS, ...MORE_GENERATORS })) {
      for (let seed = 1; seed <= scaled(300); seed += 1) {
        const made = generateDoc(gen, random(seedAt(seed)), 0);
        const original = gen.envelopes === true ? withEnvelopes(gen.profile, made, true) : made;
        const printed = print(gen.profile, original);
        if (!printed.ok) {
          bad.push(`${name} ${String(seed)}: ${printed.error.reason} ${JSON.stringify(original)}`);
          continue;
        }
        const back = parse(gen.profile, printed.value);
        if (!back.ok || !docEquals(back.doc, original)) bad.push(`${name} ${String(seed)}: ${printed.value} ${JSON.stringify(original)}`);
      }
    }
    expect(bad.slice(0, 3)).toEqual([]);
  });

  it("[SYNTAX.ISSUES-ALL] parse gives each issue of a text in the order of the offsets", () => {
    const list = 'A "," or a closing parenthesis is missing.';
    const group = "A closing parenthesis is missing.";
    expect(issues(STD_SYNTAX, "f(1 2, 3 4)")).toEqual([[4, list], [9, list]]);
    expect(issues(STD_SYNTAX, "(1 2) + (3 4)")).toEqual([[3, group], [11, group]]);
    expect(issues(STD_SYNTAX, "self.(1 2).x + g(3 4, $)").map(([offset]) => offset)).toEqual([8, 19]);
    expect(issues(STD_SYNTAX, "(1 2) + 3 4")).toEqual([[3, group], [10, "The text continues after the expression."]]);
    expect(issues(STD_SYNTAX, "{a 1, b: 2 3, c: (4 5)}")).toEqual([
      [1, 'Each entry of the record is a key, a ":" and a document.'],
      [11, 'A "," or a closing brace is missing.'],
      [20, group],
    ]);
    expect(issues(RECORDS, "panel(width: 1 2, height: 3, depth: 4)")).toEqual([[15, list], [29, "The form panel has no field depth."]]);
    expect(issues(STD_SYNTAX, "f(if(1), 2, if(3, 4, 5, 6))")).toEqual([[2, "The form if takes 2 to 3 arguments."], [12, "The form if takes 2 to 3 arguments."]]);
    expect(issues(STD_SYNTAX, String.raw`"a\q" + "\w"`)).toEqual([[2, "The escape \\q is not valid."], [9, "The escape \\w is not valid."]]);
    expect(issues(STD_SYNTAX, "x + ")).toEqual([[4, "A term is missing at the end of the text."]]);
    expect(issues(STD_SYNTAX, "")).toEqual([[0, "The text is empty."]]);
    expect(parse(STD_SYNTAX, "f(1, 2)").ok).toBe(true);
  });

  it("[SYNTAX.ISSUES-FIRST] the first issue of a text with more issues is the issue of the first read", () => {
    expect(issue(STD_SYNTAX, "f(1 2, 3 4)")).toEqual({ offset: 4, length: 1, message: 'A "," or a closing parenthesis is missing.' });
    expect(issue(STD_SYNTAX, "(1 2) + (3 4)")).toEqual({ offset: 3, length: 1, message: "A closing parenthesis is missing." });
    expect(issue(STD_SYNTAX, "(x 1")).toEqual({ offset: 3, length: 1, message: "A closing parenthesis is missing." });
    expect(issue(STD_SYNTAX, "{a 1, b: 2 3}")).toEqual({ offset: 1, length: 1, message: 'Each entry of the record is a key, a ":" and a document.' });
    expect(issue(STD_SYNTAX, "if(1) + (2 3)")).toEqual({ offset: 0, length: 5, message: "The form if takes 2 to 3 arguments." });
    expect(issue({ ...STD_SYNTAX, maxDepth: 2 }, "(((1)))")).toEqual({ offset: 2, length: 0, message: "The text is deeper than 2 levels." });
  });

  it("[SYNTAX.ISSUES-SYNC] recovery moves to a separator or a closer of the bracket of the fault", () => {
    const places = (profile: SyntaxProfile, source: string): number[] => issues(profile, source).map(([offset]) => offset);
    const semicolons: SyntaxProfile = { ...STD_SYNTAX, calls: { ...STD_SYNTAX.calls, separator: ";" } };
    expect(places(semicolons, "f(1 2; 3 4)")).toEqual([4, 9]);
    expect(places(semicolons, "f(1 2, 3 4)")).toEqual([4]);
    expect(places(STD_SYNTAX, "f(1 g(2, 3) 4, 5 6)")).toEqual([4, 17]);
    expect(places(STD_SYNTAX, "f(1 {a: 2, b: 3} 4, 5 6)")).toEqual([4, 22]);
    expect(places(STD_SYNTAX, String.raw`f(1 "a\",b", 2 3)`)).toEqual([4, 15]);
    expect(places(STD_SYNTAX, "f(1 `a,b`, 2 3)")).toEqual([4, 13]);
    expect(places(SHEET, 'IF(1 "a"",b", 2 3)')).toEqual([5, 16]);
    // Without a form of braces, a brace is no bracket of the profile.
    expect(places(ALGEBRA, "min(1 { 2, 3 4)")).toEqual([6, 13]);
    expect(places(ALGEBRA, "min(1 } 2, 3 4)")).toEqual([6, 13]);
    // Each place outside brackets, and each text with an open quote or an open bracket, has no sure synchronising token.
    expect(places(STD_SYNTAX, "1 2 + (3 4)")).toEqual([2]);
    expect(places(STD_SYNTAX, "f(1 2, g(3 4)")).toEqual([4]);
    expect(places(STD_SYNTAX, "(1 2}")).toEqual([3]);
    expect(places(STD_SYNTAX, "(1 2))")).toEqual([3]);
    expect(places(STD_SYNTAX, 'f(1 2, "a)')).toEqual([4]);
    expect(places(STD_SYNTAX, "f(1 2, `a)")).toEqual([4]);
  });

  it("[SYNTAX.ISSUES-CASCADE] one fault gives one issue, and recovery adds no issue of its own", () => {
    const count = (source: string, profile: SyntaxProfile = STD_SYNTAX): number => issues(profile, source).length;
    // The removed text changes the count of the arguments, and the form does not report that count.
    expect(count("if(1 2)")).toBe(1);
    expect(count("text($)", RECORDS)).toBe(1);
    // The token after a synchronising token is not an issue.
    expect(count("list(,)")).toBe(1);
    expect(count("{let:,true, b: 1}")).toBe(1);
    expect(count("f((1 2) 3)")).toBe(1);
    expect(count("{a 1, b 2, c 3}")).toBe(1);
    // A colon tells that the name of a form has a fault, thus the arguments are not read.
    expect(count("pael(width: 1, height: 2, children: 3)", RECORDS)).toBe(1);
    // A separator in a group tells that a function has a fault, thus the rest of its item is not read.
    expect(count("(x, y z) => 1")).toBe(1);
    expect(count("(x, y) > (a, b) > c = 1")).toBe(1);
    expect(issues(STD_SYNTAX, "f((x, y z) => 1, 2 3)").map(([offset]) => offset)).toEqual([4, 19]);
  });

  it("[SYNTAX.ISSUES-BOUND] parse gives at most MAX_SYNTAX_ISSUES issues, and each read ends", () => {
    const many = `f(${Array.from({ length: 30 }, () => "1 2").join(", ")})`;
    expect(issues(STD_SYNTAX, many)).toHaveLength(MAX_SYNTAX_ISSUES);
    expect(issues(STD_SYNTAX, `"${"\\q".repeat(30)}" + (1 2)`)).toHaveLength(MAX_SYNTAX_ISSUES);
    // An empty separator adds no step to a list, thus the guard of recovery ends the read.
    const empty: SyntaxProfile = { calls: { separator: "" } };
    for (const text of ["f(1)", "f(g(1), 2)", "f(", "(f(1))"]) expect(issues(empty, text).length).toBeGreaterThan(0);
    // A fault inside a nesting keeps the count of the levels for the next item.
    expect(issues({ ...STD_SYNTAX, maxDepth: 3 }, "f(g($), g($), g($), g($))")).toHaveLength(4);
    // A nesting under the limit of the depth keeps each issue of the depth.
    const deep = `${"(".repeat(4)}1${")".repeat(4)}`;
    expect(issues({ ...STD_SYNTAX, maxDepth: 3 }, `f(${deep}, ${deep})`)).toHaveLength(2);
    const closing: SyntaxProfile = {
      refs: {
        patterns: [
          {
            pattern: /<\)>|@[0-9]+/,
            read: (cell) => {
              if (cell === "@9") throw new Error("A host fault.");
              return ["world", cell];
            },
            write: () => undefined,
          },
        ],
      },
    };
    // A pattern can hide a closer from the brackets of the text, and recovery ends at the end of the text.
    expect(issues(closing, "f(<)> 2, (1)").map(([offset]) => offset)).toEqual([6, 12]);
    // An error of a host in a later text keeps the answer of a text that had an issue.
    expect(issues(closing, "f(1 2, @9 3)").map(([offset]) => offset)).toEqual([4]);
  });

  // One test for each part of each generator, because one generator took 3.0 s on a slow runner (K230, D96). The parts
  // give the same seeds in the same order as one loop, thus the last test reads the same pins.
  describe.each(Object.entries(GENERATORS))("with the generator %s", (name, gen) => {
    const seeds = corpus(scaled(2000), 500);
    const summary = { texts: 0, most: 0, single: 0 };
    const cascades: string[] = [];
    const quoteCascades: string[] = [];
    const digested: string[] = [];
    for (const part of seeds.parts) {
      it("[SYNTAX.ISSUES-GENERATED] a damaged text gives a first issue as before, rising offsets and no cascade, " + part.name, () => {
        for (const index of part) {
          const seed = seedAt(1, index);
          const made = generateDoc(gen, random(seed), 0);
          const printed = print(gen.profile, gen.envelopes === true ? withEnvelopes(gen.profile, made, true) : made);
          if (!printed.ok) continue;
          for (let faults = 1; faults <= 3; faults += 1) {
            const bad = damaged(random(seed * 7 + faults), printed.value, faults);
            const result = parse(gen.profile, bad);
            if (result.ok) continue;
            const first = result.issues[0] as SyntaxIssue;
            digested.push(`${String(first.offset)} ${String(first.length)} ${first.message}`);
            const offsets = result.issues.map((each) => each.offset);
            expect(offsets).toEqual([...new Set(offsets)].sort((x, y) => x - y));
            summary.texts += 1;
            summary.most = Math.max(summary.most, result.issues.length);
            if (faults > 1) continue;
            summary.single += 1;
            if (result.issues.length > 1) (quoteMarks(bad) === quoteMarks(printed.value) ? cascades : quoteCascades).push(`${name} ${String(seed)}: ${bad}`);
          }
        }
        // One fault can make a separator out of a letter, and two parts of the text are then bad. No default seed does this.
        if (cascades.length > (DEFAULT_RUN ? 0 : summary.single / 100)) expect(cascades.slice(0, 3)).toEqual([]);
      });
    }
    it("[SYNTAX.ISSUES-GENERATED] the parts of a generator give the pinned summary and digest", () => {
      expect(seeds.unfinished(), "parts that did not finish").toEqual([]);
      // A fault in a quote mark can pair with a mark inside a text that holds each mark (D138, Limits). The offsets and the
      // messages of a digest are those of the parser before D138, and the lengths are those of D335. A change to a
      // generator or to `print` changes a digest.
      if (DEFAULT_RUN) expect({ ...summary, quoteCascades: quoteCascades.length, digest: fnv1a32(digested.join(""), { input: "utf16" }) }).toEqual(GENERATED_PINS[name]);
      else expect(summary.single).toBeGreaterThan(seeds.count / 2);
    });
  });
});

/** This function evaluates a text of `STD_SYNTAX` with the formula kit. */
function constructValue(source: string, names: Record<string, unknown> = {}): unknown {
  const machine = formulaMachine({ ops: { add: (a: number, b: number) => a + b, mul: (a: number, b: number) => a * b } });
  return prepare(machine, doc(STD_SYNTAX, source), { declaredType: "lit" }).evaluate(context({ names }));
}

/** This function gives the text of a document through the verb `format`, thus each part gives its text through the ladder. */
function constructFormat(value: Json): unknown {
  return prepare(mergeMachines(formulaMachine({}), syntaxFormat(STD_SYNTAX)), value, { declaredType: "lit", verb: "format" }).evaluate();
}

/**
 * The kinds of `STD_WORLD` that have a text by another rule of the profile than an operator or a form, with the rule.
 */
const OTHER_TEXT: Readonly<Record<string, string>> = {
  ref: "The reference syntax of the kit writes a path, for example self.parent.width.",
};

/** The kinds of `STD_WORLD` without a text in `WORLD_SYNTAX`, each with its reason. Since L1c (D177), each kind has a text. */
const NO_TEXT: Readonly<Record<string, string>> = {};

/** One text for each kind of `STD_WORLD`, in the profile `WORLD_SYNTAX`. */
const WORLD_TEXTS: Readonly<Record<string, string>> = {
  number: "42",
  text: '"big"',
  bool: "true",
  add: "1 + 2 + 3",
  multiply: "6 * 7",
  greater: "size > 10",
  list: "list(1, x)",
  if: 'if(size > 10, "big", log("small"))',
  ref: "self.parent.width",
  nearest: 'nearest(type: "panel")',
  "tree.named": 'tree.named(name: "title")',
  "tree.at": 'tree.at(attr: "height")',
  "tree.quote": 'tree.quote("a")',
  panel: "panel(width: 300, children: list(box(width: self.parent.width + -20)))",
  box: "box(height: 20)",
  "math.sum": "math.sum(1, 2)",
  "math.product": "math.product(6, 7)",
  seq: "seq(a = 1 + 2, b = a * 10, log(b))",
  pure: 'pure(log("hello"))',
  log: 'log("start")',
  write: 'write("total", 2 + 3)',
  handle: 'handle(with: [{op: "log", do: payload}, {op: ["write"], abort: text("no")}], return: list(result), body: log("a"))',
};

/** This function lists the kinds and the aliases of a world, with dots between the keys of a namespace. */
function worldKinds(entries: Readonly<Record<string, WorldEntry>>, path: readonly string[]): string[] {
  const out: string[] = [];
  for (const [key, entry] of Object.entries(entries)) {
    const name = [...path, key];
    if (isKind(entry) || isAlias(entry)) out.push(name.join("."));
    else if (isNamespace(entry)) out.push(...worldKinds(entry.kinds, name));
  }
  return out;
}

/** The parts of a generator of documents for one profile. */
interface Generator {
  readonly profile: SyntaxProfile;
  readonly leaves: readonly Json[];
  readonly calls: readonly string[];
  /** The header names that the generator gives some documents. Without them, no document has a name. */
  readonly names?: readonly string[];
  /** The literals of the forms with the arguments `literal` (D63). */
  readonly data?: readonly Json[];
  /** The keys of a form `named` without fields (D63). */
  readonly keys?: readonly string[];
  /** `true` gives some references a step document (SYNTAX.STEP). */
  readonly steps?: boolean;
  /** `true` gives each literal in a place that takes a document its data envelope, as `parse` reads it (SYNTAX.ENVELOPE). */
  readonly envelopes?: boolean;
  /** `true` gives some documents a construct form, with the keys of `keys` as keys and parameters (D127). */
  readonly constructs?: boolean;
  /** `true` gives some documents an index step or a filter step (SYNTAX.INDEX, SYNTAX.FILTER). */
  readonly index?: boolean;
}

/** The names of the forms of `WORLD_SYNTAX` for an operator document with fewer or more terms (K163, D65). */
const OPERATOR_FORMS: readonly string[] = ["add", "multiply", "greater"];

/** The names of the forms of `WORLD_SYNTAX` after D64 that are not operator forms: `handle` has a text since D177. */
const LATER_FORMS: readonly string[] = ["handle"];

/**
 * `WORLD_SYNTAX` as D64 gave it: without the data envelopes of K159 and the forms of K163 and D177. The generator `world` keeps
 * the documents that it gave before D65 with this profile.
 */
const WORLD_D64: SyntaxProfile = {
  ...WORLD_SYNTAX,
  literals: {},
  calls: { ...WORLD_SYNTAX.calls, forms: (WORLD_SYNTAX.calls?.forms ?? []).filter((form) => !OPERATOR_FORMS.includes(form.name) && !LATER_FORMS.includes(form.name)) },
};

/** `WORLD_SYNTAX` with the one form `handle`, thus many texts of the generator `handlers` have a field of data (D177). */
const HANDLERS: SyntaxProfile = {
  ...WORLD_SYNTAX,
  calls: { ...WORLD_SYNTAX.calls, forms: (WORLD_SYNTAX.calls?.forms ?? []).filter((form) => form.name === "handle") },
};

/** The expected summary of [SYNTAX.ISSUES-GENERATED] for each generator. */
const GENERATED_PINS: Readonly<Record<string, unknown>> = {
  standard: { texts: 4586, most: 3, single: 1197, quoteCascades: 0, digest: 119426773 },
  constructs: { texts: 4896, most: 5, single: 1309, quoteCascades: 9, digest: 188649651 },
  sheet: { texts: 4716, most: 3, single: 1271, quoteCascades: 0, digest: 1508490836 },
  paths: { texts: 4728, most: 3, single: 1241, quoteCascades: 0, digest: 3380777420 },
  algebra: { texts: 5114, most: 3, single: 1473, quoteCascades: 0, digest: 4265921408 },
  records: { texts: 4823, most: 3, single: 1291, quoteCascades: 0, digest: 1270675447 },
  world: { texts: 5018, most: 3, single: 1388, quoteCascades: 0, digest: 2618492429 },
  envelopes: { texts: 5008, most: 3, single: 1372, quoteCascades: 0, digest: 4004010169 },
  handlers: { texts: 5047, most: 3, single: 1433, quoteCascades: 1, digest: 2607179670 },
};

const GENERATORS: Readonly<Record<string, Generator>> = {
  standard: {
    profile: STD_SYNTAX,
    leaves: [0, 2.5, 7, -3, 1e21, 5e-7, true, false, null, "", "a\"b'`\n ", ...Object.values(NUMBERS), { type: ["ext", "undefined"], value: null }, x, ref("names", "self"), ref("names", "if"), ref("names", "a b"), ref("names", "true"), ref("self", "price"), ref("names", "items", 0), ref("world", "A1"), ref("self")],
    calls: ["f", "math.max", "add", "sub", "neg"],
  },
  constructs: {
    profile: STD_SYNTAX,
    leaves: [0, 2.5, -3, 1e21, true, null, "", "a\"b'`\n ", ...Object.values(NUMBERS), { type: ["ext", "undefined"], value: null }, x, ref("names", "self"), ref("names", "let"), ref("names", "in"), ref("names", "a b"), ref("self", "price"), ref("self")],
    calls: ["f", "math.max", "let", "fn", "call", "record"],
    names: ["a", "if", "let", "in", "a b", "", "`"],
    keys: ["a", "if", "not", "or", "self", "let", "in", "type", "value", "a b", "", "`", "0", "__proto__"],
    constructs: true,
  },
  sheet: {
    profile: SHEET,
    leaves: [1, 0.5, -2, 'a"b', "", true, false, ref("world", "A1"), ref("world", "$B$12"), ref("names", "rate"), ref("names", "A1")],
    calls: ["SUM", "AVERAGE", "concat"],
  },
  paths: {
    profile: PATHS,
    leaves: [0, -3, 1e21, true, null, "a\"b", NUMBERS["nan"] as Json, NUMBERS["nzero"] as Json, x, ref("names", "math", "product"), ref("self", "price")],
    calls: ["f", "math.max", "geo"],
    names: ["a", "total", "if", "not", "a b", "", "`"],
  },
  algebra: {
    profile: ALGEBRA,
    leaves: [0, 4, 1.5, -2, NUMBERS["nzero"] as Json, ref("world", "gap"), ref("world", "pad_x"), ref("world", "min")],
    calls: ["min", "max", "floor"],
  },
  records: {
    profile: RECORDS,
    leaves: [0, -3, 1e21, true, null, "a\"b", NUMBERS["nzero"] as Json, x, ref("self", "parent", "width"), ref("names", "panel")],
    calls: ["f", "math.max"],
    names: ["a", "if", "a b", ""],
    data: ["", "big", 'a"b`', 0, -3, 2.5, 1e21, true, false, null],
    keys: ["a", "if", "not", "self", "type", "a b", "", "`", "0", "__proto__"],
    steps: true,
  },
  world: {
    profile: WORLD_D64,
    leaves: [0, -3, 2.5, 1e21, true, false, null, "", 'a"b', x, ref("self", "parent", "width"), ref("names", "math", "sum"), ref("world", "add")],
    calls: [],
    names: ["a", "total", "if", "a b"],
    data: ["", "big", 'a"b', 0, -3, 2.5, true, false, null],
    steps: true,
  },
  envelopes: {
    profile: WORLD_SYNTAX,
    leaves: [0, -3, 2.5, 1e21, true, false, null, "", 'a"b', x, ref("self", "parent", "width"), ref("names", "math", "sum"), ref("world", "add")],
    calls: [],
    names: ["a", "total", "if", "a b"],
    data: ["", "big", 'a"b', 0, -3, 2.5, true, false, null],
    steps: true,
    envelopes: true,
  },
  handlers: {
    profile: HANDLERS,
    leaves: [0, -3, 2.5, true, null, "", 'a"b', x, ref("self", "parent", "width"), ref("names", "payload")],
    calls: [],
    names: ["a", "a b"],
    data: ["", 'a"b', 0, -3, true, null],
    envelopes: true,
  },
};

function kindType(kind: string): Json {
  const keys = kind.split(".");
  return keys.length === 1 ? (keys[0] as string) : keys;
}

function pick<T>(rng: Random, items: readonly T[]): T {
  return items[rng.int(items.length)] as T;
}

const DAMAGE = ["(", ")", "{", "}", ",", ":", '"', "`", "\\", "$", " ", "+", "a", "1", "=", "."];

/** This function makes faults in a text. Each fault removes, adds or replaces one character. */
function damaged(rng: Random, source: string, faults: number): string {
  let out = source;
  for (let made = 0; made < faults; made += 1) {
    const at = rng.int(Math.max(out.length, 1));
    const kind = rng.int(3);
    out = out.slice(0, at) + (kind === 0 ? "" : pick(rng, DAMAGE)) + out.slice(kind === 1 ? at : at + 1);
  }
  return out;
}

/**
 * This function gives the quote marks of a text that are not in an escape. A fault that changes them can pair two
 * quotes of different texts. An example is a fault between a backslash and its quote mark.
 */
function quoteMarks(source: string): string {
  return source.replace(/\\[\s\S]/g, "").replace(/[^"`]/g, "");
}

/** This function builds a random document that the profile writes. Some documents get a header name. */
function generateDoc(gen: Generator, rng: Random, depth: number): Json {
  const made = generateBare(gen, rng, depth);
  if (gen.names === undefined || rng.int(4) !== 0) return made;
  const name = pick(rng, gen.names);
  return typeof made === "object" && made !== null && !Array.isArray(made) ? { ...made, name } : { type: "lit", value: made, name };
}

/** This function builds a random document without a name: operators, call forms, calls and leaves. */
function generateBare(gen: Generator, rng: Random, depth: number): Json {
  if (gen.constructs === true && depth <= 3 && rng.int(2) === 0) return constructDoc(gen, rng, depth);
  if (gen.index === true && depth <= 3 && rng.int(3) === 0) return indexDoc(gen, rng, depth);
  const choice = depth > 3 ? 0 : rng.int(5);
  const terms = (count: number): Json[] => Array.from({ length: count }, () => generateDoc(gen, rng, depth + 1));
  if (choice <= 1) return gen.steps === true && rng.int(3) === 0 ? stepRef(gen, rng, depth) : pick(rng, gen.leaves);
  if (choice <= 3) {
    const op = pick(rng, gen.profile.operators ?? []);
    const count = op.fixity !== "infix" ? 1 : op.assoc === "flat" ? 2 + rng.int(2) : 2;
    return { type: kindType(op.kind), value: terms(count) };
  }
  const forms = gen.profile.calls?.forms ?? [];
  if (forms.length > 0 && (gen.calls.length === 0 || rng.int(2) === 0)) {
    const form = pick(rng, forms);
    if (form.args === "literal") return { type: kindType(form.kind), value: pick(rng, gen.data ?? [0]) };
    if (form.args === "named") return { type: kindType(form.kind), value: namedValue(gen, rng, depth, form.fields ?? gen.keys ?? [], form.data) };
    const fields = form.fields;
    const least = form.min ?? 0;
    if (fields === undefined) return { type: kindType(form.kind), value: terms(least + rng.int(4 - least)) };
    const min = form.min ?? fields.length;
    const value: Record<string, Json> = {};
    for (const key of fields.slice(0, min + rng.int(fields.length - min + 1))) value[key] = generateDoc(gen, rng, depth + 1);
    return { type: kindType(form.kind), value };
  }
  const name = pick(rng, gen.calls);
  return { type: ["ops", ...name.split(".")], value: terms(name === "floor" || name === "neg" ? 1 : 1 + rng.int(3)) };
}

/** This function builds a random document of an index step or a filter step. A reference gets no literal key, because it has no text. */
function indexDoc(gen: Generator, rng: Random, depth: number): Json {
  const term = generateDoc(gen, rng, depth + 1);
  if (rng.int(3) === 0) return { type: ["ops", "pluck"], value: [term, ...["b", "c-d"].slice(0, rng.int(3))] };
  const key = rng.int(2) === 0 ? pick<Json>(rng, ["b", "c d", 0, 2]) : generateDoc(gen, rng, depth + 1);
  const read = typeof term === "object" && term !== null && (term as { type?: unknown }).type === "ref";
  return { type: ["ops", "at"], value: [term, read && (typeof key === "string" || typeof key === "number") ? term : key] };
}

/**
 * This function writes a document of a generator in another way with the same normal form: a type as a list or as a
 * reference, a literal in `lit`, an absent header, and a number that JSON does not write (SYNTAX.NORMAL-FORM).
 */
function loosened(rng: Random, value: Json, inside = false, names = false): unknown {
  const wrap = (item: unknown): unknown => (rng.int(5) === 0 ? { type: rng.int(2) === 0 ? "lit" : ["lit"], value: item } : item);
  if (Array.isArray(value)) return value.map((item) => loosened(rng, item, true));
  if (typeof value !== "object" || value === null) return inside ? wrap(value) : value;
  // The value of a document and the `bind` of a `let` have names as their keys, and `type` can be such a name.
  if (names || !isDoc(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, loosened(rng, item, true, names && key === "bind")]));
  const { type, value: held, name } = value as { readonly type: Json; readonly value: Json; readonly name?: string };
  const keys = Array.isArray(type) ? type : [type];
  const again = pick<Json>(rng, [type, type, keys, { type: "ref", value: ["world", ...keys] }]);
  const header = name === undefined ? (rng.int(6) === 0 ? { name: undefined, own: undefined } : {}) : { name };
  if (JSON.stringify(type) === '["ext","undefined"]') return { type: again, value: pick<Json>(rng, [null, 0, "x"]), ...header };
  // The name of a reference stays a text: a step document in the first place has no text.
  if (type === "ref") return { type: again, value: held, ...header };
  if (JSON.stringify(type) === '["ext","number"]' && name === undefined && rng.int(3) === 0) return wrap(Number(held));
  return { type: again, value: loosened(rng, held, false, true), ...header };
}

function isDoc(value: object): boolean {
  return Object.hasOwn(value, "type") && Object.hasOwn(value, "value");
}

/** This function builds a random document of one construct form: `record`, `let`, `fn` or `call`. */
function constructDoc(gen: Generator, rng: Random, depth: number): Json {
  const keys = gen.keys ?? [];
  const part = (): Json => generateDoc(gen, rng, depth + 1);
  const choice = rng.int(4);
  if (choice === 0) return { type: "record", value: namedValue(gen, rng, depth, keys) };
  if (choice === 1) return { type: "let", value: { bind: namedValue(gen, rng, depth, keys), body: part() } };
  if (choice === 2) return { type: "fn", value: { params: keys.filter(() => rng.int(4) === 0), body: part() } };
  return { type: "call", value: { fn: part(), args: Array.from({ length: rng.int(3) }, part) } };
}

/** This function builds the record of a form `named`: some of the keys, in a random order, each with a document. */
function namedValue(gen: Generator, rng: Random, depth: number, keys: readonly string[], data: readonly string[] = []): Json {
  const value: Record<string, Json> = {};
  const left = [...keys];
  for (let count = rng.int(left.length + 1); count > 0; count -= 1) {
    const [key] = left.splice(rng.int(left.length), 1) as [string];
    const item = data.includes(key) ? dataValue(gen, rng, depth + 1) : generateDoc(gen, rng, depth + 1);
    Object.defineProperty(value, key, { value: item, enumerable: true, writable: true, configurable: true });
  }
  return value;
}

/** This function builds the argument of a field of data (D177): a list, a record without the key `type`, or a document. */
function dataValue(gen: Generator, rng: Random, depth: number): Json {
  const choice = depth > 3 ? 0 : rng.int(3);
  if (choice === 0) return generateDoc(gen, rng, depth);
  const count = rng.int(3);
  if (choice === 1) return Array.from({ length: count }, () => dataValue(gen, rng, depth + 1));
  return Object.fromEntries(["op", "a b", "do"].slice(0, count).map((key) => [key, dataValue(gen, rng, depth + 1)]));
}

/** This function gives the documents in an argument of a field of data their envelopes. A literal in it stays its data (D177). */
function dataEnvelopes(profile: SyntaxProfile, value: Json): Json {
  if (Array.isArray(value)) return value.map((item) => dataEnvelopes(profile, item));
  if (typeof value !== "object" || value === null) return value;
  if (!Object.hasOwn(value, "type")) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, dataEnvelopes(profile, item)]));
  return withEnvelopes(profile, value, false);
}

/**
 * This function gives each literal in a place that takes a document its data envelope, as `parse` reads it (K159).
 * Such a place is the root, an argument that its form names in `wrap`, and the document after a header name. The
 * function uses no random numbers, thus the documents of the generator stay the same.
 */
function withEnvelopes(profile: SyntaxProfile, made: Json, place: boolean): Json {
  const kinds = profile.literals?.envelopes ?? {};
  const kindOf = (value: unknown): string | undefined =>
    typeof value === "string" ? kinds.text : typeof value === "boolean" ? kinds.bool : typeof value === "number" ? kinds.number : undefined;
  if (typeof made !== "object" || made === null || Array.isArray(made)) {
    const kind = place ? kindOf(made) : undefined;
    return kind === undefined ? made : { type: kindType(kind), value: made };
  }
  const envelope = made as { readonly type: Json; readonly value?: Json; readonly name?: string };
  if (envelope.type === "lit" && envelope.name !== undefined) {
    const kind = kindOf(envelope.value);
    return kind === undefined ? made : { type: kindType(kind), value: envelope.value as Json, name: envelope.name };
  }
  const form = (profile.calls?.forms ?? []).find((each) => JSON.stringify(kindType(each.kind)) === JSON.stringify(envelope.type));
  const wraps = (key: string): boolean => form?.wrap === true || (Array.isArray(form?.wrap) && form.wrap.includes(key));
  const value = envelope.value;
  let next: Json | undefined = value;
  if (Array.isArray(value)) next = value.map((item, index) => withEnvelopes(profile, item, wraps(String(index))));
  else if (typeof value === "object" && value !== null) {
    next = Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, form?.data?.includes(key) === true ? dataEnvelopes(profile, item) : withEnvelopes(profile, item, wraps(key))]),
    );
  }
  return next === value ? made : { ...made, value: next as Json };
}

/** This function builds a reference from `self` with a step document, for example the step `nearest` of a tree. */
function stepRef(gen: Generator, rng: Random, depth: number): Json {
  const made = generateDoc(gen, rng, depth + 1);
  const step = typeof made === "object" && made !== null && !Array.isArray(made) ? made : { type: "nearest", value: { type: "panel" } };
  return ref("self", "parent", step, ...(rng.int(2) === 0 ? ["width"] : []));
}

describe("the check of the standard profiles", () => {
  it("[SYNTAX.PROFILE-CHECK-CLEAN] gives no finding for the default, the standard and the world profile", () => {
    expect(checkSyntax({})).toEqual([]);
    expect(checkSyntax(STD_SYNTAX)).toEqual([]);
    expect(checkSyntax(WORLD_SYNTAX)).toEqual([]);
  });

  for (const [name, gen] of Object.entries(GENERATORS)) {
    it("[SYNTAX.PROFILE-CHECK-CLEAN] gives no finding for the profile of a generator: " + name, () => {
      expect(checkSyntax(gen.profile)).toEqual([]);
    });
  }
});

/** A profile with the parts of the GitHub expressions: index steps, the filter `.*`, `-` in names, calls without case. */
const STEPS: SyntaxProfile = {
  operators: [
    { symbol: "||", fixity: "infix", prec: 1, assoc: "flat", kind: "or" },
    { symbol: "&&", fixity: "infix", prec: 2, assoc: "flat", kind: "and" },
    { symbol: "==", fixity: "infix", prec: 3, assoc: "left", kind: "ops.eq" },
    { symbol: "!=", fixity: "infix", prec: 3, assoc: "left", kind: "ops.ne" },
    { symbol: "<", fixity: "infix", prec: 4, assoc: "left", kind: "ops.lt" },
    { symbol: "!", fixity: "prefix", prec: 5, kind: "ops.not" },
  ],
  literals: { strings: { quote: "'", escape: "double" }, words: { true: true, false: false, null: null }, hex: true },
  refs: { roots: [], dash: true, index: "ops.at", filter: "ops.pluck" },
  calls: { ops: ["contains", "startsWith", "fromJSON", "success"], caseless: true },
};

/** The generators of the round trip that came with SYNTAX.NORMAL-FORM: data with constructs in it, and steps with documents. */
const MORE_GENERATORS: Readonly<Record<string, Generator>> = {
  data: {
    ...(GENERATORS["constructs"] as Generator),
    profile: {
      ...STD_SYNTAX,
      calls: {
        forms: [
          ...(STD_SYNTAX.calls?.forms ?? []),
          { name: "with", kind: "with", args: "named", fields: ["clauses", "body"], data: ["clauses"] },
          { name: "use", kind: "use", fields: ["a", "b"], min: 1, data: ["b"] },
        ],
      },
    },
  },
  steps: {
    profile: STEPS,
    leaves: [0, 2.5, -3, 1e21, true, false, null, "", "a\"b'", NUMBERS["inf"] as Json, NUMBERS["nzero"] as Json, x, ref("names", "a-b"), ref("names", "a", 0, "b c")],
    calls: ["contains", "fromJSON"],
    index: true,
  },
};

describe("the index and filter steps of a profile", () => {
  const at = (term: Json, key: Json): Json => ({ type: ["ops", "at"], value: [term, key] });
  const pluck = (term: Json, ...keys: string[]): Json => ({ type: ["ops", "pluck"], value: [term, ...keys] });
  const a = ref("names", "a");

  it("[SYNTAX.INDEX] reads a literal key of a reference as a step, and each other key as the index kind", () => {
    expect(doc(STEPS, "matrix['node']")).toEqual(doc(STEPS, "matrix.node"));
    expect(doc(STEPS, "a[0].b")).toEqual(ref("names", "a", 0, "b"));
    expect(doc(STEPS, "a['b c']")).toEqual(ref("names", "a", "b c"));
    expect(doc(STEPS, "(a).b")).toEqual(ref("names", "a", "b"));
    expect(doc(STEPS, "fromJSON(x)[0]")).toEqual(at(op("fromJSON", x), 0));
    expect(doc(STEPS, "fromJSON(x).items[0]")).toEqual(at(at(op("fromJSON", x), "items"), 0));
    expect(doc(STEPS, "x[y].z")).toEqual(at(at(x, y), "z"));
    expect(doc(STEPS, "true[0] == 1")).toEqual(op("eq", at(true, 0), 1));
    expect(issue(STEPS, "a[]")).toMatchObject({ offset: 2, message: "A key is missing between the brackets." });
    expect(issue(STEPS, "a[*]")).toMatchObject({ offset: 2 });
    expect(issue(STEPS, "a[0")).toMatchObject({ offset: 1, message: "A closing bracket is missing." });
    expect(issue(STEPS, "a.")).toMatchObject({ offset: 2, message: "A name or * is missing after the dot." });
    expect(parse(STD_SYNTAX, "a[0]")).toMatchObject({ ok: false, issues: [{ offset: 1, length: 1, message: "The text continues after the expression." }] });
  });

  it("[SYNTAX.FILTER] reads a filter step with its later name steps, and an index step ends the filter", () => {
    expect(doc(STEPS, "github.event.commits.*.message")).toEqual(pluck(ref("names", "github", "event", "commits"), "message"));
    expect(doc(STEPS, "a.*.b.c")).toEqual(pluck(a, "b", "c"));
    expect(doc(STEPS, "a.*.b[0]")).toEqual(at(pluck(a, "b"), 0));
    expect(doc(STEPS, "a.*.b.*")).toEqual(pluck(pluck(a, "b")));
    expect(doc(STEPS, "a.* == 1")).toEqual(op("eq", pluck(a), 1));
    expect(parse(STD_SYNTAX, "a.*")).toMatchObject({ ok: false, issues: [{ offset: 2, length: 0, message: "A name is missing after the dot." }] });
  });

  it("[SYNTAX.DASH] puts a dash into a name after its first character", () => {
    expect(doc(STEPS, "repo.full-name")).toEqual(ref("names", "repo", "full-name"));
    expect(doc(STEPS, "a-b == 1")).toEqual(op("eq", ref("names", "a-b"), 1));
    expect(text(STEPS, ref("names", "a-b", "c-d"))).toBe("a-b.c-d");
    expect(text(STD_SYNTAX, ref("names", "a-b"))).toBe("`a-b`");
    expect(doc(STD_SYNTAX, "a-b")).toEqual(op("sub", a, ref("names", "b")));
  });

  it("[SYNTAX.CASELESS] reads a call name without case, and the document has the name of the list", () => {
    expect(doc(STEPS, "fromjson(x)")).toEqual(op("fromJSON", x));
    expect(doc(STEPS, "STARTSWITH(a, 'b')")).toEqual(op("startsWith", a, "b"));
    expect(text(STEPS, doc(STEPS, "FromJson(x).items"))).toBe("fromJSON(x).items");
    expect(issue(STEPS, "nope(1)")).toMatchObject({ offset: 0, message: "This syntax has no function nope." });
    expect(parse({ calls: { ops: ["fromJSON"] } }, "fromjson(x)")).toMatchObject({ ok: false, issues: [{ offset: 0, length: 8, message: "This syntax has no function fromjson." }] });
  });

  it("[SYNTAX.HEX] reads a hexadecimal number only when the profile has them", () => {
    expect(doc(STEPS, "a == 0xff")).toEqual(op("eq", a, 255));
    expect(doc(STEPS, "a == 0X1F")).toEqual(op("eq", a, 31));
    expect(parse(STD_SYNTAX, "0xff")).toMatchObject({ ok: false, issues: [{ offset: 1, length: 3, message: "The text continues after the expression." }] });
  });

  it("[SYNTAX.STEP-PRINT] writes each step so that parse reads the same document", () => {
    expect(text(STEPS, ref("names", "a", 0, "b c", "d"))).toBe("a[0]['b c'].d");
    expect(text(STEPS, at(op("fromJSON", x), "items"))).toBe("fromJSON(x).items");
    expect(text(STEPS, at(true, "k"))).toBe("true['k']");
    expect(text(STEPS, at(pluck(a, "b"), "c"))).toBe("a.*.b['c']");
    expect(text(STEPS, at({ type: "and", value: [a, x] }, 0))).toBe("(a && x)[0]");
    expect(text(STEPS, op("not", at(x, y)))).toBe("!x[y]");
    expect(print(STEPS, at(a, "b"))).toMatchObject({ ok: false, error: { code: "#VALUE!", place: [], reason: "This syntax reads a literal key of a reference as a step of the reference." } });
    expect(print(STEPS, pluck(a, "b c"))).toMatchObject({ ok: false, error: { code: "#VALUE!", place: [], reason: "Each key of a filter step is a name." } });
    for (const source of ["a && (b || c)", "x[inputs.key].y", "format-x.*.message", "fromJSON(a.b)[0].c", "a.*[0].*.b", "'it''s'[0]", "!(a == b)"]) {
      const first = doc(STEPS, source);
      expect(doc(STEPS, text(STEPS, first)), source).toEqual(first);
    }
  });

  it("[SYNTAX.STEP-PRINT] gives the same document back for 2000 seeded documents with steps", () => {
    const leaves: Json[] = [x, y, a, ref("names", "a-b"), ref("names", "a", 0), ref("names", "a", "b c"), ref("names", "true"), 1, 0.5, "s", "it's", true, null];
    // A literal key of a reference reads as a step of the reference, thus such an index has no text.
    const index = (term: Json, key: Json): Json => (typeof key === "string" || typeof key === "number") && typeof term === "object" && term !== null && !Array.isArray(term) && (term as Readonly<Record<string, Json>>)["type"] === "ref" ? at(term, x) : at(term, key);
    const build = (rng: Random, depth: number): Json => {
      const choice = depth > 3 ? 0 : rng.int(7);
      const sub = (): Json => build(rng, depth + 1);
      if (choice === 0) return pick(rng, leaves);
      if (choice === 1) return { type: pick(rng, ["and", "or"]), value: [sub(), sub(), ...(rng.int(2) === 0 ? [sub()] : [])] };
      if (choice === 2) return op(pick(rng, ["eq", "ne", "lt"]), sub(), sub());
      if (choice === 3) return op(pick(rng, ["not", "fromJSON"]), sub());
      if (choice === 4) return index(sub(), pick(rng, [0, 2, "k", "b c", x]));
      if (choice === 5) return index(sub(), sub());
      return pluck(sub(), ...["k", "full-name"].slice(0, rng.int(3)));
    };
    let printed = 0;
    for (let seed = 1; seed <= scaled(2000); seed += 1) {
      const made = build(random(seedAt(seed)), 0);
      if (typeof made !== "object" || made === null || Array.isArray(made)) continue;
      const result = print(STEPS, made);
      if (!result.ok) continue;
      printed += 1;
      expect(doc(STEPS, result.value), `${String(seed)}: ${result.value}`).toEqual(made);
    }
    expect(printed).toBeGreaterThan(1000);
  });

  it("[SYNTAX.STEP-PROFILE] refuses a profile whose steps take the text or the kind of another part", () => {
    const reason = (profile: SyntaxProfile): unknown => checkSyntax(profile)[0];
    expect(reason({ refs: { filter: "ops.pluck" } })).toMatchObject({ code: "invalid", reason: "A filter step needs an index step." });
    expect(reason({ ...STD_SYNTAX, refs: { dash: true } })).toMatchObject({ code: "invalid" });
    expect(reason({ ...STD_SYNTAX, refs: { index: "ops.add" } })).toMatchObject({ code: "invalid" });
    expect(reason({ refs: { index: "ops.at", filter: "ops.at" } })).toMatchObject({ code: "invalid" });
    expect(reason({ calls: { caseless: true } })).toMatchObject({ code: "invalid" });
    expect(reason({ calls: { ops: ["fromJSON", "fromJson"], caseless: true } })).toMatchObject({ code: "invalid" });
  });

  /** A profile like the formula language of a renderer (D291): each literal of JSON, `$` in names, one name for each call and pairs. */
  const CELLS: SyntaxProfile = {
    operators: [
      { symbol: "<", fixity: "infix", prec: 1, kind: "ops.<" },
      { symbol: "+", fixity: "infix", prec: 2, kind: "ops.+" },
      { symbol: "-", fixity: "infix", prec: 2, kind: "ops.-" },
      { symbol: "*", fixity: "infix", prec: 3, kind: "ops.*" },
    ],
    literals: { data: true, signed: "words", words: { true: true, false: false, null: null, undefined: undefined, NaN: Number.NaN, Infinity: Number.POSITIVE_INFINITY } },
    refs: { bare: "world", roots: [], dollar: true },
    calls: {
      quoted: true,
      forms: [
        { name: "if", kind: "if", fields: ["test", "then", "else"], min: 2 },
        { name: "fn", kind: "fn", fields: ["params", "body"] },
        { name: "record", kind: "record", args: "pairs" },
      ],
    },
  };
  const w = (...path: Json[]): Json => ref("world", ...path);

  it("[SYNTAX.DATA-LITERAL] reads and writes a list and a record of data as one literal", () => {
    expect(doc(CELLS, '{"k": [1, null, -2], "a b": {"t": "x"}}')).toEqual({ k: [1, null, -2], "a b": { t: "x" } });
    for (const source of ["[]", "{}", '[1, "a", [true]]', '{"k": {"j": null}}', 'get([1], {"a": 1})', '[1] + {"a": 2}']) expect(text(CELLS, doc(CELLS, source)), source).toBe(source);
    // A record with the shape of a document stays data, because its literal has the envelope lit.
    expect(doc(CELLS, '{"type": "lit", "value": 1}')).toEqual({ type: "lit", value: { type: "lit", value: 1 } });
    expect(text(CELLS, { type: "lit", value: { type: "lit", value: 1 } })).toBe('{"type": "lit", "value": 1}');
    const own = doc(CELLS, '{"__proto__": 1}') as object;
    expect([Object.keys(own), Object.getPrototypeOf(own)]).toEqual([["__proto__"], Object.prototype]);
    // An item is data, thus a reference, a word that JSON cannot write and a sum are issues at their place.
    const item = "Each item of a literal of data is a literal that JSON writes, not a document.";
    expect(issue(CELLS, "[1, x]")).toEqual({ offset: 4, length: 1, message: item });
    expect(issue(CELLS, "[NaN]")).toEqual({ offset: 1, length: 3, message: item });
    expect(issue(CELLS, "[1 + 2]")).toMatchObject({ offset: 3, message: 'A "," or a closing bracket is missing.' });
    expect(issue(CELLS, "{a: 1}")).toEqual({ offset: 1, length: 1, message: 'Each entry of a record of data is a text, a ":" and a literal.' });
    expect(issue(CELLS, '{"a": 1, "a": 2}')).toEqual({ offset: 9, length: 3, message: "The record of data has the key a two times." });
    expect(issue(CELLS, "[1, 2")).toEqual({ offset: 0, length: 1, message: "A closing bracket is missing." });
    expect(issues(CELLS, "f([1, x, 2], [y])").map(([offset]) => offset)).toEqual([6, 14]);
    expect(issue({ ...CELLS, maxDepth: 8 }, `${"[".repeat(9)}${"]".repeat(9)}`)).toMatchObject({ message: "The text is deeper than 8 levels." });
    expect(print(CELLS, [Number.NaN])).toMatchObject({ ok: false, error: { code: "#VALUE!", reason: "This syntax has no text for a list or a record literal." } });
    // Without the field, a list has no text. The field needs the texts, and it takes the braces.
    expect(print(STD_SYNTAX, [1])).toMatchObject({ ok: false, error: { code: "#VALUE!", reason: "This syntax has no text for a list or a record literal." } });
    expect(parse(STD_SYNTAX, "[1]")).toMatchObject({ ok: false, issues: [{ offset: 0, length: 1, message: 'The text "[" cannot start a term.' }] });
    expect(() => parse({ literals: { data: true, strings: false } }, "1")).toThrow("need the texts");
    expect(() => parse({ literals: { data: true }, constructs: { record: "record" } }, "1")).toThrow("construct form record");
  });

  it("[SYNTAX.QUOTED-CALL] reads the name of a call as one name, and a name in backticks is always an operation", () => {
    expect(doc(CELLS, "`+`(1, 2, 3)")).toEqual(op("+", 1, 2, 3));
    expect(doc(CELLS, "`a.b`(1)")).toEqual(op("a.b", 1));
    expect(doc(CELLS, "`if`(x)")).toEqual(op("if", w("x")));
    expect(doc(CELLS, "$f(1)")).toEqual(op("$f", 1));
    expect(text(CELLS, op("+", 1, 2))).toBe("1 + 2");
    for (const source of ["`+`(1, 2, 3)", "`-`(x)", "`a.b`(1)", "`if`(x)", "``()", "true(1)", "$f()", "if(x, 1)"]) expect(text(CELLS, doc(CELLS, source)), source).toBe(source);
    expect(issue(CELLS, "a.b(1)")).toEqual({ offset: 0, length: 3, message: "The name of a call has no dots. Write the name in backticks." });
    expect(issue({ calls: { quoted: true, ops: ["max"] } }, "`min`(1)")).toEqual({ offset: 0, length: 5, message: "This syntax has no function min." });
    expect(print({ calls: { quoted: true, ops: ["max"] } }, op("min", 1))).toMatchObject({ ok: false, error: { code: "#VALUE!", reason: "This syntax has no text for the kind ops.min." } });
    // Without the field, a name in backticks names no call.
    expect(parse(STD_SYNTAX, "`f`(1)")).toMatchObject({ ok: false, issues: [{ offset: 0, length: 3, message: "Each key of the name of a call is a plain name." }] });
    expect(() => parse({ calls: { quoted: true, forms: [{ name: "a.b", kind: "k" }] } }, "1")).toThrow("one name in this syntax");
  });

  it("[SYNTAX.PAIRS] a form with pairs reads a text and a document in turn into a record", () => {
    const source = 'record("a", 1, "b c", x + 1)';
    expect(doc(CELLS, source)).toEqual({ type: "record", value: { a: 1, "b c": op("+", w("x"), 1) } });
    expect(text(CELLS, doc(CELLS, source))).toBe(source);
    expect(doc(CELLS, "record()")).toEqual({ type: "record", value: {} });
    const turn = "The arguments of the form record are a text and a document in turn.";
    expect(issue(CELLS, 'record("a")')).toEqual({ offset: 7, length: 3, message: turn });
    expect(issue(CELLS, "record(a, 1)")).toEqual({ offset: 7, length: 1, message: turn });
    expect(issue(CELLS, 'record("a", 1, "a", 2)')).toEqual({ offset: 15, length: 3, message: "The form record has the field a two times." });
    const box: SyntaxProfile = { literals: { envelopes: { number: "number" } }, calls: { forms: [{ name: "box", kind: "box", args: "pairs", fields: ["w", "h"], wrap: ["w"] }] } };
    expect(doc(box, 'box("w", 1, "h", 2)')).toEqual({ type: "box", value: { w: { type: "number", value: 1 }, h: 2 } });
    expect(text(box, doc(box, 'box("w", 1, "h", 2)'))).toBe('box("w", 1, "h", 2)');
    expect(issue(box, 'box("x", 1)')).toEqual({ offset: 4, length: 3, message: "The form box has no field x." });
    expect(print({ ...box, literals: { strings: false } }, { type: "box", value: { w: x } })).toMatchObject({ ok: false, error: { code: "#VALUE!", reason: "This syntax has no texts for the keys of the form." } });
    expect(() => parse({ calls: { forms: [{ name: "f", kind: "f", args: "pairs", min: 1 }] } }, "1")).toThrow("takes no min");
    expect(() => parse({ calls: { forms: [{ name: "f", kind: "f", args: "pairs", fields: ["a"], data: ["a"] }] } }, "1")).toThrow("takes no data");
  });

  it("[SYNTAX.DOLLAR] puts a dollar sign into a name", () => {
    expect(doc(CELLS, "$a.b$ + _$1")).toEqual(op("+", w("$a", "b$"), w("_$1")));
    expect(text(CELLS, w("$a", "b$"))).toBe("$a.b$");
    expect(text(STD_SYNTAX, ref("names", "$a"))).toBe("`$a`");
    expect(parse(STD_SYNTAX, "$a")).toMatchObject({ ok: false, issues: [{ offset: 0, length: 1, message: 'The text "$" cannot start a term.' }] });
    expect(doc({ refs: { dollar: true, dash: true } }, "$a-b")).toEqual(ref("names", "$a-b"));
    // A word operator does not read the start of a name with a dollar sign.
    expect(parse({ ...STD_SYNTAX, refs: { dollar: true } }, "a and$ b")).toMatchObject({ ok: false, issues: [{ offset: 2, length: 4, message: "The text continues after the expression." }] });
  });

  it("[SYNTAX.SIGNED-WORD] a minus sign can stand before a space and before the word of a number", () => {
    const minus = { type: ["ext", "number"], value: "-Infinity" };
    expect([doc(CELLS, "-Infinity"), doc(CELLS, "- Infinity"), doc(CELLS, "- 3"), doc(CELLS, "a - -3")]).toEqual([minus, minus, -3, op("-", w("a"), -3)]);
    expect(text(CELLS, minus)).toBe("-Infinity");
    expect(issue(CELLS, "-x")).toEqual({ offset: 0, length: 1, message: "A minus sign is valid only before a number. For another value, write 0 - x." });
    expect(issue({ literals: { signed: "words" } }, "-")).toEqual({ offset: 0, length: 1, message: "A minus sign is valid only before a number." });
    expect(() => parse({ ...STD_SYNTAX, literals: { signed: "words" } }, "1")).toThrow("takes the text of the minus sign");
    // Without the field, the documents stay the same.
    expect(doc(STD_SYNTAX, "-Infinity")).toEqual(op("neg", { type: ["ext", "number"], value: "Infinity" }));
    expect(text(STD_SYNTAX, minus)).toBe("-1e999");
  });

  it("[SYNTAX.DIGITS-STEP] a step of digits that a number does not write again stays a text", () => {
    expect(doc(STD_SYNTAX, "a.0.10")).toEqual(ref("names", "a", 0, 10));
    expect(doc(STD_SYNTAX, "a.007.12345678901234567890")).toEqual(ref("names", "a", "007", "12345678901234567890"));
    expect(text(STD_SYNTAX, ref("names", "a", "007"))).toBe("a.`007`");
  });

  it("[SYNTAX.DECIMAL] keeps the exact text of a number in a document of the kind", () => {
    const exact: SyntaxProfile = { ...STD_SYNTAX, literals: { decimal: "dec", hex: true, words: { Infinity: Number.POSITIVE_INFINITY } }, refs: { index: "ops.at" } };
    const dec = (value: string): Json => ({ type: "dec", value });
    expect(checkSyntax(exact)).toEqual([]);
    expect(doc(exact, "0.10 + 9007199254740993")).toEqual(op("add", dec("0.10"), dec("9007199254740993")));
    expect([doc(exact, "-2.50"), doc(exact, "1e3"), doc(exact, "0xfF")]).toEqual([dec("-2.50"), dec("1e3"), dec("0xfF")]);
    expect(doc(exact, "total = 1.0")).toEqual({ ...(dec("1.0") as object), name: "total" });
    expect(doc(exact, "a[1]")).toEqual(op("at", ref("names", "a"), dec("1")));
    for (const source of ["0.10 + 1.0", "-2.50", "1e3 * 0xfF", "total = 1.0", "a[1]", "-(5)", "list(1, 0)", "Infinity"]) expect(text(exact, doc(exact, source)), source).toBe(source);
    // The sign of the option "words" goes into the text.
    const signed: SyntaxProfile = { literals: { decimal: "dec", signed: "words", words: { Infinity: Number.POSITIVE_INFINITY } } };
    expect([doc(signed, "- 0.10"), doc(signed, "-Infinity")]).toEqual([dec("-0.10"), { type: ["ext", "number"], value: "-Infinity" }]);
    expect(text(signed, dec("-0.10"))).toBe("-0.10");
    // A bare number, and a text that is not a number, have no text.
    for (const value of [dec("01"), dec("1."), dec("+1"), dec("x"), dec(""), { type: "dec", value: 1 }]) expect(print(exact, value), JSON.stringify(value)).toMatchObject({ ok: false, error: { code: "#VALUE!", reason: "The value of a decimal is not the text of a number." } });
    for (const value of [1, { type: ["ext", "number"], value: "-Infinity" }, { type: ["ext", "number"], value: "-0" }]) expect(print(exact, value), JSON.stringify(value)).toMatchObject({ ok: false, error: { code: "#VALUE!", reason: expect.stringContaining("This syntax has no text for the literal") as string } });
    expect(print({ literals: { decimal: "dec" } }, dec("0xff"))).toMatchObject({ ok: false, error: { code: "#VALUE!", reason: "The value of a decimal is not the text of a number." } });
    expect(print({ literals: { decimal: "dec", signed: false } }, dec("-1"))).toMatchObject({ ok: false, error: { code: "#VALUE!", reason: "This syntax has no text for a decimal with a minus sign." } });
    // The kind has one use, and a number has one rule.
    expect(() => parse({ literals: { decimal: "dec", numbers: false } }, "1")).toThrow("needs the numbers");
    expect(() => parse({ literals: { decimal: "dec", data: true } }, "1")).toThrow("takes no literals of data");
    expect(() => parse({ literals: { decimal: "dec", envelopes: { number: "number" } } }, "1")).toThrow("takes no literals of data");
    expect(() => parse({ ...STD_SYNTAX, literals: { decimal: "ops.add" } }, "1")).toThrow('The kind "ops.add" of a decimal has an operator');
  });

  it("[SYNTAX.ROUNDTRIP] gives the same document back for 2000 seeded documents with literals of data and pairs", () => {
    expect(checkSyntax(CELLS)).toEqual([]);
    const data: Json[] = [1, -2, "s", "`\"", true, null, [], {}, [1, ["a"]], { a: [null], "b c": { type: "x" } }];
    const leaves: Json[] = [...data, { type: "lit", value: { type: "x", value: 1 } }, w("$x"), w("a", "b c", 0), w("true"), w("if"), { type: ["ext", "number"], value: "-Infinity" }, { type: ["ext", "undefined"], value: null }];
    const build = (rng: Random, depth: number): Json => {
      const choice = depth > 3 ? 0 : rng.int(6);
      const sub = (): Json => build(rng, depth + 1);
      if (choice === 0) return pick(rng, leaves);
      if (choice === 1) return op(pick(rng, ["<", "+", "-", "*"]), sub(), sub());
      if (choice === 2) return op(pick(rng, ["+", "f", "a.b", "if", "record", "true", "$f", "", "a b"]), ...Array.from({ length: rng.int(4) }, sub));
      if (choice === 3) return { type: "record", value: rng.int(2) === 0 ? { a: sub(), "b c": sub() } : {} };
      if (choice === 4) return { type: "if", value: { test: sub(), then: sub(), ...(rng.int(2) === 0 ? { else: sub() } : {}) } };
      return { type: "fn", value: { params: ["x"], body: sub() } };
    };
    for (let seed = 1; seed <= 2000; seed += 1) {
      const made = build(random(seed), 0);
      expect(doc(CELLS, text(CELLS, made)), `${String(seed)}: ${text(CELLS, made)}`).toEqual(made);
    }
  });
});
