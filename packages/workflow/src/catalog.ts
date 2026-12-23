import { isEnvelope, isRecord } from "@mark1russell7/coeval";
import type { ProcedureInfo, WorkspaceDefault } from "./check.ts";
import { readText } from "@mark1russell7/optional/read";

/** The format of a procedure manifest that a host of procedures gives (`procedure.manifest`). */
export const MANIFEST_FORMAT = "procedures.manifest/1";

/** The kind of one input field, from its JSON Schema. */
export type FieldKind = "text" | "number" | "integer" | "boolean" | "choice" | "list" | "record" | "any";

/** One input field of a procedure: the builder makes its control from this record. */
export interface CatalogField {
  readonly name: string;
  readonly kind: FieldKind;
  readonly required: boolean;
  readonly description?: string;
  /** The values of a `choice` field. */
  readonly choices?: readonly (string | number | boolean)[];
  /** The default value of the schema. */
  readonly default?: unknown;
  /** The access of the call to the workspace that this input names (the schema keyword `x-workspace`). */
  readonly workspace?: "read" | "write";
}

/** One procedure of a catalog. */
export interface CatalogEntry {
  /** The path with dots, for example `git.clone`. */
  readonly key: string;
  readonly path: readonly string[];
  readonly description?: string;
  readonly tags: readonly string[];
  /** The package that defines the procedure, for example `@procedures/git` (the manifest field `package`). */
  readonly package?: string;
  /** The host that runs the procedure (the manifest field `host`). The check compares it with the hosts of the workspace. */
  readonly host?: string;
  /** The workflow that the procedure calls, when the procedure is a workflow (the manifest field `workflow`). */
  readonly workflow?: { readonly id: string; readonly workspace: string };
  readonly fields: readonly CatalogField[];
  /** The type of the value that the procedure gives (the manifest field `output`). An entry with no output schema has none. */
  readonly output?: ValueType;
  /** The facts that the check and the runner read: the needed inputs, the workspace inputs and the idempotence. */
  readonly info: ProcedureInfo & { readonly idempotent?: boolean };
  /** True: the procedure changes nothing (its effects have an empty list of writes). */
  readonly readOnly: boolean;
  /** This value is true when the manifest tells that the procedure removes or replaces data. */
  readonly destructive: boolean;
}

/** A catalog of procedures. A problem names an entry that the catalog cannot read. */
export interface Catalog {
  readonly hash?: string;
  readonly entries: readonly CatalogEntry[];
  readonly problems: readonly string[];
}

type Rec = Readonly<Record<string, unknown>>;
/** This function gives a text that is not empty, or undefined. */
const filledText = (value: unknown): string | undefined => readText(value) || undefined;
const textsOf = (value: unknown): readonly string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** This function gives the kind of a field from its JSON Schema. A schema with no clear kind gives `any`. */
function kindOf(schema: Rec): FieldKind {
  if (Array.isArray(schema["enum"]) && schema["enum"].length > 0) return "choice";
  if ("const" in schema) return "choice";
  const type = Array.isArray(schema["type"]) ? schema["type"].filter((t) => t !== "null") : [schema["type"]];
  if (type.length !== 1) return "any";
  switch (type[0]) {
    case "string":
      return "text";
    case "number":
      return "number";
    case "integer":
      return "integer";
    case "boolean":
      return "boolean";
    case "array":
      return "list";
    case "object":
      return "record";
    default:
      return "any";
  }
}

/** This function gives the fields of an input schema, in the order of its properties. */
export function fieldsOfSchema(schema: unknown): readonly CatalogField[] {
  if (!isRecord(schema) || !isRecord(schema["properties"])) return [];
  const required = new Set(textsOf(schema["required"]));
  return Object.entries(schema["properties"]).map(([name, property]) => {
    // A property behind a local $ref gets the facts of the schema that the $ref names.
    const one: Rec = isRecord(property) ? { ...(derefSchema(schema, property) ?? {}), ...property } : {};
    const kind = kindOf(one);
    const choices = Array.isArray(one["enum"]) ? one["enum"] : "const" in one ? [one["const"]] : undefined;
    const workspace = one["x-workspace"] === "read" || one["x-workspace"] === "write" ? one["x-workspace"] : undefined;
    const description = filledText(one["description"]);
    return {
      name,
      kind,
      required: required.has(name),
      ...(description === undefined ? {} : { description }),
      ...(choices === undefined ? {} : { choices: choices.filter((c): c is string | number | boolean => ["string", "number", "boolean"].includes(typeof c)) }),
      ...("default" in one ? { default: one["default"] } : {}),
      ...(workspace === undefined ? {} : { workspace }),
    };
  });
}

/**
 * The type of a value that a step gives, from its JSON Schema. A record has its fields, a list has the type of its
 * items. A field that the schema does not list as needed is optional. An open record can have more fields.
 */
export type ValueType =
  | { readonly kind: "text" | "number" | "integer" | "boolean" | "any" }
  | { readonly kind: "choice"; readonly choices: readonly (string | number | boolean | null)[] }
  | { readonly kind: "list"; readonly items: ValueType }
  | { readonly kind: "record"; readonly fields: Readonly<Record<string, ValueField>>; readonly open: boolean };

/** One field of a record type. */
export interface ValueField {
  readonly type: ValueType;
  readonly optional: boolean;
  readonly description?: string;
}

/** The value of a step that starts a workflow and does not wait for it (the mode `start`): the id of the started run. */
export const STARTED_RUN: ValueType = { kind: "record", fields: { run: { type: { kind: "text" }, optional: false, description: "The id of the started run." } }, open: false };

/**
 * This function gives the type of the value of a step from the output type of its procedure. A step in the mode `start`
 * gives the id of the started run, not the outputs of the workflow.
 */
export function outputOfStep(step: unknown, output: ValueType | undefined): ValueType | undefined {
  return isEnvelope(step) && isRecord(step.value) && step.value["mode"] === "start" ? STARTED_RUN : output;
}

/** The type of a value with no clear schema. */
export const ANY_TYPE: ValueType = { kind: "any" };

/** The deepest level of a schema that a type keeps. A deeper value has the type `any`. */
const MAX_TYPE_DEPTH = 8;

/** This function gives the branches of `anyOf` or `oneOf` that are not `null`, or undefined when the schema has no branches. */
function branchesOf(schema: Rec): readonly Rec[] | undefined {
  const list = Array.isArray(schema["anyOf"]) ? schema["anyOf"] : Array.isArray(schema["oneOf"]) ? schema["oneOf"] : undefined;
  if (list === undefined) return undefined;
  return list.filter((item): item is Rec => isRecord(item) && item["type"] !== "null");
}

/** This function joins the types of the branches of a union. Branches of one kind keep it, and other unions give `any`. */
function joinTypes(types: readonly ValueType[]): ValueType {
  const first = types[0];
  if (first === undefined) return ANY_TYPE;
  if (types.length === 1) return first;
  if (types.every((t) => t.kind === "choice")) return { kind: "choice", choices: [...new Set(types.flatMap((t) => (t.kind === "choice" ? t.choices : [])))] };
  if (types.every((t) => t.kind === "record")) {
    // A field of one branch is in each value only when each branch has it as a needed field.
    const fields: Record<string, ValueField> = {};
    const counts = new Map<string, number>();
    for (const t of types) {
      if (t.kind !== "record") continue;
      for (const [name, field] of Object.entries(t.fields)) {
        counts.set(name, (counts.get(name) ?? 0) + (field.optional ? 0 : 1));
        const had = fields[name];
        fields[name] = had === undefined ? field : { ...had, type: joinTypes([had.type, field.type]) };
      }
    }
    for (const [name, field] of Object.entries(fields)) fields[name] = { ...field, optional: counts.get(name) !== types.length };
    return { kind: "record", fields, open: types.some((t) => t.kind === "record" && t.open) };
  }
  if (types.every((t) => t.kind === "list")) return { kind: "list", items: joinTypes(types.map((t) => (t.kind === "list" ? t.items : ANY_TYPE))) };
  if (types.every((t) => t.kind === first.kind)) return first;
  return ANY_TYPE;
}

/**
 * This function gives the type of a value from its JSON Schema. It reads `type`, `enum`, `const`, `properties`,
 * `required`, `additionalProperties`, `items`, `anyOf` and `oneOf`. Another schema gives `any`. It does not throw.
 */
export function typeOfSchema(schema: unknown, depth = 0): ValueType {
  if (!isRecord(schema) || depth > MAX_TYPE_DEPTH) return ANY_TYPE;
  const branches = branchesOf(schema);
  if (branches !== undefined) return joinTypes(branches.map((branch) => typeOfSchema(branch, depth + 1)));
  const kind = kindOf(schema);
  switch (kind) {
    case "choice": {
      const values: unknown[] = Array.isArray(schema["enum"]) ? schema["enum"] : [schema["const"]];
      return { kind, choices: values.filter((c): c is string | number | boolean | null => c === null || ["string", "number", "boolean"].includes(typeof c)) };
    }
    case "list":
      // A tuple schema (a list of item schemas) gives the join of its item types.
      return { kind, items: Array.isArray(schema["items"]) ? joinTypes(schema["items"].map((item) => typeOfSchema(item, depth + 1))) : typeOfSchema(schema["items"], depth + 1) };
    case "record": {
      const required = new Set(textsOf(schema["required"]));
      const fields: Record<string, ValueField> = {};
      for (const [name, property] of Object.entries(isRecord(schema["properties"]) ? schema["properties"] : {})) {
        if (UNSAFE_PARTS.has(name)) continue;
        const description = isRecord(property) ? filledText(property["description"]) : undefined;
        fields[name] = { type: typeOfSchema(property, depth + 1), optional: !required.has(name), ...(description === undefined ? {} : { description }) };
      }
      return { kind, fields, open: schema["additionalProperties"] !== false };
    }
    default:
      return { kind };
  }
}

/**
 * This function gives the type at a read path of a value, for example `["files", "0", "name"]`. A list reads a key
 * of digits. It gives `undefined` when the type has no such path, and `any` past a value of the type `any`.
 */
export function typeAtPath(type: ValueType, path: readonly string[]): ValueType | undefined {
  let at: ValueType = type;
  for (const key of path) {
    if (at.kind === "any") return ANY_TYPE;
    if (at.kind === "list" && /^\d+$/.test(key)) at = at.items;
    else if (at.kind === "record" && Object.hasOwn(at.fields, key)) at = (at.fields[key] as ValueField).type;
    else if (at.kind === "record" && at.open) return ANY_TYPE;
    else return undefined;
  }
  return at;
}

/** This function gives a short name of a type for a person, for example `list of text` or `record`. */
export function typeLabel(type: ValueType): string {
  if (type.kind === "list") return `list of ${typeLabel(type.items)}`;
  if (type.kind === "choice") return type.choices.length <= 3 ? `one of ${type.choices.map((c) => JSON.stringify(c)).join(", ")}` : "choice";
  return type.kind;
}

/** This function gives the type of a workflow input from its declaration: `string`, `choice`, `boolean` or `number`. */
export function typeOfInput(declaration: unknown): ValueType {
  const d: Rec = isRecord(declaration) ? declaration : {};
  switch (d["type"]) {
    case "string":
    case "environment":
      return { kind: "text" };
    case "number":
      return { kind: "number" };
    case "boolean":
      return { kind: "boolean" };
    case "choice":
      return { kind: "choice", choices: Array.isArray(d["options"]) ? d["options"].filter((o): o is string | number | boolean => ["string", "number", "boolean"].includes(typeof o)) : [] };
    default:
      return ANY_TYPE;
  }
}

/**
 * This function tells if a value of the type `from` fits an input of the kind `to`. The kind `any` fits each
 * type. A whole number fits a number, and a choice of texts fits a text.
 */
export function typeFits(from: ValueType, to: FieldKind): boolean {
  if (from.kind === "any" || to === "any" || from.kind === to) return true;
  if (to === "number" && from.kind === "integer") return true;
  if (from.kind === "choice") {
    const want = to === "text" ? "string" : to === "number" || to === "integer" ? "number" : to === "boolean" ? "boolean" : undefined;
    return to === "choice" || (want !== undefined && from.choices.every((c) => typeof c === want));
  }
  return to === "choice" && (from.kind === "text" || from.kind === "number" || from.kind === "integer" || from.kind === "boolean");
}

/** The most entries that a catalog keeps. */
const MAX_ENTRIES = 5000;

/** The parts of a path that are names of the object prototype. A path with one of them is not valid. */
const UNSAFE_PARTS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/**
 * This function reads a procedure manifest into a catalog. It does not throw: an entry that it cannot read becomes a
 * problem. The catalog keeps the order of the manifest. An entry can have the optional text fields `package` and
 * `host`: the package that defines the procedure and the host that runs it.
 */
export function catalogOfManifest(manifest: unknown): Catalog {
  if (!isRecord(manifest) || manifest["format"] !== MANIFEST_FORMAT || !Array.isArray(manifest["procedures"])) {
    return { entries: [], problems: [`The value is not a manifest of the format ${MANIFEST_FORMAT}.`] };
  }
  const problems: string[] = [];
  const entries: CatalogEntry[] = [];
  const seen = new Set<string>();
  manifest["procedures"].forEach((value: unknown, index: number) => {
    const path = isRecord(value) ? textsOf(value["path"]) : [];
    if (entries.length >= MAX_ENTRIES) {
      if (index === MAX_ENTRIES) problems.push(`The manifest has more than ${String(MAX_ENTRIES)} procedures. The catalog keeps the first ${String(MAX_ENTRIES)}.`);
      return;
    }
    if (!isRecord(value) || path.length === 0 || path.some((part) => part === "" || part.includes(".") || UNSAFE_PARTS.has(part))) {
      problems.push(`The entry ${String(index)} has no valid path.`);
      return;
    }
    const key = path.join(".");
    if (seen.has(key)) {
      problems.push(`The procedure ${key} occurs two times.`);
      return;
    }
    seen.add(key);
    const fields = fieldsOfSchema(value["input"]);
    const effects: Rec = isRecord(value["effects"]) ? value["effects"] : {};
    const { read, write, defaults } = workspaceInputsOfSchema(value["input"]);
    const required = fields.filter((f) => f.required).map((f) => f.name);
    const description = filledText(value["description"]);
    const pkg = filledText(value["package"]);
    const host = filledText(value["host"]);
    const flow: Rec = isRecord(value["workflow"]) ? value["workflow"] : {};
    const workflow = { id: filledText(flow["id"]), workspace: filledText(flow["workspace"]) };
    entries.push({
      key,
      path,
      ...(description === undefined ? {} : { description }),
      tags: textsOf(value["tags"]),
      ...(pkg === undefined ? {} : { package: pkg }),
      ...(host === undefined ? {} : { host }),
      ...(workflow.id === undefined || workflow.workspace === undefined ? {} : { workflow: { id: workflow.id, workspace: workflow.workspace } }),
      fields,
      ...(isRecord(value["output"]) ? { output: typeOfSchema(value["output"]) } : {}),
      info: {
        ...(host === undefined ? {} : { host }),
        ...(required.length > 0 ? { required } : {}),
        // The input schema: the check and the runner check each value against it (D251).
        ...(isRecord(value["input"]) ? { input: value["input"] } : {}),
        ...(read.length + write.length > 0 ? { workspaces: { ...(read.length > 0 ? { read } : {}), ...(write.length > 0 ? { write } : {}), ...(defaults === undefined ? {} : { defaults }) } } : {}),
        // A destructive procedure is not idempotent, whatever its manifest says.
        ...(effects["idempotent"] === true && effects["destructive"] !== true ? { idempotent: true } : {}),
      },
      readOnly: Array.isArray(effects["writes"]) && effects["writes"].length === 0,
      destructive: effects["destructive"] === true,
    });
  });
  const hash = filledText(manifest["hash"]);
  return { ...(hash === undefined ? {} : { hash }), entries, problems };
}

/** The deepest level of a schema that the search of workspace inputs reads. */
const MAX_WORKSPACE_DEPTH = 8;

/** This function gives the schema that a local `$ref` (`#/$defs/...` or `#/definitions/...`) names, or the schema itself. */
function derefSchema(root: Rec, schema: Rec, seen: ReadonlySet<string> = new Set()): Rec | undefined {
  const ref = schema["$ref"];
  if (typeof ref !== "string") return schema;
  if (seen.has(ref) || !ref.startsWith("#/")) return undefined;
  let target: unknown = root;
  for (const part of ref.slice(2).split("/")) {
    const key = part.replace(/~1/gu, "/").replace(/~0/gu, "~");
    target = isRecord(target) && Object.hasOwn(target, key) ? target[key] : undefined;
  }
  return isRecord(target) ? derefSchema(root, target, new Set([...seen, ref])) : undefined;
}

/** This function writes one part of a JSON Pointer (RFC 6901). */
const pointerPart = (part: string): string => part.replace(/~/gu, "~0").replace(/\//gu, "~1");

/**
 * This function finds the workspace inputs of an input schema: each property with the keyword `x-workspace`. The
 * search reads nested records, the items of a list, the branches of `anyOf`, `oneOf` and `allOf`, and a local `$ref`.
 * A top property keeps its name. A nested one gets a JSON Pointer from the inputs, and the part `*` stands for each
 * item of a list.
 * The keyword `x-workspace-default` of such a property gives its default workspace in the field `defaults`. Two
 * different defaults of one name give no default, thus a `null` value stops the call.
 */
export function workspaceInputsOfSchema(schema: unknown): {
  readonly read: readonly string[];
  readonly write: readonly string[];
  readonly defaults?: Readonly<Record<string, WorkspaceDefault>>;
} {
  const read = new Set<string>();
  const write = new Set<string>();
  const defaults = new Map<string, WorkspaceDefault | null>();
  if (!isRecord(schema)) return { read: [], write: [] };
  const visit = (node: unknown, path: readonly string[], depth: number, seen: ReadonlySet<string>): void => {
    if (!isRecord(node) || depth > MAX_WORKSPACE_DEPTH) return;
    const ref = node["$ref"];
    const next = typeof ref === "string" ? new Set([...seen, ref]) : seen;
    if (typeof ref === "string" && seen.has(ref)) return;
    const one = derefSchema(schema, node, seen);
    if (one === undefined) return;
    const access = one["x-workspace"] ?? node["x-workspace"];
    if (path.length > 0 && (access === "read" || access === "write")) {
      // A top name that starts with "/" is written as a pointer too, thus the two forms do not clash.
      const top = path[0] as string;
      const name = path.length === 1 && top !== "*" && !top.startsWith("/") ? top : `/${path.map(pointerPart).join("/")}`;
      (access === "read" ? read : write).add(name);
      const fallback = workspaceDefaultOfSchema(one["x-workspace-default"] ?? node["x-workspace-default"]);
      if (fallback !== undefined) {
        const before = defaults.get(name);
        // A null marks two different defaults: it stays, thus a third default does not bring one back.
        defaults.set(name, before === undefined || (before !== null && sameDefault(before, fallback)) ? fallback : null);
      }
    }
    if (isRecord(one["properties"])) for (const [key, child] of Object.entries(one["properties"])) visit(child, [...path, key], depth + 1, next);
    if (isRecord(one["items"])) visit(one["items"], [...path, "*"], depth + 1, next);
    for (const branch of [...(Array.isArray(one["anyOf"]) ? one["anyOf"] : []), ...(Array.isArray(one["oneOf"]) ? one["oneOf"] : []), ...(Array.isArray(one["allOf"]) ? one["allOf"] : [])]) visit(branch, path, depth + 1, next);
  };
  visit(schema, [], 0, new Set());
  const known = [...defaults].filter((pair): pair is [string, WorkspaceDefault] => pair[1] !== null);
  return { read: [...read], write: [...write], ...(known.length > 0 ? { defaults: Object.fromEntries(known) } : {}) };
}

/** This function reads the keyword `x-workspace-default`: `caller`, or a record with a filled text `workspace`. Another value gives no default. */
function workspaceDefaultOfSchema(value: unknown): WorkspaceDefault | undefined {
  if (value === "caller") return "caller";
  const workspace = isRecord(value) ? filledText(value["workspace"]) : undefined;
  return workspace === undefined ? undefined : { workspace };
}

const sameDefault = (a: WorkspaceDefault, b: WorkspaceDefault): boolean => (a === "caller" || b === "caller" ? a === b : a.workspace === b.workspace);

/**
 * This function gives the default workspace of a workspace input as a name, for the grant check: the workspace `caller`
 * for the default `caller`. It gives `undefined` when the input has no default.
 */
export function workspaceDefaultOf(workspaces: ProcedureInfo["workspaces"], input: string, caller: string): string | undefined {
  const fallback = workspaces?.defaults !== undefined && Object.hasOwn(workspaces.defaults, input) ? workspaces.defaults[input] : undefined;
  if (fallback === undefined) return undefined;
  return fallback === "caller" ? caller : fallback.workspace;
}

/** One value of a workspace input in the inputs of a call: its path from the inputs, and its value. */
export interface InputTarget {
  readonly at: readonly (string | number)[];
  readonly value: unknown;
  /** True: an expression gives the value, thus only the run knows it. */
  readonly computed: boolean;
  /** True: the inputs have `null` or no value at this place, thus the target is the default workspace of the input. */
  readonly defaulted?: true;
}

/**
 * This function gives the values of a workspace input of `workspaceInputsOfSchema` in the inputs of a call. A JSON
 * Pointer goes into records, and the part `*` goes into each item of a list. A missing value gives one target with the
 * value `undefined`, thus a grant check refuses it. The function `read` gives the value of a document, or `undefined`
 * for an expression: the check reads documents, and the runner reads plain values.
 * With `fallback` (from `workspaceDefaultOf`), a `null` or a missing value on the way gives one target with the value
 * `fallback`. A value of another type still gives the value `undefined`.
 */
export function inputTargets(
  inputs: unknown,
  input: string,
  read: (value: unknown) => { readonly value: unknown } | undefined = (value) => ({ value }),
  fallback?: string,
): readonly InputTarget[] {
  const parts = input.startsWith("/") ? input.slice(1).split("/").map((part) => part.replace(/~1/gu, "/").replace(/~0/gu, "~")) : [input];
  const out: InputTarget[] = [];
  const absent = (at: readonly (string | number)[]): void => {
    out.push(fallback === undefined ? { at, value: undefined, computed: false } : { at, value: fallback, computed: false, defaulted: true });
  };
  const walk = (node: unknown, rest: readonly string[], at: readonly (string | number)[]): void => {
    const known = read(node);
    if (known === undefined) {
      out.push({ at, value: undefined, computed: true });
      return;
    }
    const value = known.value;
    const [head, ...tail] = rest;
    if (head === undefined) {
      if (value === null && fallback !== undefined) absent(at);
      else out.push({ at, value, computed: false });
    } else if (head === "*" && Array.isArray(value)) value.forEach((item, index) => walk(item, tail, [...at, index]));
    else if (head !== "*" && isRecord(value) && Object.hasOwn(value, head)) walk(value[head], tail, [...at, head]);
    else if (value === null || (head !== "*" && isRecord(value))) absent([...at, head]);
    else out.push({ at: [...at, head], value: undefined, computed: false });
  };
  walk(inputs, parts, []);
  return out;
}

/** This function gives the procedures of a catalog in the form that `checkWorkflow` and the runner read. */
export function proceduresOfCatalog(catalog: Catalog): Readonly<Record<string, ProcedureInfo & { readonly idempotent?: boolean }>> {
  return Object.fromEntries(
    catalog.entries.map((entry) => [
      entry.key,
      { ...entry.info, ...(entry.workflow === undefined ? {} : { workflow: true }), ...(entry.output === undefined ? {} : { output: entry.output }), inputKinds: Object.fromEntries(entry.fields.map((field) => [field.name, field.kind])) },
    ]),
  );
}

/**
 * This function gives the entries that change a thing but name no workspace input. The grant check cannot see the
 * workspaces of such a call. Row W24 adds the keyword `x-workspace` to the schemas of the client.
 */
export function grantsUnknown(catalog: Catalog): readonly CatalogEntry[] {
  return catalog.entries.filter((entry) => !entry.readOnly && entry.info.workspaces === undefined);
}

/** This function gives the first value of a new field: its default, its first choice, or an empty value of its kind. */
export function emptyValueOf(field: CatalogField): unknown {
  if (field.default !== undefined) return field.default;
  switch (field.kind) {
    case "choice":
      return field.choices?.[0] ?? "";
    case "number":
    case "integer":
      return 0;
    case "boolean":
      return false;
    case "list":
      return [];
    case "record":
      return {};
    default:
      return "";
  }
}

/** This function gives a new step that calls a procedure of the catalog. Each needed input gets its first value. */
export function procedureStep(entry: CatalogEntry, id?: string): unknown {
  const inputs = Object.fromEntries(entry.fields.filter((f) => f.required).map((f) => [f.name, emptyValueOf(f)]));
  return { type: "step", value: { ...(id === undefined ? {} : { id }), do: { type: ["procedure", ...entry.path], value: inputs } } };
}

/**
 * This function gives a new general workflow: a manual start and one job with one call of the first procedure of
 * the catalog. A general workflow names no GitHub fact.
 */
export function newGeneralWorkflow(catalog: Catalog): unknown {
  const first = catalog.entries[0];
  return {
    type: "workflow",
    value: {
      name: "My workflow",
      workspace: "default",
      triggers: [{ type: ["trigger", "manual"], value: {} }],
      jobs: { main: { type: "job", value: { steps: first === undefined ? [] : [procedureStep(first, first.path[first.path.length - 1])] } } },
    },
  };
}
