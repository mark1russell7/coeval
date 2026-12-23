import { fail, fromJson, isAlias, isKind, isNamespace, kindNamed, typed, typeName, walk, type Envelope, type EvalFn, type Json, type Kind, type PartShape, type SyntaxProfile, type World, type WorldEntry } from "@mark1russell7/coeval";
import { getAt } from "./edit.ts";
import { pathKey } from "./path-key.ts";

/*
 * The structured editor of the playground (C11, D151). Each function here reads a contract of a kind. No function
 * names a kind, except the kinds `hole` and `ref`: a hole is the empty position, and the value of a ref is a path.
 */

/**
 * The type of a document that names a kind: one key, or the keys of a path through namespaces. A key with a dot stays
 * one key, thus the site finds a kind by its type, not by its display text (`typeName`).
 */
export type KindType = string | readonly string[];

/** This function gives the keys of a type. */
function keysOf(type: KindType): readonly string[] {
  return typeof type === "string" ? [type] : type;
}

/**
 * This function gives the one key of a type, for a menu. The types `"a.b"` and `["a", "b"]` have different keys.
 *
 * @param type - The type.
 * @returns The key.
 */
export function kindKey(type: KindType): string {
  return pathKey(keysOf(type));
}

/** The name of the kind of an empty position. */
export const HOLE_KIND = "hole";

/** The error code of an empty position. */
export const HOLE_CODE = "#HOLE";

/** The evaluator of a hole. It gives an error value, and the kernel adds its place. Thus each state of an edit evaluates. */
export const evalHole: EvalFn = () => fail(HOLE_CODE, "This place is empty. Select a kind for it.");

/**
 * This function gives a new empty position.
 *
 * @returns A document of the kind `hole`.
 */
export function newHole(): Json {
  return typed(HOLE_KIND, []);
}

/**
 * This function tells if a document is an empty position.
 *
 * @param doc - The document.
 * @returns `true` for a document of the kind `hole`.
 */
export function isHole(doc: Json | undefined): boolean {
  const envelope = fromJson(doc);
  return envelope !== undefined && typeName(envelope.type) === HOLE_KIND;
}

/** An input for data. A shape of a contract gives it. */
export type DataEditor =
  | { readonly form: "text" }
  | { readonly form: "number"; readonly whole: boolean; readonly min?: number; readonly max?: number }
  | { readonly form: "one"; readonly values: readonly Json[] };

/**
 * One field of a record, from its contract. A field with `data` is an input. A field with `parts` holds a list or a
 * map, and its new value is empty (D178). Each other field holds a document.
 */
export interface FieldEditor {
  readonly key: string;
  readonly required: boolean;
  readonly data?: DataEditor;
  readonly parts?: "list" | "map";
}

/** The editor of a value. Each form comes from the contract of the kind. */
export type Editor = DataEditor | { readonly form: "record"; readonly fields: readonly FieldEditor[] } | { readonly form: "list" } | { readonly form: "map" } | { readonly form: "term" } | { readonly form: "path" } | { readonly form: "none" };

function dataEditor(shape: PartShape | undefined): DataEditor | undefined {
  if (shape?.shape === "text") return { form: "text" };
  if (shape?.shape === "one") return { form: "one", values: shape.values };
  if (shape?.shape !== "number") return undefined;
  return { form: "number", whole: shape.whole === true, ...(shape.min === undefined ? {} : { min: shape.min }), ...(shape.max === undefined ? {} : { max: shape.max }) };
}

function fieldsOf(shape: Extract<PartShape, { readonly shape: "record" }>): readonly FieldEditor[] {
  const named: readonly (readonly [string, PartShape | undefined])[] = Array.isArray(shape.fields) ? (shape.fields as readonly string[]).map((key) => [key, undefined]) : Object.entries(shape.fields);
  return named.map(([key, field]) => {
    const data = dataEditor(field);
    const parts = field?.shape === "list" || field?.shape === "map" ? { parts: field.shape } : {};
    return { key, required: shape.required?.includes(key) === true, ...(data === undefined ? {} : { data }), ...parts };
  });
}

/**
 * This function gives the editor of the value of a kind from its contract.
 *
 * @param world - The world.
 * @param type - The type that names the kind.
 * @returns The editor. A kind without a contract gives the form `none`, and the JSON stays its editor.
 */
export function editorOf(world: World, type: Envelope["type"]): Editor {
  const parts = kindNamed(world, type)?.parts;
  if (parts === undefined) return typeName(type) === "ref" ? { form: "path" } : { form: "none" };
  const data = dataEditor(parts);
  if (data !== undefined) return data;
  if (parts.shape === "record") return { form: "record", fields: fieldsOf(parts) };
  if (parts.shape === "list" || parts.shape === "map" || parts.shape === "term") return { form: parts.shape };
  return { form: "none" };
}

function emptyData(editor: DataEditor): Json {
  if (editor.form === "text") return "";
  if (editor.form === "one") return editor.values[0] ?? null;
  const low = Math.max(editor.min ?? 0, 0);
  return editor.max === undefined ? low : Math.min(editor.max, low);
}

function emptyField(field: FieldEditor): Json {
  if (field.data !== undefined) return emptyData(field.data);
  if (field.parts === "list") return [];
  return field.parts === "map" ? {} : newHole();
}

function emptyValue(editor: Editor, least: number): Json {
  switch (editor.form) {
    case "text":
    case "number":
    case "one":
      return emptyData(editor);
    case "record":
      return Object.fromEntries(editor.fields.filter((field) => field.required).map((field) => [field.key, emptyField(field)])) as Json;
    case "list":
      return Array.from({ length: least }, newHole);
    case "map":
      return {};
    case "term":
      return newHole();
    case "path":
      // The root `names` alone has no text, because the text `names` reads as a name. The path `self` has a text (D178).
      return ["self"];
    default:
      return null;
  }
}

/** The least count of arguments of the call form of a kind in a profile, or 0. */
function leastArguments(profile: SyntaxProfile | undefined, type: KindType): number {
  const form = profile?.calls?.forms?.find((each) => pathKey([each.kind].flat()) === kindKey(type));
  return form?.min ?? 0;
}

/**
 * This function gives a new document of a kind from its contract. Each necessary position is a hole. With a profile,
 * a list gets a hole for each argument of the call form. Thus the document has a text (D178).
 *
 * @param world - The world.
 * @param type - The type that names the kind.
 * @param profile - The text syntax of the editor, if it has one.
 * @returns The new document.
 */
export function emptyDoc(world: World, type: KindType, profile?: SyntaxProfile): Json {
  return typed(type, emptyValue(editorOf(world, type), leastArguments(profile, type)));
}

/** A kind with the verb `step` and no verb `eval` is a step of a path. It is not a document of a position (D178). */
function isStep(world: World, type: KindType): boolean {
  const verbs = (kindNamed(world, type) as Kind | undefined)?.verbs;
  return verbs !== undefined && Object.hasOwn(verbs, "step") && !Object.hasOwn(verbs, "eval");
}

function shapeAt(parts: PartShape | undefined, key: string): PartShape | undefined {
  if (parts === undefined) return undefined;
  if (parts.shape === "term") return parts;
  if (parts.shape === "list" || parts.shape === "map") return parts.item ?? { shape: "term", ...(parts.of === undefined ? {} : { of: parts.of }) };
  if (parts.shape !== "record") return undefined;
  const fields = parts.fields;
  if (!Array.isArray(fields) && Object.hasOwn(fields, key)) return (fields as Readonly<Record<string, PartShape>>)[key];
  return { shape: "term", ...(parts.of === undefined ? {} : { of: parts.of }) };
}

/** The type of each kind and alias of a table of a world. A kind at the root of the world has a type of one key. */
function typesOf(kinds: Readonly<Record<string, WorldEntry>>, prefix: readonly string[] = []): readonly KindType[] {
  return Object.entries(kinds).flatMap(([key, entry]): readonly KindType[] => {
    if (isKind(entry) || isAlias(entry)) return [prefix.length === 0 ? key : [...prefix, key]];
    return isNamespace(entry) ? typesOf(entry.kinds, [...prefix, key]) : [];
  });
}

/**
 * This function lists the kinds that a position permits (SHAPE.KINDS). A hole is not on the list, because the button
 * that empties a position makes it. The kind `kind` is not on the list, because it has only a view. A step of a path
 * is not on the list (D178).
 *
 * @param world - The world.
 * @param root - The root document.
 * @param path - The path of the position.
 * @returns The types that name the kinds.
 */
export function kindsAt(world: World, root: Json, path: readonly string[]): readonly KindType[] {
  const parent = path.length === 0 ? undefined : fromJson(getAt(root, path.slice(0, -1)));
  const parts = parent === undefined ? undefined : (kindNamed(world, parent.type) as Kind | undefined)?.parts;
  const shape = shapeAt(parts, path.at(-1) ?? "");
  const permitted = shape?.shape === "term" ? shape.kinds : undefined;
  const types = typesOf(world.kinds).filter((type) => type !== HOLE_KIND && type !== "kind" && !isStep(world, type));
  if (permitted === undefined) return types;
  // A permitted path names one kind, or a namespace with each kind below it.
  return types.filter((type) => permitted.some((keys) => kindKey(keysOf(type).slice(0, keys.length)) === pathKey(keys)));
}

/**
 * This function lists the names that the scope rules of a document bind at a position. It reads them from `walk`.
 *
 * @param world - The world.
 * @param root - The root document.
 * @param path - The path of the position.
 * @returns The names.
 */
export function namesAt(world: World, root: Json, path: readonly string[]): readonly string[] {
  const wanted = pathKey(path);
  let found: readonly string[] = [];
  walk(world, root, (visit) => {
    if (pathKey(visit.place) !== wanted) return undefined;
    found = [...visit.names];
    return "skip";
  });
  return found;
}

/** The names of a sequence at one step: the names that the step can read, and the names that a later step binds. */
export interface StepNames {
  readonly before: readonly string[];
  readonly after: readonly string[];
}

/**
 * This function gives the names of a sequence at one of its steps. The scope rules of the kernel give each name. An empty
 * step at the end sees each name, thus the names after a step are the names that the next step does not see.
 *
 * @param world - The world.
 * @param steps - The document of each step of a `seq`.
 * @param step - The index of the step.
 * @returns The names that the step can read, and the names that it cannot read.
 */
export function stepNames(world: World, steps: readonly Json[], step: number): StepNames {
  const root: Json = { type: "seq", value: [...steps, { type: HOLE_KIND, value: null }] };
  const next = new Set(namesAt(world, root, [String(step + 1)]));
  return {
    before: namesAt(world, root, [String(step)]),
    after: namesAt(world, root, [String(steps.length)]).filter((name) => !next.has(name)),
  };
}
