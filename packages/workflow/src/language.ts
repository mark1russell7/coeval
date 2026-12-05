import {
  type Evaluator,
  type FormulaProfile,
  type Language,
  type Machine,
  type OpFn,
  type Result,
  type Runner,
  type Signature,
  STD_OPS,
  compose,
  defineLanguage,
  fail,
  formulaMachine,
  isRecord,
} from "@mark1russell7/coeval";
import { WORKFLOW_WORLD } from "./world.ts";

/** The version of the workflow language. */
export const WORKFLOW_VERSION = "0.1.0";

/** A reference to a secret. It holds the name of the secret, not its value. */
export interface SecretRef {
  readonly secret: string;
}

/** This function tells if a value is a reference to a secret. */
export function isSecretRef(value: unknown): value is SecretRef {
  return isRecord(value) && typeof value["secret"] === "string" && Object.keys(value).length === 1 && Object.isFrozen(value);
}

const ok = (value: unknown): Result => ({ ok: true, value });

function scalarText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null) return "";
  return undefined;
}

function noSecret(op: string, args: readonly unknown[]): void {
  if (args.some(isSecretRef)) throw new TypeError(`The operation ${op} cannot read a secret. Only a call can use a secret.`);
}

/**
 * The operations of the workflow language, beside the operations of the formula kit. Each one is a general operation on
 * texts and lists. No operation reads a secret.
 */
const OPS: Readonly<Record<string, (...args: unknown[]) => unknown>> = {
  contains: (...args) => {
    noSecret("contains", args);
    const [where, what] = args;
    if (Array.isArray(where)) return where.some((item) => item === what);
    const a = scalarText(where);
    const b = scalarText(what);
    if (a === undefined || b === undefined) throw new TypeError("contains takes a list or a text, and a value.");
    return a.toLowerCase().includes(b.toLowerCase());
  },
  startsWith: (...args) => {
    noSecret("startsWith", args);
    const [a, b] = args.map(scalarText);
    if (a === undefined || b === undefined) throw new TypeError("startsWith takes two texts.");
    return a.toLowerCase().startsWith(b.toLowerCase());
  },
  endsWith: (...args) => {
    noSecret("endsWith", args);
    const [a, b] = args.map(scalarText);
    if (a === undefined || b === undefined) throw new TypeError("endsWith takes two texts.");
    return a.toLowerCase().endsWith(b.toLowerCase());
  },
  join: (...args) => {
    noSecret("join", args);
    const [list, separator = ","] = args;
    const by = scalarText(separator) ?? ",";
    if (!Array.isArray(list)) return scalarText(list) ?? "";
    return list.map((item) => scalarText(item) ?? "").join(by);
  },
  toJSON: (...args) => {
    noSecret("toJSON", args);
    return JSON.stringify(args[0] ?? null, null, 2);
  },
  fromJSON: (...args) => {
    const text = scalarText(args[0]);
    if (text === undefined) throw new TypeError("fromJSON takes a text.");
    return JSON.parse(text) as unknown;
  },
  format: (...args) => {
    noSecret("format", args);
    const [pattern, ...values] = args;
    const text = scalarText(pattern);
    if (text === undefined) throw new TypeError("format takes a text first.");
    return text.replace(/\{\{|\}\}|\{(\d+)\}/g, (match, index: string | undefined) => {
      if (match === "{{") return "{";
      if (match === "}}") return "}";
      const value = values[Number(index)];
      return scalarText(value) ?? JSON.stringify(value);
    });
  },
};

const TEXT_2: Signature = { params: ["unknown", "unknown"], to: "bool" };
const SIGS: Readonly<Record<string, Signature | readonly Signature[]>> = {
  contains: TEXT_2,
  startsWith: TEXT_2,
  endsWith: TEXT_2,
  join: { params: ["unknown", "unknown"], to: "text" },
  toJSON: { params: ["unknown"], to: "text" },
  fromJSON: { params: ["text"], to: "unknown" },
  format: { params: ["text", "unknown", "unknown", "unknown", "unknown"], to: "text" },
};

/** This function gives the combinations of the axes of a matrix, without the excluded ones, with the included ones. */
export function expandMatrix(axes: Readonly<Record<string, unknown>>, include: readonly unknown[] = [], exclude: readonly unknown[] = []): Record<string, unknown>[] {
  const lists = Object.entries(axes);
  let rows: Record<string, unknown>[] = lists.length === 0 ? [] : [{}];
  for (const [key, values] of lists) {
    if (!Array.isArray(values)) throw new TypeError(`The axis ${key} of a matrix must be a list.`);
    rows = rows.flatMap((row) => values.map((value) => ({ ...row, [key]: value })));
  }
  const fits = (entry: unknown, row: Record<string, unknown>, keys: Iterable<string>): boolean =>
    isRecord(entry) && [...keys].every((key) => !(key in entry) || JSON.stringify(entry[key]) === JSON.stringify(row[key]));
  rows = rows.filter((row) => !exclude.some((entry) => isRecord(entry) && fits(entry, row, Object.keys(entry))));
  const axisKeys = lists.map(([key]) => key);
  for (const entry of include) {
    if (!isRecord(entry)) continue;
    const matches = rows.filter((row) => fits(entry, row, axisKeys.filter((key) => key in entry)) && axisKeys.some((key) => key in entry));
    if (matches.length === 0) rows.push({ ...entry });
    else for (const row of matches) Object.assign(row, entry);
  }
  return rows;
}

const EVALUATORS: Readonly<Record<string, Evaluator>> = {
  "workflow.secret": ({ data }) =>
    typeof data === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(data)
      ? ok(Object.freeze({ secret: data }))
      : fail("#VALUE!", "A secret holds the name of a secret: letters, digits and _, not first a digit."),
  "workflow.template": ({ parts }) => {
    let out = "";
    for (const part of parts) {
      const result = part.evaluate();
      if (!result.ok) return result;
      if (isSecretRef(result.value)) return fail("#VALUE!", "A secret cannot be part of a text. Give it to a call as an input.");
      const text = scalarText(result.value);
      out += text ?? JSON.stringify(result.value);
    }
    return ok(out);
  },
  "workflow.matrix": ({ parts }) => {
    const axes: Record<string, unknown> = {};
    let include: unknown[] = [];
    let exclude: unknown[] = [];
    for (const part of parts) {
      const result = part.evaluate();
      if (!result.ok) return result;
      const [field, key] = part.path;
      if (field === "axes" && typeof key === "string") axes[key] = result.value;
      else if (field === "include") include = Array.isArray(result.value) ? result.value : [];
      else if (field === "exclude") exclude = Array.isArray(result.value) ? result.value : [];
    }
    try {
      return ok(expandMatrix(axes, include, exclude));
    } catch (error) {
      return fail("#VALUE!", error instanceof Error ? error.message : String(error));
    }
  },
  "workflow.trigger": ({ kind, data }) => ok({ kind, ...(isRecord(data) ? data : {}) }),
  "workflow.workflow": () => fail("#CALC!", "A workflow runs through a runner, not through an evaluation."),
  "workflow.job": () => fail("#CALC!", "A job runs through a runner, not through an evaluation."),
  "workflow.step": () => fail("#CALC!", "A step runs through a runner, not through an evaluation."),
  "workflow.call": () => fail("#CALC!", "A call runs through a runner, not through an evaluation."),
};

/**
 * The runner of a call. It evaluates each input, in the order of the value, and causes one effect. The kind of the
 * effect is the path of the call, for example `procedure.git.clone`, and its payload is the record of the inputs. A
 * reference to a secret stays a reference: the host of the procedure reads the secret, thus no log holds its value.
 */
const RUNNERS: Readonly<Record<string, Runner>> = {
  "workflow.call": function* ({ kind, parts, effect }) {
    const inputs: Record<string, unknown> = {};
    for (const part of parts) {
      const result = yield* part.evaluate();
      if (!result.ok) return result;
      inputs[part.key] = result.value;
    }
    return yield* effect(kind, inputs);
  },
};

/** The workflow language: the kinds of `WORKFLOW_WORLD` and their code, on the formula kit of the kernel. */
export const WORKFLOW_LANGUAGE: Language = defineLanguage({
  name: "workflow",
  version: WORKFLOW_VERSION,
  world: WORKFLOW_WORLD,
  code: { evaluators: EVALUATORS, runners: RUNNERS },
});

/** The formula profile of the expressions of a workflow: the operations of the kernel and the text operations. */
export const WORKFLOW_OPS: FormulaProfile = { ops: { ...STD_OPS.ops, ...(OPS as Readonly<Record<string, OpFn>>) }, lazy: STD_OPS.lazy, sigs: { ...STD_OPS.sigs, ...SIGS }, pure: [...STD_OPS.pure, ...Object.keys(OPS)] };

/**
 * This function gives the machine of the workflow language: the formula kit with the operations of a workflow, and
 * the kinds of the workflow world. An add-on composes its own language after it.
 *
 * @param more - The languages of add-ons, in order.
 * @returns The machine.
 */
export function workflowMachine(...more: readonly Language[]): Machine {
  return workflowMachineWith(WORKFLOW_OPS, ...more);
}

/**
 * This function gives the machine of the workflow language with another formula profile. An add-on gives the
 * operations of its host here, for example `WORKFLOW_OPS` with more operations.
 *
 * @param profile - The formula profile of the expressions.
 * @param more - The languages of add-ons, in order.
 * @returns The machine.
 */
export function workflowMachineWith(profile: FormulaProfile, ...more: readonly Language[]): Machine {
  const { world, ...code } = formulaMachine(profile);
  const kit = defineLanguage({ name: "formula", version: "1.0.0", world, code });
  return compose(kit, WORKFLOW_LANGUAGE, ...more);
}
