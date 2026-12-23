import { describe, expect, it } from "vitest";
import { floorOf, seedAt } from "./corpus.test-support.ts";
import { type Json, type Random, type SyntaxProfile, type SyntaxSpan, checkSyntax, docEquals, parse, parseSpans, print, random, spanAt } from "./index.ts";

/** This profile is the syntax of a formula language of tables: Unicode names, `[Unit price]`, `row(-1).cost` and words without case (D382). */
const SHEET: SyntaxProfile = {
  caseless: true,
  literals: { signed: false, numbers: "loose", strings: { quote: '"', escape: "double" }, words: { true: true, false: false } },
  refs: { bare: "names", roots: ["this", "parent"], unicode: true, quotes: "brackets", index: "ops.at", call: "ops.step" },
  operators: [
    { symbol: "UNTIL", kind: "ops.until", fixity: "prefix", prec: 1 },
    { symbol: "WHERE", kind: "ops.where", fixity: "infix", prec: 1 },
    { symbol: "=", kind: "ops.eq", fixity: "infix", prec: 2 },
    { symbol: "<>", kind: "ops.ne", fixity: "infix", prec: 2 },
    { symbol: "<", kind: "ops.lt", fixity: "infix", prec: 2 },
    { symbol: "<=", kind: "ops.le", fixity: "infix", prec: 2 },
    { symbol: ">", kind: "ops.gt", fixity: "infix", prec: 2 },
    { symbol: ">=", kind: "ops.ge", fixity: "infix", prec: 2 },
    { symbol: "&", kind: "ops.concat", fixity: "infix", prec: 3 },
    { symbol: "+", kind: "ops.add", fixity: "infix", prec: 4 },
    { symbol: "-", kind: "ops.sub", fixity: "infix", prec: 4 },
    { symbol: "*", kind: "ops.mul", fixity: "infix", prec: 5 },
    { symbol: "/", kind: "ops.div", fixity: "infix", prec: 5 },
    { symbol: "^", kind: "ops.pow", fixity: "infix", prec: 6 },
    { symbol: "-", kind: "ops.neg", fixity: "prefix", prec: 7 },
    { symbol: ":", kind: "ops.range", fixity: "infix", prec: 8 },
  ],
  calls: { ops: true },
};

const ref = (...path: Json[]): Json => ({ type: "ref", value: path });
const name = (...path: Json[]): Json => ref("names", ...path);
const op = (key: string, ...args: Json[]): Json => ({ type: ["ops", key], value: args });

function doc(text: string, profile: SyntaxProfile = SHEET): Json {
  const result = parse(profile, text);
  if (!result.ok) throw new Error(`${text}: ${JSON.stringify(result.issues)}`);
  return result.doc;
}

function text(value: Json, profile: SyntaxProfile = SHEET): string {
  const result = print(profile, value);
  if (!result.ok) throw new Error(`${JSON.stringify(value)}: ${result.error.reason}`);
  return result.value;
}

function issue(source: string, profile: SyntaxProfile = SHEET): unknown {
  const result = parse(profile, source);
  return result.ok ? result.doc : result.issues[0];
}

function pick<T>(rng: Random, items: readonly T[]): T {
  return items[rng.int(items.length)] as T;
}

/** This function gives the text of a part of a formula, by the place of the part. */
function slice(source: string, place: readonly (string | number)[], profile: SyntaxProfile = SHEET): string {
  const result = parseSpans(profile, source);
  if (!result.ok) throw new Error(`${source}: ${JSON.stringify(result.issues)}`);
  const span = spanAt(result.spans, place);
  return source.slice(span.offset, span.offset + span.length);
}

describe("the syntax of a formula language of tables", () => {
  it("[SYNTAX.UNICODE] puts each letter and digit of Unicode into a name", () => {
    expect(doc("größe * 2")).toEqual(op("mul", name("größe"), 2));
    expect(doc("this.名前")).toEqual(ref("this", "名前"));
    expect(doc("MÉDIANE(x1)")).toEqual(op("MÉDIANE", name("x1")));
    expect(text(name("größe"))).toBe("größe");
    // Without the option, the letter ends the name.
    expect(parse({}, "größe")).toMatchObject({ ok: false, issues: [{ offset: 2 }] });
    expect(text(name("größe"), {})).toBe("`größe`");
    // The options for a dash and a dollar sign work with it.
    const both: SyntaxProfile = { refs: { unicode: true, dash: true, dollar: true } };
    expect(checkSyntax(both)).toEqual([]);
    expect(doc("$é-ü", both)).toEqual(name("$é-ü"));
  });

  it("[SYNTAX.BRACKET-NAME] reads a name between brackets, and writes a name that is not plain so", () => {
    expect(doc("[Unit price] * qty")).toEqual(op("mul", name("Unit price"), name("qty")));
    expect(doc("this.[Unit price]")).toEqual(ref("this", "Unit price"));
    expect(doc("[ a ]")).toEqual(name("a"));
    expect(doc("[true]")).toEqual(name("true"));
    expect(doc("row(-1).[Unit price]")).toEqual(op("at", op("row", op("neg", 1)), "Unit price"));
    expect(text(name("Unit price"))).toBe("[Unit price]");
    expect(text(name("WHERE"))).toBe("[WHERE]");
    expect(text(ref("this", "a b", "c"))).toBe("this.[a b].c");
    expect(text(op("at", op("row", 1), "a b"))).toBe("row(1).[a b]");
    expect(issue("[a")).toMatchObject({ offset: 0, length: 2, message: "A closing bracket is missing." });
    expect(issue("[ ] + 1")).toMatchObject({ offset: 0, length: 3, message: "A name is missing between the brackets." });
    expect(issue("`a`")).toMatchObject({ offset: 0 });
    for (const lost of ["a]b", " a", ""]) expect(print(SHEET, name(lost)), lost).toMatchObject({ ok: false, error: { code: "#VALUE!" } });
  });

  it("[SYNTAX.BRACKET-NAME] gives an error for a key, a parameter and a name of a form without a text", () => {
    const made: SyntaxProfile = { refs: { quotes: "brackets" }, constructs: { fn: "fn" }, calls: { forms: [{ name: "pick", kind: "pick", args: "named" }] } };
    expect(checkSyntax(made)).toEqual([]);
    const error = { ok: false, error: { code: "#VALUE!", reason: "This syntax has no text for the name a]b." } };
    expect(print(made, { type: "fn", value: { params: ["a]b"], body: 1 } })).toMatchObject(error);
    expect(print(made, { type: "pick", value: { "a]b": 1 } })).toMatchObject(error);
    expect(text({ type: "pick", value: { "a b": 1 } }, made)).toBe("pick([a b]: 1)");
  });

  it("[SYNTAX.LOOSE-NUMBER] reads a number that starts with its point or with a zero", () => {
    expect([doc(".5"), doc("007"), doc("1.50e2"), doc("0.5")]).toEqual([0.5, 7, 150, 0.5]);
    expect(doc("a+.5")).toEqual(op("add", name("a"), 0.5));
    expect(text(0.5)).toBe("0.5");
    expect(parse({}, ".5")).toMatchObject({ ok: false, issues: [{ offset: 0, length: 1 }] });
    expect(parse({}, "007")).toMatchObject({ ok: false, issues: [{ offset: 1, length: 2 }] });
    // An exact decimal keeps the text of the user.
    const exact: SyntaxProfile = { literals: { decimal: "dec", numbers: "loose" } };
    expect(doc(".50 ", exact)).toEqual({ type: "dec", value: ".50" });
    expect(text({ type: "dec", value: ".50" }, exact)).toBe(".50");
  });

  it("[SYNTAX.WORD-CASE] reads each word of the profile without case, and the document has the word of the profile", () => {
    expect([doc("TRUE"), doc("False")]).toEqual([true, false]);
    expect(doc("THIS.cost")).toEqual(ref("this", "cost"));
    expect(doc("a where b")).toEqual(op("where", name("a"), name("b")));
    expect(doc("until a")).toEqual(op("until", name("a")));
    expect(doc("Cost")).toEqual(name("Cost"));
    expect(text(op("where", name("a"), name("b")))).toBe("a WHERE b");
    // A name that is a word in another case goes between brackets.
    expect(text(name("Where"))).toBe("[Where]");
    expect(text(name("TRUE"))).toBe("[TRUE]");
    expect(() => parse({ caseless: true, literals: { words: { on: true, ON: false } } }, "1")).toThrow('The words "on" and "ON" differ only in case.');
  });

  it("[SYNTAX.CALL-STEP] reads a call after a dot as a step, and writes it so", () => {
    expect(doc("table(\"parts\").row(\"bolt\").cost")).toEqual(op("at", op("step", op("table", "parts"), op("row", "bolt")), "cost"));
    expect(doc("this.row(1).cost")).toEqual(op("at", op("step", ref("this"), op("row", 1)), "cost"));
    expect(doc("a.b.f (x).c")).toEqual(op("at", op("step", name("a", "b"), op("f", name("x"))), "c"));
    expect(text(doc("this.row(1).cost"))).toBe("this.row(1).cost");
    expect(text(op("step", op("add", 1, 2), op("f")))).toBe("(1 + 2).f()");
    expect(print(SHEET, op("step", name("a"), 1))).toMatchObject({ ok: false, error: { reason: "The second part of a call step is a call with a plain name." } });
    // Without the option, the name before the parentheses has dots.
    expect(doc("a.b(1)", { calls: { ops: true } })).toEqual({ type: ["ops", "a", "b"], value: [1] });
    expect(() => parse({ refs: { call: "ops.step" } }, "1")).toThrow("A call step needs an index step.");
    expect(() => parse({ refs: { call: "ops.step", index: "ops.at", fields: false } }, "1")).toThrow("A call step needs the field steps.");
    expect(() => parse({ refs: { call: "ops.step", index: "ops.at" }, calls: { forms: [{ name: "a.b", kind: "ab" }] } }, "1")).toThrow('The call form "a.b" has dots');
    expect(() => parse({ refs: { quotes: "brackets" }, literals: { data: true } }, "1")).toThrow("The names between brackets take the text of a list of data.");
    expect(() => parse({ refs: { quotes: "brackets" }, operators: [{ symbol: "[", kind: "ops.x", fixity: "infix", prec: 1 }] }, "1")).toThrow('The operator "[" takes the text of a name between brackets.');
  });

  it("[SYNTAX.PARSE] reads the operators in the order of a spreadsheet", () => {
    expect(doc("-2 ^ 2")).toEqual(op("pow", op("neg", 2), 2));
    expect(doc("2 ^ 3 ^ 2")).toEqual(op("pow", op("pow", 2, 3), 2));
    expect(doc("SUM(children.cost WHERE qty > 0, cost)")).toEqual(op("SUM", op("where", name("children", "cost"), op("gt", name("qty"), 0)), name("cost")));
    expect(doc("SUM(B2:D4)")).toEqual(op("SUM", op("range", name("B2"), name("D4"))));
    expect(doc('"a""b" & x')).toEqual(op("concat", 'a"b', name("x")));
  });

  it("[SYNTAX.SPANS] gives the text of each part by the place of an error", () => {
    const source = " 1 + SUM( this.row(-1).[Unit price] , (a * b) ) ";
    expect(slice(source, [])).toBe("1 + SUM( this.row(-1).[Unit price] , (a * b) )");
    expect(slice(source, [0])).toBe("1");
    expect(slice(source, [1])).toBe("SUM( this.row(-1).[Unit price] , (a * b) )");
    expect(slice(source, [1, 0])).toBe("this.row(-1).[Unit price]");
    expect(slice(source, [1, 0, 0])).toBe("this.row(-1)");
    expect(slice(source, [1, 0, 0, 0])).toBe("this");
    expect(slice(source, [1, 0, 0, 1])).toBe("row(-1)");
    expect(slice(source, [1, 0, 0, 1, 0, 0])).toBe("1");
    expect(slice(source, [1, 0, 1])).toBe("[Unit price]");
    expect(slice(source, [1, 1])).toBe("(a * b)");
    expect(slice(source, [1, 1, 1])).toBe("b");
    // A key without a span gives the nearest part around it.
    expect(slice(source, [1, 1, 7, "x"])).toBe("(a * b)");
    expect(slice(source, [1, 1, "constructor"])).toBe("(a * b)");
    // The path of a reference starts with the scope of the bare names, and that scope has no text.
    expect(slice("a.b.[c d]", [3])).toBe("[c d]");
    expect(slice("a.b.[c d]", [0])).toBe("a.b.[c d]");
    // A problem gives the same issues as `parse`.
    for (const bad of ["1 +", "f(", "[x", "a b"]) expect(parseSpans(SHEET, bad), bad).toEqual(parse(SHEET, bad));
  });

  it("[SYNTAX.SPANS] gives the places of the keys of a construct, a form and a list of data", () => {
    const made: SyntaxProfile = {
      literals: { data: true },
      constructs: { fn: "fn", call: "call", let: "let" },
      calls: { forms: [{ name: "pick", kind: "pick", args: "named" }, { name: "if", kind: "if", fields: ["test", "then", "else"], min: 2 }] },
    };
    expect(checkSyntax(made)).toEqual([]);
    const read = (source: string, ...place: (string | number)[]): string => slice(source, place, made);
    expect(read("if(a, b , c)", "else")).toBe("c");
    expect(read("pick(k: f, m: 2 )", "m")).toBe("2");
    expect(read("(p, q) => p", "body")).toBe("p");
    expect(read("(p, q) => p", "params", 1)).toBe("q");
    expect(read("(p, q) => p", "params")).toBe("p, q");
    expect(read("let { k: 1 } in k", "bind", "k")).toBe("1");
    expect(read("let { k: 1 } in k", "body")).toBe("k");
    expect(read("(f)(1, 22)", "args", 1)).toBe("22");
    expect(read("(f)(1, 22)", "fn")).toBe("(f)");
  });

  it("[SYNTAX.SPANS] gives the document of parse, and each part reads alone as the same document", () => {
    const sources = build(400);
    let parts = 0;
    for (const made of sources) {
      const source = text(made);
      const result = parseSpans(SHEET, source);
      if (!result.ok) throw new Error(source);
      expect(result.doc, source).toEqual(made);
      expect(result.spans.offset + result.spans.length, source).toBe(source.length);
      const visit = (value: Json, span: SyntaxSpan): void => {
        const envelope = value as { readonly type: Json; readonly value: readonly Json[] };
        const inside = typeof value === "object" && value !== null && !Array.isArray(value);
        if (!inside) return;
        for (const [key, part] of Object.entries(span.parts ?? {})) {
          expect(part.offset >= span.offset && part.offset + part.length <= span.offset + span.length, source).toBe(true);
          const child = envelope.value[Number(key)] as Json;
          // A key of a path or of a step is a name, not an expression.
          if (envelope.type === "ref" || (docEquals(envelope.type, ["ops", "at"]) && key === "1")) continue;
          const words = source.slice(part.offset, part.offset + part.length);
          expect(doc(words), `${source}: ${words}`).toEqual(child);
          parts += 1;
          visit(child, part);
        }
      };
      visit(made, result.spans);
    }
    expect(parts).toBeGreaterThan(floorOf(400));
  });

  it("[SYNTAX.SPAN] each span of a cut or a damaged formula of tables is inside the text", () => {
    const rng = random(seedAt(7));
    for (const made of build(300)) {
      const source = text(made);
      const at = rng.int(source.length + 1);
      for (const bad of [source.slice(0, at), source.slice(0, at) + pick(rng, ["[", "]", ")", '"', ".", "#"]) + source.slice(at)]) {
        const result = parseSpans(SHEET, bad);
        expect(result.ok ? { ok: true, doc: result.doc } : result, bad).toEqual(parse(SHEET, bad));
        if (result.ok) continue;
        for (const found of result.issues) expect(found.offset >= 0 && found.offset + found.length <= bad.length, bad).toBe(true);
      }
    }
  });

  it("[SYNTAX.ROUNDTRIP] gives the same document back for 2000 seeded documents of tables", () => {
    expect(checkSyntax(SHEET)).toEqual([]);
    for (const made of build(2000)) expect(doc(text(made)), text(made)).toEqual(made);
  });
});

/** This function makes seeded documents of the profile. */
function build(count: number): Json[] {
  const leaves: Json[] = [name("a"), name("größe"), name("Unit price"), name("true"), name("Where"), ref("this"), ref("this", "a b"), ref("parent", "x"), name("children", "cost"), 1, 0.5, 7, "s", 'q"', true, false];
  const make = (rng: Random, depth: number): Json => {
    const choice = depth > 3 ? 0 : rng.int(6);
    const sub = (): Json => make(rng, depth + 1);
    if (choice === 0) return pick(rng, leaves);
    if (choice === 1) return op(pick(rng, ["neg", "until"]), sub());
    if (choice === 2) return op(pick(rng, ["eq", "where", "add", "sub", "mul", "pow", "concat", "range"]), sub(), sub());
    if (choice === 3) return op(pick(rng, ["SUM", "row", "Größe"]), ...Array.from({ length: rng.int(3) }, sub));
    if (choice === 4) return op("at", op("row", sub()), pick(rng, ["cost", "Unit price", "größe"]));
    return op("step", sub(), op(pick(rng, ["row", "table"]), sub()));
  };
  return Array.from({ length: count }, (_, index) => make(random(seedAt(1, index)), 0));
}
