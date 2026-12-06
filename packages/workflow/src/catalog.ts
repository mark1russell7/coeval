import { isRecord } from "@mark1russell7/coeval";
import type { ProcedureInfo } from "./check.ts";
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
  readonly fields: readonly CatalogField[];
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
    const one: Rec = isRecord(property) ? property : {};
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
    const read = fields.filter((f) => f.workspace === "read").map((f) => f.name);
    const write = fields.filter((f) => f.workspace === "write").map((f) => f.name);
    const required = fields.filter((f) => f.required).map((f) => f.name);
    const description = filledText(value["description"]);
    const pkg = filledText(value["package"]);
    const host = filledText(value["host"]);
    entries.push({
      key,
      path,
      ...(description === undefined ? {} : { description }),
      tags: textsOf(value["tags"]),
      ...(pkg === undefined ? {} : { package: pkg }),
      ...(host === undefined ? {} : { host }),
      fields,
      info: {
        ...(host === undefined ? {} : { host }),
        ...(required.length > 0 ? { required } : {}),
        ...(read.length + write.length > 0 ? { workspaces: { ...(read.length > 0 ? { read } : {}), ...(write.length > 0 ? { write } : {}) } } : {}),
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

/** This function gives the procedures of a catalog in the form that `checkWorkflow` and the runner read. */
export function proceduresOfCatalog(catalog: Catalog): Readonly<Record<string, ProcedureInfo & { readonly idempotent?: boolean }>> {
  return Object.fromEntries(catalog.entries.map((entry) => [entry.key, entry.info]));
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
