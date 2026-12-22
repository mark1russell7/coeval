import { type Key, type Kind, type Language, type Result, defineLanguage, fail, isEnvelope, isRecord } from "@mark1russell7/coeval";
import { WORKFLOW_VERSION, isSecretRef } from "./language.ts";

/**
 * A formula of another language in an expression of a workflow (D322).
 *
 * The document is `{ type: ["formula", engine], value: { program, inputs } }`. The program is data in the language of the
 * engine. Each input is an expression of the workflow, and the program reads only these inputs. The workflow thus sees
 * each value that the program can read. A formula is a pure value: it needs no step, and it causes no effect.
 */

/** A program that an engine read. */
export interface FormulaProgram {
  /** The names of the inputs that the program reads, when the engine knows them. The check compares them with the inputs of the document. */
  readonly reads?: readonly string[];
  /**
   * This method evaluates the program with the values of its inputs. It gives a JSON value or an error value. It has no
   * effect, and it gives the same result for the same inputs, because a resumed run evaluates it again.
   */
  run(inputs: Readonly<Record<string, unknown>>): Result;
}

/** The answer of an engine to a program: the program, or the reason of a refusal with its place in the program. */
export type FormulaRead = { readonly ok: true; readonly program: FormulaProgram } | { readonly ok: false; readonly reason: string; readonly place?: readonly Key[] };

/** An engine: one language of formulas, for example Vex. */
export interface FormulaEngine {
  /** The name of the engine. It is the second key of the type of a formula: letters, digits and hyphens, with a letter first. */
  readonly name: string;
  /** This method reads a program. It does not throw for a bad program. */
  read(program: unknown): FormulaRead;
}

const ENGINE = /^[A-Za-z][A-Za-z0-9-]*$/;

/** This function tells if a value is a formula document. The program in it is not a part of the workflow language. */
export function isFormula(value: unknown): value is { readonly type: readonly [string, string]; readonly value: unknown } {
  return isRecord(value) && Array.isArray(value["type"]) && value["type"].length === 2 && value["type"][0] === "formula";
}

/** This function gives the inputs of a formula document, or an empty record. */
export function formulaInputs(formula: { readonly value: unknown }): Readonly<Record<string, unknown>> {
  const inputs = isRecord(formula.value) ? formula.value["inputs"] : undefined;
  return isRecord(inputs) ? inputs : {};
}

const holdsSecret = (value: unknown): boolean => isSecretRef(value) || (typeof value === "object" && value !== null && Object.values(value).some(holdsSecret));

/** This function gives the place of the first part of a value that JSON cannot hold, or undefined for a JSON value. */
function notJson(value: unknown, at: readonly Key[] = []): readonly Key[] | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean") return undefined;
  if (typeof value === "number") return Number.isFinite(value) ? undefined : at;
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const bad = notJson(item, [...at, index]);
      if (bad !== undefined) return bad;
    }
    return undefined;
  }
  if (typeof value !== "object") return at;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return at;
  for (const [key, item] of Object.entries(value)) {
    const bad = notJson(item, [...at, key]);
    if (bad !== undefined) return bad;
  }
  return undefined;
}

/** This function gives a reader of an engine that reads each program object one time. */
function reader(engine: FormulaEngine): (program: unknown) => FormulaRead {
  const known = new WeakMap<object, FormulaRead>();
  return (program) => {
    if (typeof program !== "object" || program === null) return engine.read(program);
    const found = known.get(program);
    if (found !== undefined) return found;
    const read = engine.read(program);
    known.set(program, read);
    return read;
  };
}

/**
 * This function makes the add-on language of formulas, for `workflowMachine`. Each engine gives one kind
 * `["formula", name]`. The document can then stand in each place of an expression: a condition, an input, an output or
 * the test of a repeat.
 *
 * The add-on evaluates each input with the names of the place, and then it runs the program with the values. An error
 * of an input is the error of the formula. A reference to a secret stops the formula.
 *
 * @param engines - The engines.
 * @returns The language.
 * @throws {TypeError} An engine has a bad name, or two engines have one name.
 */
export function formulaLanguage(...engines: readonly FormulaEngine[]): Language {
  const readers = new Map<string, (program: unknown) => FormulaRead>();
  const kinds: Record<string, Kind> = {};
  for (const engine of engines) {
    if (!ENGINE.test(engine.name)) throw new TypeError(`The name of an engine has letters, digits and hyphens, with a letter first. ${JSON.stringify(engine.name)} is not one.`);
    if (readers.has(engine.name)) throw new TypeError(`Two engines have the name ${engine.name}.`);
    readers.set(engine.name, reader(engine));
    kinds[engine.name] = {
      verbs: { eval: "workflow.formula" },
      parts: { shape: "record", fields: { program: { shape: "none" }, inputs: { shape: "map", item: { shape: "term", of: "lit" } } }, required: ["program"], closed: true },
      pure: true,
      summary: `A formula in the language ${engine.name}. The program reads only the inputs of the document.`,
    };
  }
  return defineLanguage({
    name: "workflow-formula",
    version: "1.0.0",
    requires: { workflow: WORKFLOW_VERSION },
    world: { kinds: { formula: { kinds } } },
    code: {
      evaluators: {
        "workflow.formula": ({ typePath, data, parts }) => {
          const engine = String(typePath[1]);
          const read = readers.get(engine)?.(isRecord(data) ? data["program"] : undefined);
          if (read === undefined) return fail("#NAME?", `The host has no engine ${engine} for formulas.`);
          if (!read.ok) return fail("#VALUE!", `The program of ${engine} is not valid: ${read.reason}`);
          const inputs: [string, unknown][] = [];
          for (const part of parts) {
            const result = part.evaluate();
            if (!result.ok) return result;
            if (holdsSecret(result.value)) return fail("#VALUE!", "A formula cannot read a secret. Give the secret to a call as an input.");
            inputs.push([String(part.path.at(-1)), result.value]);
          }
          const result = read.program.run(Object.fromEntries(inputs));
          if (!result.ok) return result;
          const bad = notJson(result.value);
          return bad === undefined ? result : fail("#VALUE!", `The program of ${engine} gave a value that JSON cannot hold${bad.length === 0 ? "" : ` at ${bad.join(".")}`}.`);
        },
      },
    },
  });
}

/** One problem of a formula in a document. */
export interface FormulaProblem {
  readonly code: "formula-program" | "formula-input";
  readonly at: readonly Key[];
  readonly message: string;
}

/**
 * This function gives the problems of each formula in a value. A program that its engine refuses is a problem, and so is
 * an input that the program reads and the document does not give. It skips a formula of an engine that is not in the list.
 */
export function formulaProblems(value: unknown, engines: readonly FormulaEngine[], at: readonly Key[] = []): readonly FormulaProblem[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => formulaProblems(item, engines, [...at, index]));
  if (!isRecord(value)) return [];
  if (isEnvelope(value) && value.type === "lit") return [];
  if (!isFormula(value)) return Object.entries(value).flatMap(([key, item]) => formulaProblems(item, engines, [...at, key]));
  const inputs = formulaInputs(value);
  const nested = formulaProblems(inputs, engines, [...at, "value", "inputs"]);
  const name = value.type[1];
  const engine = engines.find((one) => one.name === name);
  if (engine === undefined || !isRecord(value.value)) return nested;
  const read = engine.read(value.value["program"]);
  if (!read.ok) return [{ code: "formula-program", at: [...at, "value", "program", ...(read.place ?? [])], message: `The program of ${name} is not valid: ${read.reason}` }, ...nested];
  const missing = [...new Set(read.program.reads ?? [])].filter((input) => !Object.hasOwn(inputs, input));
  return [...missing.map((input): FormulaProblem => ({ code: "formula-input", at: [...at, "value", "inputs"], message: `The program of ${name} reads the input ${input}, but the formula does not give it.` })), ...nested];
}

/** The answer of a function of Vex. */
type VexResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

/**
 * The functions of `@mark1russell7/vex` that `vexFormulas` uses. The host gives the module itself. Thus this package has
 * no dependency on Vex, and the host has one version of it.
 */
export interface VexModule<Expr, Domain, Space> {
  fromDocument(doc: unknown, domains?: readonly Domain[]): VexResult<Expr>;
  compile(source: Expr, options?: { readonly domains?: readonly Domain[] }): { run(options: { readonly space: Space; readonly origin: string }): VexResult<unknown> };
  deps(source: Expr): readonly { readonly path: readonly unknown[] }[];
  isVexList(value: unknown): boolean;
  readonly space: { record(records: Readonly<Record<string, unknown>>): Space };
}

/**
 * This function makes the engine `vex` from the module of Vex. A program is a document of Vex. It runs at one record, and
 * the fields of the record are the inputs of the formula. For example, the program reads the input `total` with
 * `{ type: "ref", value: ["self", "total"] }`.
 *
 * A list of Vex becomes a JSON list. A value of a domain that JSON cannot hold, for example a vector, is an error.
 *
 * @param vex - The module `@mark1russell7/vex`.
 * @param domains - The domains of the programs, for example `NumDomain` of `@mark1russell7/vex-domains`.
 * @returns The engine.
 */
export function vexFormulas<Expr, Domain, Space>(vex: VexModule<Expr, Domain, Space>, domains: readonly Domain[]): FormulaEngine {
  const failed = (error: { readonly code: string; readonly message: string }): Result => fail(error.code as `#${string}`, error.message);
  const plain = (value: unknown): Result => {
    if (!vex.isVexList(value)) return { ok: true, value };
    const out: unknown[] = [];
    for (const item of (value as { readonly items: readonly { readonly result: VexResult<unknown> }[] }).items) {
      if (!item.result.ok) return failed(item.result.error);
      const one = plain(item.result.value);
      if (!one.ok) return one;
      out.push(one.value);
    }
    return { ok: true, value: out };
  };
  return {
    name: "vex",
    read(program) {
      const read = vex.fromDocument(program, domains);
      if (!read.ok) return { ok: false, reason: read.error.message };
      const compiled = vex.compile(read.value, { domains });
      return {
        ok: true,
        program: {
          reads: vex.deps(read.value).flatMap(({ path: [name] }) => (typeof name === "string" ? [name] : [])),
          run(inputs) {
            const result = compiled.run({ space: vex.space.record({ inputs }), origin: "inputs" });
            return result.ok ? plain(result.value) : failed(result.error);
          },
        },
      };
    },
  };
}
