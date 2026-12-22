/*
 * Regions of generated JavaScript (PLAN.REGION, D280).
 *
 * A plan is a tree of closures. Each document costs one call of its code, one result object and one test of the
 * result. A region joins the documents of the formula kit that are next to each other into one function. The values
 * stay in local variables, and only the root of the region makes a result object.
 *
 * The text of a region holds only names that this module writes, integers and finite numbers. Each other value of a
 * document goes to the function as an argument: a text, a key, a function of the host. Thus no document can write code.
 *
 * The closures of the documents stay the definition. Each reference keeps its closure for the cases that the quick
 * read does not know, for example a host thing, a reference in the data or an evaluation with a list of reads.
 */
import { type Key, isRecord } from "./doc.ts";
import { THING } from "./deref.ts";
import { type Failed, type Result, fail, placed, thrown } from "./errors.ts";
import { type Code, type CompileInput, type CompiledPart, type Evaluator, type RegionCompiler, type RegionNode, granted, plainNames } from "./evaluate.ts";
import { type OpFn, kitCodeOf, opOf, otherwiseOf, setOwn } from "./formula.ts";

/** The most documents in one region. A larger region gives its largest parts regions of their own, thus the host can optimize each function. */
const MAX_SIZE = 256;

/** The most parts of a document in a region. A document with more parts keeps its closure. */
const MAX_PARTS = 64;

/** The fewest documents in a region. One document alone gains nothing from a new function. */
const MIN_SIZE = 2;

/** The function that makes a function from the names of its parameters and the text of its body. */
export type MakeFunction = (params: readonly string[], body: string) => (...values: readonly unknown[]) => unknown;

/** The source of an error in a region: the code that the reason names, and the place of its document. */
interface Site {
  readonly who: string;
  readonly place: readonly Key[];
}

/** This function writes the statements of a document. It gives the expression of its value, a local variable or a constant. */
type Write = (out: Writer, closure: Code) => string;

/** A document that can go in a region. */
interface Node extends RegionNode {
  /** The source of an exception before the first host call. */
  readonly site: Site;
  readonly write: Write;
}

/** This class writes the text of one region, and it keeps the values that the text names. */
class Writer {
  readonly lines: string[] = [];
  readonly names: string[] = [];
  readonly values: unknown[] = [];
  readonly sites: Site[] = [];
  private readonly known = new Map<unknown, string>();
  private count = 0;

  line(text: string): void {
    this.lines.push(text);
  }

  /** This function gives a new name. The prefix is a letter of this module. */
  fresh(prefix: string): string {
    this.count += 1;
    return `${prefix}${this.count}`;
  }

  /** This function gives the expression of a value of the document or the host. Only a value with a fixed text goes in the text of the region. */
  constant(value: unknown): string {
    if (value === null || value === undefined || typeof value === "boolean") return value === undefined ? "undefined" : String(value);
    if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) return value < 0 ? `(${String(value)})` : String(value);
    let name = this.known.get(value);
    // A map treats -0 and 0 as one key, but only -0 comes here. NaN is one key also.
    if (name === undefined) {
      name = this.fresh("k");
      this.known.set(value, name);
      this.names.push(name);
      this.values.push(value);
    }
    return name;
  }

  /** This function gives the index of a site. The region gives an exception and an error of this site its place. */
  site(who: string, place: readonly Key[]): number {
    return this.sites.push({ who, place }) - 1;
  }

  /** This function writes a call of a closure. A failure leaves the region. */
  call(code: Code): string {
    const result = this.fresh("r");
    this.line(`const ${result} = ${this.constant(code)}(ctx, rt);`);
    this.line(`if (!${result}.ok) return ${result};`);
    return `${result}.value`;
  }
}

/** A part of a document in a region: its closure, and its node when the part can join. A split changes both fields. */
interface JoinedPart {
  code: Code;
  node: Node | undefined;
}

/** This function writes a part: the statements of its node, or a call of its closure. */
function writePart(out: Writer, part: JoinedPart): string {
  return part.node === undefined ? out.call(part.code) : part.node.write(out, part.node.code);
}

/** This function writes the truth of a value, for `if`, `and` and `or`. A value that is no truth leaves the region. */
function writeTruth(out: Writer, value: string, truthy: ((value: unknown) => boolean | undefined) | undefined, what: string, site: number): string {
  if (truthy === undefined) {
    out.line(`if (typeof ${value} !== "boolean") return no(${out.constant(what)}, ${site});`);
    return value;
  }
  const truth = out.fresh("t");
  out.line(`at = ${site};`);
  out.line(`const ${truth} = ${out.constant(truthy)}(${value});`);
  out.line(`if (${truth} === undefined) return no(${out.constant(what)}, ${site});`);
  return truth;
}

/** This function gives the steps of a path that the quick read of a region knows: a name, then texts and indexes. */
function quickSteps(input: CompileInput): readonly [string, ...Key[]] | undefined {
  const path: unknown = input.doc.value;
  const { machine } = input;
  if (input.parts.length > 0 || input.address === true || !Array.isArray(path) || path.length < 2 || path[0] !== "names") return undefined;
  // A closed root and a navigator with `adopt` take the full algorithm, as in a compiled path (PLAN.PATH-SAME).
  if (machine.adopt !== undefined || (machine.roots !== undefined && !machine.roots.includes("names"))) return undefined;
  const steps = path.slice(1) as unknown[];
  if (typeof steps[0] !== "string") return undefined;
  if (!steps.every((step) => typeof step === "string" || (typeof step === "number" && Number.isInteger(step) && step >= 0 && !Object.is(step, -0)))) return undefined;
  return steps as unknown as readonly [string, ...Key[]];
}

/** This function writes a reference: a quick read of plain data that ends at a primitive, else a call of the closure. */
function writeRef(steps: readonly Key[], missing: ((value: unknown) => boolean) | undefined, place: readonly Key[]): Write {
  return (out, closure) => {
    const value = out.fresh("v");
    const block = out.fresh("b");
    out.line(`let ${value};`);
    out.line(`${block}: {`);
    let here = "names";
    let closed = 0;
    steps.forEach((step, index) => {
      const key = out.constant(step);
      const next = out.fresh("o");
      const plain = index === 0 ? "names !== undefined" : `typeof ${here} === "object" && ${here} !== null && ${here}.type === undefined && ${here}[THING] !== true`;
      const has = typeof step === "string" ? `${index === 0 ? "" : `!isArray(${here}) && `}hasOwn(${here}, ${key})` : `isArray(${here}) && ${key} < ${here}.length`;
      out.line(`if (${plain} && ${has}) {`);
      out.line(`const ${next} = ${here}[${key}];`);
      here = next;
      closed += 1;
    });
    out.line(`if (${here} === null || (typeof ${here} !== "object" && typeof ${here} !== "function")) {`);
    if (missing !== undefined) {
      const site = out.site("the evaluator formula.ref", place);
      out.line(`at = ${site};`);
      out.line(`if (${out.constant(missing)}(${here})) return none(${site});`);
    }
    out.line(`${value} = ${here};`);
    out.line(`break ${block};`);
    out.line("}".repeat(closed + 1));
    out.line(`${value} = ${out.call(closure)};`);
    out.line("}");
    return value;
  };
}

/** This function writes a strict operation: its parts in order, then one call of the function of the host. */
function writeOp(name: string, fn: OpFn, check: ((value: unknown, name: string) => Result | undefined) | undefined, parts: readonly JoinedPart[], place: readonly Key[]): Write {
  return (out) => {
    const values = parts.map((part) => writePart(out, part));
    const value = out.fresh("v");
    const site = out.site(`the operation ${name}`, place);
    out.line(`at = ${site};`);
    if (check === undefined) {
      out.line(`const ${value} = ${out.constant(fn)}(${values.join(", ")});`);
      return value;
    }
    const checked = out.fresh("c");
    out.line(`let ${value} = ${out.constant(fn)}(${values.join(", ")});`);
    out.line(`const ${checked} = ${out.constant(check)}(${value}, ${out.constant(name)});`);
    out.line(`if (${checked} !== undefined && ${checked} !== null) {`);
    out.line(`if (!${checked}.ok) return put(${checked}, ${site});`);
    out.line(`${value} = ${checked}.value;`);
    out.line("}");
    return value;
  };
}

/**
 * This function gives the writer of a document of the formula kit, or `undefined` for a document that keeps its
 * closure. Such a document is lazy, binds names, collects its errors or has a shape that the kind of the kit does not
 * have.
 */
function writerOf(evaluator: Evaluator, input: CompileInput, joined: readonly JoinedPart[]): Write | undefined {
  const kit = kitCodeOf(evaluator);
  if (kit === undefined || joined.length > MAX_PARTS) return undefined;
  const { profile } = kit;
  const { place, value } = input;
  const partOf = (item: unknown): JoinedPart | undefined => joined[input.parts.indexOf(item as CompiledPart)];
  const site = `the evaluator ${kit.name}`;
  switch (kit.name) {
    case "formula.lit":
      return (out) => out.constant(input.doc.value);

    case "formula.ref": {
      const steps = quickSteps(input);
      return steps === undefined ? undefined : writeRef(steps, profile.missing, place);
    }

    case "formula.op": {
      const name = input.typePath.slice(1).join(".");
      if (profile.combine !== undefined || (profile.lazy !== undefined && Object.hasOwn(profile.lazy, name))) return undefined;
      let fn: OpFn | undefined;
      try {
        fn = opOf(profile, name);
      } catch {
        // The closure of the document gives the exception of the table of the host, at its place (PLAN.FAIL-LATE).
        return undefined;
      }
      return fn === undefined ? undefined : writeOp(name, fn, profile.check, joined, place);
    }

    case "formula.if": {
      const record = isRecord(value) ? (value as Readonly<Record<string, unknown>>) : {};
      const [test, then, other] = [partOf(record["test"]), partOf(record["then"]), partOf(record["else"])];
      if (test === undefined || then === undefined || (other === undefined && record["else"] !== undefined)) return undefined;
      const otherwise = otherwiseOf(profile);
      return (out) => {
        const chosen = writePart(out, test);
        const truth = writeTruth(out, chosen, profile.truthy, "test of if", out.site(site, place));
        const result = out.fresh("v");
        out.line(`let ${result};`);
        out.line(`if (${truth}) {`);
        out.line(`${result} = ${writePart(out, then)};`);
        out.line("} else {");
        out.line(`${result} = ${other === undefined ? out.constant(otherwise) : writePart(out, other)};`);
        out.line("}");
        return result;
      };
    }

    case "formula.and":
    case "formula.or": {
      const and = kit.name === "formula.and";
      const keeps = profile.logic === "value";
      return (out) => {
        const result = out.fresh("v");
        const block = out.fresh("b");
        out.line(`let ${result} = ${String(and)};`);
        out.line(`${block}: {`);
        for (const part of joined) {
          const term = writePart(out, part);
          const truth = writeTruth(out, term, profile.truthy, and ? "term of and" : "term of or", out.site(site, place));
          if (keeps) out.line(`${result} = ${term};`);
          // The first false term decides `and`, and the first true term decides `or`.
          out.line(`if (${and ? "!" : ""}${truth}) { ${keeps ? "" : `${result} = ${String(!and)}; `}break ${block}; }`);
        }
        out.line("}");
        return result;
      };
    }

    case "formula.list":
      return profile.combine !== undefined ? undefined : (out) => assigned(out, `[${joined.map((part) => writePart(out, part)).join(", ")}]`);

    case "formula.record": {
      if (profile.combine !== undefined || profile.omit !== undefined || !isRecord(value)) return undefined;
      const fields = Object.entries(value as Readonly<Record<string, unknown>>).map(([key, item]) => ({ key, part: partOf(item) }));
      if (fields.some((field) => field.part === undefined)) return undefined;
      return (out) => {
        const items = fields.map(({ key, part }) => ({ key, item: writePart(out, part as JoinedPart) }));
        const record = assigned(out, "{}");
        for (const { key, item } of items) out.line(key === "__proto__" ? `setOwn(${record}, ${out.constant(key)}, ${item});` : `${record}[${out.constant(key)}] = ${item};`);
        return record;
      };
    }

    default:
      return undefined;
  }
}

/** This function writes a new local variable with the value of an expression. */
function assigned(out: Writer, expression: string): string {
  const name = out.fresh("v");
  out.line(`const ${name} = ${expression};`);
  return name;
}

/** The names of the functions that each region gets, in the order of `helpersOf`. */
const HELPERS = ["granted", "namesOf", "machine", "THING", "hasOwn", "isArray", "setOwn", "no", "none", "put", "caught"] as const;

/** This function gives the values of `HELPERS` for the sites of one region. */
function helpersOf(input: Pick<CompileInput, "machine">, sites: readonly Site[]): readonly unknown[] {
  const at = (index: number): Site => sites[index] as Site;
  const put = (result: Failed, index: number): Result => placed(result, at(index).place);
  return [
    granted,
    plainNames,
    input.machine,
    THING,
    Object.hasOwn,
    Array.isArray,
    setOwn,
    (what: string, index: number) => put(fail("#VALUE!", `The ${what} must give a truth value.`), index),
    (index: number) => put(fail("#N/A", "The path reaches no value."), index),
    put,
    (error: unknown, index: number) => put(thrown(error, at(index).who), index),
  ];
}

/** This function gives the function of a region, or an exception of the host that refuses generated code. */
function build(make: MakeFunction, node: Node, machine: CompileInput["machine"]): Code {
  const out = new Writer();
  // The site 0 is the root of the region. An exception before the first host call has it.
  out.site(node.site.who, node.site.place);
  const value = node.write(out, node.code);
  const body = [
    '"use strict";',
    "return (given, rt) => {",
    "let at = 0;",
    "try {",
    "const ctx = granted(given);",
    "const names = namesOf(ctx, rt, machine);",
    ...out.lines,
    `return { ok: true, value: ${value} };`,
    "} catch (error) {",
    "return caught(error, at);",
    "}",
    "};",
  ].join("\n");
  return make([...HELPERS, ...out.names], body)(...helpersOf({ machine }, out.sites), ...out.values) as Code;
}

/** This function makes a function from a text. Only a region calls it, and no value of a document is in the text. */
export const makeFunction: MakeFunction = (params, body) => new Function(...params, body) as (...values: readonly unknown[]) => unknown;

/**
 * This function makes a compiler of regions with a maker of functions. A maker that throws gives the closures of the
 * plan, and the compiler does not call it again. The package does not export the function: a test gives its own maker.
 *
 * @param make - The function that makes a function from a text.
 * @returns The compiler, for the option `regions` of `prepare`.
 */
export function regionsWith(make: MakeFunction): RegionCompiler {
  let refused = false;
  const code = (given: RegionNode, machine: CompileInput["machine"]): Code => {
    const node = given as Node;
    if (refused || node.size < MIN_SIZE) return node.code;
    try {
      return build(make, node, machine);
    } catch {
      // A page with a content security policy refuses each text, thus the closures serve the plan (PLAN.REGION-REFUSED).
      refused = true;
      return node.code;
    }
  };
  return {
    code,
    constant: (value, closure) => {
      const node: Node = { size: 1, code: closure, site: ROOT, write: (out) => out.constant(value) };
      return node;
    },
    join: (evaluator, input, nodes) => {
      if (refused) return undefined;
      const parts: JoinedPart[] = input.parts.map((part, index) => ({ code: part.code, node: nodes[index] as Node | undefined }));
      const write = writerOf(evaluator, input, parts);
      if (write === undefined) return undefined;
      let size = 1;
      for (const part of parts) size += part.node?.size ?? 1;
      // A region over the limit gives its largest parts their own regions, until the rest fits.
      if (size > MAX_SIZE) {
        for (const part of [...parts].sort((a, b) => (b.node?.size ?? 0) - (a.node?.size ?? 0))) {
          if (size <= MAX_SIZE || part.node === undefined) break;
          size -= part.node.size - 1;
          part.code = code(part.node, input.machine);
          part.node = undefined;
        }
      }
      const site: Site = { who: `the evaluator ${kitCodeOf(evaluator)?.name ?? "?"}`, place: input.place };
      const joined = size;
      return (closure) => {
        const node: Node = { size: joined, code: closure, site, write };
        return node;
      };
    },
  };
}

/** The site of a constant. It throws nothing. */
const ROOT: Site = /* @__PURE__ */ Object.freeze({ who: "the region", place: /* @__PURE__ */ Object.freeze([]) });

/**
 * The compiler of regions that writes JavaScript (PLAN.REGION, D280). Give it to `prepare` for a plan that evaluates many
 * times. The host must permit code from a text. A page with a content security policy without `unsafe-eval` refuses it,
 * and the plan then uses its closures.
 */
export const jsRegions: RegionCompiler = /* @__PURE__ */ regionsWith(makeFunction);
