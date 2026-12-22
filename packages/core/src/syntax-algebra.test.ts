import { parseExpr } from "@mark1russell7/algebra";
import { rationals } from "@mark1russell7/quantity";
import { describe, expect, it } from "vitest";
import { type Json, type JsonRecord, type Random, type SyntaxProfile, checkSyntax, isEnvelope, parse, print, random, typePath } from "./index.ts";
import { scaled, seedAt } from "./corpus.test-support.ts";

/**
 * The syntax of the timer arithmetic of `@mark1russell7/algebra` as a profile (D292). The package has a parser of its
 * own, thus these tests read each text with both and compare the trees.
 */
const TIMERS: SyntaxProfile = {
  operators: [
    { symbol: "+", fixity: "infix", prec: 1, kind: "ops.add" },
    { symbol: "-", fixity: "infix", prec: 1, kind: "ops.sub" },
    { symbol: "*", fixity: "infix", prec: 2, kind: "ops.mul" },
    { symbol: "/", fixity: "infix", prec: 2, kind: "ops.div" },
    { symbol: "-", fixity: "prefix", prec: 3, kind: "ops.neg" },
  ],
  literals: { decimal: "decimal", signed: false, strings: false, words: {} },
  refs: { bare: "knobs", roots: [] },
  calls: {
    ops: false,
    forms: [
      { name: "min", kind: "ops.min", fields: ["a", "b"] },
      { name: "max", kind: "ops.max", fields: ["a", "b"] },
      { name: "pow", kind: "ops.pow", fields: ["a", "b"] },
      { name: "floor", kind: "ops.floor", fields: ["a"] },
      { name: "ceil", kind: "ops.ceil", fields: ["a"] },
    ],
  },
};

const SYMBOLS: Readonly<Record<string, string>> = { add: "+", sub: "-", mul: "*", div: "/" };

/** This function gives the exact fraction of the text of a decimal. */
function fraction(text: string): unknown {
  const [whole = "", part = ""] = text.split(".");
  return rationals.rational(BigInt(whole + part), 10n ** BigInt(part.length));
}

/** This function gives the tree of the package from a document of the profile. */
function nodeOf(doc: Json): unknown {
  if (!isEnvelope(doc)) throw new Error(`${JSON.stringify(doc)} is not a document.`);
  const value = doc.value as Json;
  if (doc.type === "decimal") return { op: "num", n: fraction(value as string) };
  if (doc.type === "ref") return { op: "knob", name: (value as string[]).slice(1).join(".") };
  const name = typePath(doc.type)?.[1] as string;
  const [a, b] = Array.isArray(value) ? (value as Json[]).map(nodeOf) : [];
  if (name === "neg") return { op: "neg", a };
  const symbol = SYMBOLS[name];
  return symbol === undefined ? { op: name, args: Object.values(value as JsonRecord).map((arg) => nodeOf(arg as Json)) } : { op: symbol, a, b };
}

function docOf(text: string): Json {
  const result = parse(TIMERS, text);
  if (!result.ok) throw new Error(`${text}: ${JSON.stringify(result.issues)}`);
  return result.doc;
}

/** This function makes a text of the language, with spaces and parentheses that a person can write. */
function source(rng: Random, depth: number): string {
  const sub = (): string => source(rng, depth + 1);
  const pick = (list: readonly string[]): string => list[rng.int(list.length)] as string;
  const choice = depth > 4 ? rng.int(2) : rng.int(8);
  if (choice === 0) return pick(["0", "3", "0.1", "1.50", "4000", "9007199254740993", "0.12345678901234567890123"]);
  if (choice === 1) return pick(["idle", "tcp_keepalive", "valueOf", "toString", "net.ipv4.tcp_retries2", "_x1", "minimum"]);
  if (choice === 2) return `-${pick(["", " "])}${sub()}`;
  if (choice === 3) return `(${sub()})`;
  if (choice === 4) return `${pick(["floor", "ceil"])}(${sub()})`;
  if (choice === 5) return `${pick(["min", "max", "pow"])}(${sub()},${pick(["", " "])}${sub()})`;
  return `${sub()}${pick([" + ", " - ", "-", " * ", "/", " / "])}${sub()}`;
}

describe("the timer arithmetic as a profile", () => {
  it("[SYNTAX.DECIMAL] reads generated texts as the parser of the package reads them, and writes them back", () => {
    expect(checkSyntax(TIMERS)).toEqual([]);
    const count = scaled(3000);
    for (let index = 0; index < count; index += 1) {
      const seed = seedAt(1, index);
      const text = source(random(seed), 0);
      const doc = docOf(text);
      expect(nodeOf(doc), `seed ${String(seed)}: ${text}`).toEqual(parseExpr(text));
      const printed = print(TIMERS, doc);
      expect(printed.ok && docOf(printed.value), `seed ${String(seed)}: ${text}`).toEqual(doc);
    }
  });

  it("[SYNTAX.DECIMAL] refuses the texts that the package refuses, with the place of the fault", () => {
    const faults = {
      "idle + * probes": 'The text "*" cannot start a term.',
      "max(1)": "The form max takes 2 arguments.",
      "pow(1, 2, 3)": "The form pow takes 2 arguments.",
      "floor()": "The form floor takes 1 arguments.",
      "(idle": "A closing parenthesis is missing.",
      "idle probes": "The text continues after the expression.",
      "": "The text is empty.",
      "1 +": "A term is missing at the end of the text.",
      "idle ? 2": "The text continues after the expression.",
      "nonesuch(1)": "This syntax has no function nonesuch.",
    };
    for (const [text, message] of Object.entries(faults)) {
      expect(() => parseExpr(text), text).toThrow();
      expect(parse(TIMERS, text), text).toMatchObject({ ok: false, issues: [{ message }] });
    }
    const at = (text: string): unknown => {
      const result = parse(TIMERS, text);
      return result.ok ? undefined : result.issues[0]?.offset;
    };
    expect([at("idle + * probes"), at("idle probes"), at("(idle")]).toEqual([7, 5, 0]);
  });
});
