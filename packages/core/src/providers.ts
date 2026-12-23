import { type Json, type Key, isRecord } from "./doc.ts";
import { WORK_LIMIT } from "./errors.ts";
import { type PairMemo, type TypeIssue, type ValueType, isUnknown, join, keep, member, recall, spendTypeWork, typeWorkSpent, withTypeWork } from "./types.ts";

/*
 * Type providers (R5 P4, D28). A provider makes a value type from data that a host already has: a JSON Schema or
 * sample values. A host gives such a type to a root of a check, for example the schema of a store for `world`.
 */

/** The type that a provider reads, and the problems of the reading. Each problem tells what the type does not test. */
export interface TypeReading {
  readonly type: ValueType;
  readonly issues: readonly TypeIssue[];
}

/** The deepest schema that `typeFromSchema` reads. A deeper schema reads as `unknown`. */
const MAX_SCHEMA_DEPTH = 256;

/** The keywords that describe a schema and do not test a value. The reading ignores them without an issue. */
const NOTES: ReadonlySet<string> = /* @__PURE__ */ new Set([
  "$schema",
  "$id",
  "$anchor",
  "$comment",
  "$defs",
  "definitions",
  "title",
  "description",
  "default",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
]);

/** The keywords that the reading reads. Each other keyword gives an issue and tests nothing. */
const READ: ReadonlySet<string> = /* @__PURE__ */ new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "anyOf",
  "oneOf",
  "allOf",
  "$ref",
]);

/**
 * The keywords that can permit more values than the other keywords permit. A dynamic reference can reach a schema
 * outside this schema, and `nullable` of OpenAPI 3.0 permits `null`. Thus a schema with one of them reads as `unknown`.
 */
const WIDENING: ReadonlySet<string> = /* @__PURE__ */ new Set(["$dynamicRef", "$recursiveRef", "nullable"]);

/** The keywords of an object without the keyword `type`. They test only the values that are records. */
const OBJECT_KEYS: readonly string[] = ["properties", "required", "additionalProperties"];

/** The form of a local reference: a definition in `$defs` or `definitions` of the root schema. */
const LOCAL_REF = /^#\/(\$defs|definitions)\/([^/]*)$/;

/** The most pairs of members that the meet of two unions builds. A larger meet keeps the first type, which is sound. */
const MAX_MEET_PAIRS = 64;

/** The keywords of one JSON type without the keyword `type`: they test only the records or only the lists. */
interface Condition {
  readonly on: "record" | "list";
  readonly type: ValueType;
  readonly at: readonly Key[];
}

/** A record type of the reading. */
type RecordType = Extract<ValueType, { readonly record: unknown }>;

/** This function tells if a field of a record type can be absent. */
function isOptional(type: RecordType, key: string): boolean {
  return type.optional?.includes(key) === true;
}

/**
 * This function gives the meet of two types of a reading: a type that holds each value of both types. A schema is
 * the conjunction of its keywords, thus its type is the meet of their types. The meet is exact for the forms that a
 * reading makes: base types, lists, records, unions and `one`. A meet of two different forms is `never`.
 *
 * The memo keeps the meet of each pair of types of one reading (D200). A reading shares the type of a definition
 * between its references. Thus a meet without the memo reads a shared part one time for each way to it.
 */
function meet(a: ValueType, b: ValueType, depth: number, memo: PairMemo<ValueType>): ValueType {
  if (depth > MAX_SCHEMA_DEPTH) return a;
  if (typeof a === "string" && typeof b === "string") return meetRules(a, b, depth, memo);
  const known = recall(memo, a, b, depth);
  if (known !== undefined) return known;
  const answer = meetRules(a, b, depth, memo);
  keep(memo, a, b, depth, answer);
  return answer;
}

/** This function holds the rules of the meet of two types, in their order. */
function meetRules(a: ValueType, b: ValueType, depth: number, memo: PairMemo<ValueType>): ValueType {
  if (isUnknown(a, undefined)) return b;
  if (isUnknown(b, undefined)) return a;
  if (a === "never" || b === "never") return "never";
  if (typeof a !== "string" && "one" in a) return { one: a.one.filter((value) => member(value, b)) };
  if (typeof b !== "string" && "one" in b) return { one: b.one.filter((value) => member(value, a)) };
  if (typeof b !== "string" && "union" in b && !(typeof a !== "string" && "union" in a)) return meet(b, a, depth, memo);
  if (typeof a !== "string" && "union" in a) {
    const others = typeof b !== "string" && "union" in b ? b.union : [b];
    if (a.union.length * others.length > MAX_MEET_PAIRS) return a;
    return unionOf(a.union.flatMap((item) => others.map((other) => meet(item, other, depth + 1, memo))));
  }
  if (typeof a === "string" || typeof b === "string") return a === b ? a : "never";
  if ("list" in a && "list" in b) return { list: meet(a.list, b.list, depth + 1, memo) };
  if ("record" in a && "record" in b) return meetRecords(a, b, depth + 1, memo);
  // A list and a record have no common value. Each other pair keeps the first type, which is sound.
  return ("list" in a || "record" in a) && ("list" in b || "record" in b) ? "never" : a;
}

/**
 * This function gives the meet of two record types. A field of both records gets the meet of its types, and it is
 * optional only when both records permit its absence. A closed record has no other field, thus a field of only the
 * other record is absent. When the other record needs that field, no value fits both records.
 */
function meetRecords(a: RecordType, b: RecordType, depth: number, memo: PairMemo<ValueType>): ValueType {
  const fields: Record<string, ValueType> = {};
  const optional: string[] = [];
  const keys = [...Object.keys(a.record), ...Object.keys(b.record).filter((key) => !Object.hasOwn(a.record, key))];
  for (const key of keys) {
    const inA = Object.hasOwn(a.record, key);
    const inB = Object.hasOwn(b.record, key);
    if ((!inA && a.closed === true) || (!inB && b.closed === true)) {
      if ((inA && !isOptional(a, key)) || (inB && !isOptional(b, key))) return "never";
      continue;
    }
    const type = inA && inB ? meet(a.record[key] as ValueType, b.record[key] as ValueType, depth, memo) : ((inA ? a.record[key] : b.record[key]) as ValueType);
    setOwn(fields, key, type);
    if ((!inA || isOptional(a, key)) && (!inB || isOptional(b, key))) optional.push(key);
  }
  const closed = a.closed === true || b.closed === true;
  return { record: fields, ...(optional.length === 0 ? {} : { optional }), ...(closed ? { closed: true } : {}) };
}

/** This function applies a condition to a type: each member of the JSON type of the condition meets its type. */
function narrow(type: ValueType, condition: Condition, memo: PairMemo<ValueType>): ValueType {
  if (typeof type === "string") return type;
  if ("union" in type) return unionOf(type.union.map((item) => narrow(item, condition, memo)));
  if ("one" in type) return { one: type.one.filter((value) => !(condition.on === "list" ? Array.isArray(value) : isRecord(value)) || member(value, condition.type)) };
  return condition.on in type ? meet(type, condition.type, 0, memo) : type;
}

/** The base type of each name of the keyword `type`. */
const BASES: Readonly<Record<string, ValueType>> = { null: "null", boolean: "bool", number: "number", integer: "number", string: "text" };

/** This function sets an own field of a new record. Only the key `__proto__` needs `defineProperty`. */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
  else target[key] = value;
}

/** The union of types: the join of each type, or `never` for no type. */
function unionOf(types: readonly ValueType[]): ValueType {
  return types.reduce<ValueType>((all, type) => join(all, type), "never");
}

/** The most zeros of one value of `enum` or `const` that the type reads as 0 and as -0. */
const MAX_ZEROS = 6;

/**
 * This function gives each form of a JSON value with 0 or -0 at the place of each zero. The value itself comes first.
 * The result is `undefined` for a value with more than `MAX_ZEROS` zeros, or deeper than a type.
 */
function zeroForms(value: Json): readonly Json[] | undefined {
  let zeros = 0;
  // The lists and the records without a zero. Each of them has one reading, and each form shares them.
  const clean = new Set<unknown>();
  const count = (part: unknown, depth: number): boolean => {
    if (part === 0) return (zeros += 1) <= MAX_ZEROS;
    if (!(Array.isArray(part) || isRecord(part)) || clean.has(part)) return true;
    if (depth >= MAX_SCHEMA_DEPTH) return false;
    const before = zeros;
    for (const item of Array.isArray(part) ? part : Object.values(part)) if (!count(item, depth + 1)) return false;
    if (zeros === before) clean.add(part);
    return true;
  };
  if (!count(value, 0)) return undefined;
  if (zeros === 0) return [value];
  let at = 0;
  let flips = 0;
  const form = (part: Json): Json => {
    if (part === 0) return (flips >> at++) % 2 === 1 ? (Object.is(part, -0) ? 0 : -0) : part;
    if (clean.has(part)) return part;
    if (Array.isArray(part)) return part.map(form);
    if (!isRecord(part)) return part;
    const copy: Record<string, Json> = {};
    for (const key of Object.keys(part)) setOwn(copy, key, form(part[key] as Json));
    return copy;
  };
  const out: Json[] = [value];
  for (flips = 1; flips < 2 ** zeros; flips += 1) {
    at = 0;
    out.push(form(value));
  }
  return out;
}

/** The state of one reading of a schema: the root, the issues and the definitions that it read. */
class SchemaReader {
  readonly root: unknown;
  readonly issues: TypeIssue[] = [];
  /** The type of each definition that a reference reached. Each reading of a definition is sound, thus the first stays. */
  readonly defs = new Map<string, ValueType>();
  /** The definitions that the reading has not finished. A reference to one of them is a cycle. */
  readonly open = new Set<string>();
  /** The meets of the reading, by the two types and the depth (D200). */
  readonly meets: PairMemo<ValueType> = new Map();
  /** The number of schemas with an own `$id` around the current schema. A reference inside them has another base. */
  inner = 0;

  constructor(root: unknown) {
    this.root = root;
  }

  issue(at: readonly Key[], reason: string): void {
    this.issues.push({ at, reason });
  }

  /** This method reads one schema: the meet of the types of its keywords, then its conditions. */
  read(schema: unknown, at: readonly Key[], depth: number): ValueType {
    const types: ValueType[] = [];
    const conditions: Condition[] = [];
    this.parts(schema, at, depth, types, conditions);
    let type = types.reduce<ValueType>((all, item) => meet(all, item, 0, this.meets), "unknown");
    for (const condition of conditions) {
      if (isUnknown(type, undefined)) {
        this.issue(condition.at, "The schema has no keyword type. Thus a value of each JSON type fits it, and the type reads it as unknown.");
        break;
      }
      type = narrow(type, condition, this.meets);
    }
    return type;
  }

  /**
   * This method adds the type of each keyword of a schema to `types`, and its conditions to `conditions`. Each type
   * holds each value that the schema accepts. The parts of `allOf` add their keywords too.
   */
  parts(schema: unknown, at: readonly Key[], depth: number, types: ValueType[], conditions: Condition[]): void {
    // Each schema costs one point of the count of the reading (TYPE.WORK, D207).
    spendTypeWork();
    if (depth > MAX_SCHEMA_DEPTH) {
      this.issue(at, `The schema is deeper than ${MAX_SCHEMA_DEPTH} levels. The type reads it as unknown.`);
      return;
    }
    if (schema === true) return;
    if (schema === false) {
      types.push("never");
      return;
    }
    if (!isRecord(schema)) {
      this.issue(at, "A schema is a record or a truth value. The type reads this value as unknown.");
      return;
    }
    let widens = false;
    for (const key of Object.keys(schema)) {
      if (READ.has(key) || NOTES.has(key)) continue;
      if (WIDENING.has(key)) {
        this.issue([...at, key], `The type does not read the keyword ${key}. Thus it reads the schema as unknown.`);
        widens = true;
      } else {
        this.issue([...at, key], `The type does not read the keyword ${key}. It does not test what the keyword tests.`);
      }
    }
    if (widens) return;
    const nested = schema !== this.root && Object.hasOwn(schema, "$id");
    if (nested) this.inner += 1;
    try {
      this.keywords(schema, at, depth, types, conditions);
    } finally {
      if (nested) this.inner -= 1;
    }
  }

  /** This method reads the keywords of a schema that does not permit more values (WIDENING). */
  keywords(schema: Readonly<Record<string, unknown>>, at: readonly Key[], depth: number, types: ValueType[], conditions: Condition[]): void {
    if (Object.hasOwn(schema, "$ref")) {
      // Older drafts ignore each keyword beside $ref. The target alone holds each value in each draft.
      for (const key of Object.keys(schema)) if (READ.has(key) && key !== "$ref") this.issue([...at, key], `The type reads only the target of $ref. It does not test the keyword ${key} beside it.`);
      const type = this.target(schema["$ref"], [...at, "$ref"], depth);
      if (type !== undefined) types.push(type);
      return;
    }
    if (Object.hasOwn(schema, "type")) types.push(this.byType(schema, at, depth));
    else {
      if (OBJECT_KEYS.some((key) => Object.hasOwn(schema, key))) conditions.push({ on: "record", type: this.object(schema, at, depth), at });
      if (Object.hasOwn(schema, "items")) conditions.push({ on: "list", type: this.array(schema, at, depth), at });
    }
    for (const key of ["anyOf", "oneOf", "allOf"]) {
      if (!Object.hasOwn(schema, key)) continue;
      const items = schema[key];
      if (!Array.isArray(items)) {
        this.issue([...at, key], `The value of ${key} is a list of schemas.`);
        continue;
      }
      // Each part of allOf holds each value of the schema, thus its keywords join the keywords of the schema.
      if (key === "allOf") for (const [index, item] of items.entries()) this.parts(item, [...at, key, index], depth + 1, types, conditions);
      // A union holds each value of oneOf too. It does not test that only one schema fits.
      else types.push(unionOf(items.map((item, index) => this.read(item, [...at, key, index], depth + 1))));
    }
    this.values(schema, at, types);
  }

  /** This method reads the target of a reference: a definition of the root schema, or `undefined` for each value. */
  target(ref: unknown, at: readonly Key[], depth: number): ValueType | undefined {
    const match = typeof ref === "string" ? LOCAL_REF.exec(ref) : null;
    let name: string | undefined;
    try {
      // The name is a step of a JSON Pointer in a URI fragment.
      name = match === null ? undefined : decodeURIComponent(match[2] ?? "").replace(/~1/g, "/").replace(/~0/g, "~");
    } catch {
      name = undefined;
    }
    if (match === null || name === undefined) {
      this.issue(at, "The type reads only a $ref to #/$defs/<name> or #/definitions/<name> of the same schema. Thus it reads the schema as unknown.");
      return undefined;
    }
    if (this.inner > 0) {
      this.issue(at, "A $ref inside a schema with its own $id has another base. Thus the type reads the schema as unknown.");
      return undefined;
    }
    const group = match[1] as string;
    const defs = isRecord(this.root) ? this.root[group] : undefined;
    if (!isRecord(defs) || !Object.hasOwn(defs, name)) {
      this.issue(at, `The schema has no definition ${String(ref)}. Thus the type reads the reference as unknown.`);
      return undefined;
    }
    const key = `${group}/${name}`;
    const known = this.defs.get(key);
    if (known !== undefined) return known;
    if (this.open.has(key)) {
      this.issue(at, `The reference ${String(ref)} is in a cycle. The type reads this reference as unknown.`);
      return undefined;
    }
    this.open.add(key);
    try {
      const type = this.read(defs[name], [group, name], depth + 1);
      this.defs.set(key, type);
      return type;
    } finally {
      this.open.delete(key);
    }
  }

  /** This method reads `enum` and `const`: a type for the values of each of them. */
  values(schema: Readonly<Record<string, unknown>>, at: readonly Key[], types: ValueType[]): void {
    if (Object.hasOwn(schema, "enum")) {
      if (Array.isArray(schema["enum"])) types.push(this.oneOf(schema["enum"] as readonly Json[], [...at, "enum"]));
      else this.issue([...at, "enum"], "The value of enum is a list of JSON values.");
    }
    if (Object.hasOwn(schema, "const")) types.push(this.oneOf([schema["const"] as Json], [...at, "const"]));
  }

  /**
   * This method gives the type of some JSON values (TYPE.SCHEMA-ZERO). JSON Schema compares two numbers as numbers,
   * thus a schema with the value 0 accepts -0. The term `one` tells them apart, thus it gets each form of a value.
   */
  oneOf(values: readonly Json[], at: readonly Key[]): ValueType {
    const one: Json[] = [];
    const wide: Json[] = [];
    for (const value of values) {
      const forms = zeroForms(value);
      if (forms === undefined) wide.push(value);
      else for (const form of forms) one.push(form);
    }
    if (wide.length === 0) return { one };
    this.issue(at, `A value has more than ${MAX_ZEROS} numbers 0, and each of them can be -0. The type reads the types of its parts, not the value.`);
    const type = typeFromSamples(wide, { closed: true });
    return one.length === 0 ? type : unionOf([{ one }, type]);
  }

  /** This method reads the keyword `type` with the keywords of an object and of an array. */
  byType(schema: Readonly<Record<string, unknown>>, at: readonly Key[], depth: number): ValueType {
    const raw = schema["type"];
    const names = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : undefined;
    if (names === undefined) {
      this.issue([...at, "type"], "The value of type is a text or a list of texts.");
      return "unknown";
    }
    const types: ValueType[] = [];
    for (const [index, name] of names.entries()) {
      const where = typeof raw === "string" ? [...at, "type"] : [...at, "type", index];
      if (name === "object") types.push(this.object(schema, at, depth));
      else if (name === "array") types.push(this.array(schema, at, depth));
      else if (typeof name === "string" && Object.hasOwn(BASES, name)) {
        if (name === "integer") this.issue(where, "The type reads integer as number. It does not test that the number is whole.");
        types.push(BASES[name] as ValueType);
      } else {
        this.issue(where, `The type ${String(name)} is not a type of JSON Schema. The type reads it as unknown.`);
        return "unknown";
      }
    }
    return unionOf(types);
  }

  /** This method reads an object: its properties, the properties that it needs and the other properties. */
  object(schema: Readonly<Record<string, unknown>>, at: readonly Key[], depth: number): ValueType {
    const fields: Record<string, ValueType> = {};
    const properties = schema["properties"] ?? {};
    if (isRecord(properties)) {
      for (const key of Object.keys(properties)) setOwn(fields, key, this.read(properties[key], [...at, "properties", key], depth + 1));
    } else {
      this.issue([...at, "properties"], "The value of properties is a record of schemas.");
    }
    const required = schema["required"] ?? [];
    const names = Array.isArray(required) ? required.filter((key): key is string => typeof key === "string") : [];
    const needed = new Set(names);
    if (!Array.isArray(required) || names.length !== required.length) this.issue([...at, "required"], "The value of required is a list of texts.");
    // A property that `required` names without a schema can hold each value.
    for (const key of needed) if (!Object.hasOwn(fields, key)) setOwn(fields, key, "unknown");
    const optional = Object.keys(fields).filter((key) => !needed.has(key));
    const other = schema["additionalProperties"];
    // Each property that a pattern names is permitted too, thus the record is closed only without patterns.
    let closed = other === false && !Object.hasOwn(schema, "patternProperties");
    if (other !== undefined && other !== true && other !== false) {
      this.issue([...at, "additionalProperties"], "The type reads additionalProperties with a schema as an open record. The other fields can hold each value.");
      closed = false;
    }
    return { record: fields, ...(optional.length === 0 ? {} : { optional }), ...(closed ? { closed: true } : {}) };
  }

  /** This method reads an array: the schema of its items. */
  array(schema: Readonly<Record<string, unknown>>, at: readonly Key[], depth: number): ValueType {
    const items = schema["items"];
    if (items === undefined) return { list: "unknown" };
    // With prefixItems, the keyword items covers only the items after the prefix.
    if (Object.hasOwn(schema, "prefixItems") || Array.isArray(items)) {
      this.issue([...at, "items"], "The type does not read the items of a tuple. It reads a list of unknown items.");
      return { list: "unknown" };
    }
    return { list: this.read(items, [...at, "items"], depth + 1) };
  }
}

/**
 * This function makes a value type from a JSON Schema (TYPE.SCHEMA). A host uses it for the type of a root, for
 * example the schema of a store for `world`. It reads this subset:
 *
 * - `type`: `null`, `boolean`, `number`, `integer` (as `number`), `string`, `object` and `array`, or a list of them.
 * - `properties`, `required` and `additionalProperties` give a record. `false` closes it, and a property that is not
 *   in `required` is optional.
 * - `items` gives a list. `enum` and `const` give `one`. A number 0 in them gives 0 and -0, because a schema accepts
 *   both (TYPE.SCHEMA-ZERO). `anyOf` and `oneOf` give a union.
 * - `$ref` reads a definition in `$defs` or `definitions` of the same schema (TYPE.SCHEMA-REF). Another reference, a
 *   missing definition and a reference in a cycle read as `unknown`.
 * - `allOf` and the other keywords of a schema give the meet of their types (TYPE.SCHEMA-ALLOF). Records merge their
 *   fields, and a closed part keeps the merge closed.
 *
 * The type holds each value that the schema accepts. Each keyword that the function does not read tests nothing, as
 * `unknown`, and the issues name it. Examples are `minimum` and `pattern`. A schema with `nullable` or `$dynamicRef`
 * reads as `unknown`, because these keywords can permit more values. The function does not throw.
 *
 * The reading is a pass of types with the limit `WORK_LIMIT` (TYPE.WORK, D207). A schema that shares a part reads it
 * at each place, and a definition reads one time. Past the limit, the type is `unknown`, and an issue tells the limit.
 *
 * @param schema - The schema, as JSON.
 * @returns The type, and the problems of the reading with their keys in the schema.
 */
export function typeFromSchema(schema: unknown): TypeReading {
  const reader = new SchemaReader(schema);
  return withTypeWork(
    WORK_LIMIT,
    () => {
      try {
        return { type: reader.read(schema, [], 0), issues: reader.issues };
      } catch (error) {
        if (typeWorkSpent()) throw error;
        // A getter of a host value can throw. The reading then gives the top.
        reader.issue([], `The schema cannot be read: ${error instanceof Error ? error.message : String(error)}`);
        return { type: "unknown", issues: reader.issues };
      }
    },
    () => {
      reader.issue([], `The work of the reading is more than ${WORK_LIMIT} points (#WORK!). The type reads the schema as unknown.`);
      return { type: "unknown", issues: reader.issues };
    },
  );
}

/** The options of `typeFromSamples`. */
export interface SampleOptions {
  /** `true`: the samples show each field, thus each record type is closed. The default is `false`. */
  readonly closed?: boolean;
}

/** The deepest sample that `typeFromSamples` reads. A deeper value gives `unknown`. */
const MAX_SAMPLE_DEPTH = 256;

/**
 * The most values that one reading of samples reads again. JSON has each value at one place, thus a reading of JSON
 * reads nothing again. A host value can hold one object at many places, and the groups of such objects can double at
 * each level. After this count, a group with an object that the reading saw before gives `unknown`.
 */
const MAX_SAMPLE_REPEATS = 100_000;

/** The first reading of a list or a record. When the object was alone in its group, it holds the type and the depth. */
interface FirstReading {
  readonly id: number;
  depth: number;
  type: ValueType | undefined;
}

/** The state of one reading of samples (TYPE.SAMPLES-SHARED). */
class SampleReader {
  readonly closed: boolean;
  /** The first reading of each list and each record. */
  readonly #first = new Map<object, FirstReading>();
  /** The type of each group that holds a repeated object, by its depth and the numbers of its objects. */
  readonly #groups = new Map<string, ValueType>();
  #repeats = 0;

  constructor(closed: boolean) {
    this.closed = closed;
  }

  /** This method gives the type of a group of sample values at one depth. */
  read(values: readonly unknown[], depth: number): ValueType {
    if (depth > MAX_SAMPLE_DEPTH) return values.length === 0 ? "never" : "unknown";
    const bases = new Set<string>();
    // A set holds each object one time, thus an object that is in the group two times has one reading.
    const lists = new Set<readonly unknown[]>();
    const records = new Set<Readonly<Record<string, unknown>>>();
    for (const value of values) {
      if (value === null) bases.add("null");
      else if (value === undefined) bases.add("undefined");
      else if (typeof value === "boolean") bases.add("bool");
      else if (typeof value === "number") bases.add("number");
      else if (typeof value === "string") bases.add("text");
      else if (Array.isArray(value)) lists.add(value);
      else if (isRecord(value)) records.add(value);
      // A value without a type of the kernel, for example a function, has each type.
      else return "unknown";
    }
    const types: ValueType[] = ["null", "undefined", "bool", "number", "text"].filter((base) => bases.has(base));
    if (lists.size > 0) types.push(this.#shared(lists, depth, () => this.#list(lists, depth)));
    if (records.size > 0) types.push(this.#shared(records, depth, () => this.#record(records, depth)));
    return types.length === 1 ? (types[0] as ValueType) : unionOf(types);
  }

  /**
   * This method gives the type of a group of objects. A memo keeps the type of each group with an object that the
   * reading saw before. The first reading of a group makes no memo, thus JSON samples cost no memo. The first reading
   * of one object alone keeps its type with the object, thus each place of a shared object has one type (D207).
   */
  #shared(group: ReadonlySet<object>, depth: number, read: () => ValueType): ValueType {
    const before = this.#first.size;
    const ids: number[] = [];
    let last: FirstReading | undefined;
    for (const item of group) {
      last = this.#first.get(item);
      if (last === undefined) this.#first.set(item, (last = { id: this.#first.size, depth: -1, type: undefined }));
      ids.push(last.id);
    }
    const alone = ids.length === 1 ? last : undefined;
    if (this.#first.size - before === ids.length) {
      const type = read();
      if (alone !== undefined) {
        alone.depth = depth;
        alone.type = type;
      }
      return type;
    }
    if (alone?.type !== undefined && alone.depth === depth) return alone.type;
    const key = `${depth}:${ids.join(",")}`;
    const known = this.#groups.get(key);
    if (known !== undefined) return known;
    for (const item of group) this.#repeats += 1 + (Array.isArray(item) ? item.length : Object.keys(item).length);
    const type = this.#repeats > MAX_SAMPLE_REPEATS ? "unknown" : read();
    this.#groups.set(key, type);
    return type;
  }

  #list(lists: ReadonlySet<readonly unknown[]>, depth: number): ValueType {
    const items: unknown[] = [];
    // A hole of a list holds undefined, thus a loop by index reads it too.
    for (const list of lists) for (let index = 0; index < list.length; index += 1) items.push(list[index]);
    return { list: this.read(items, depth + 1) };
  }

  /** This method joins all records into one record. A field that a record does not have is optional. */
  #record(records: ReadonlySet<Readonly<Record<string, unknown>>>, depth: number): ValueType {
    const groups = new Map<string, unknown[]>();
    for (const record of records) for (const key of Object.keys(record)) if (!groups.has(key)) groups.set(key, []);
    // A record can hide a field of another record from its keys. The field is a part of the type, thus its value counts.
    for (const record of records) for (const key of Object.getOwnPropertyNames(record)) groups.get(key)?.push(record[key]);
    const fields: Record<string, ValueType> = {};
    const optional: string[] = [];
    for (const [key, group] of groups) {
      if (group.length < records.size) optional.push(key);
      setOwn(fields, key, this.read(group, depth + 1));
    }
    return { record: fields, ...(optional.length === 0 ? {} : { optional }), ...(this.closed ? { closed: true } : {}) };
  }
}

/**
 * This function infers a value type from sample values (TYPE.SAMPLES), as a type provider of F# does. A host uses it
 * for the type of a root, for example from some events.
 *
 * - `null`, `undefined`, a truth value, a number and a text give their base types, not their values.
 * - The items of each list join into one type of items.
 * - All records join into one record with each key of the samples. A key that a record does not have is optional.
 * - Values of different forms give a union, as `join` gives. No samples give `never`.
 * - A value without a type of the kernel, for example a function, gives `unknown`.
 *
 * The time is linear in the size of JSON samples. A host value can hold one object at many places. The function reads
 * such an object one time for each group of samples, and the count of its repeated readings has a limit. Past the
 * limit, a part of the type is `unknown` (TYPE.SAMPLES-SHARED).
 *
 * Each sample is a member of the type. A record is open, because samples do not show that a field cannot exist. With
 * `closed: true`, each record is closed, and a reference to a field that no sample has gives `#TYPE!`.
 *
 * @param values - The sample values.
 * @param options - `closed: true` closes each record type.
 * @returns The type.
 */
export function typeFromSamples(values: readonly unknown[], options: SampleOptions = {}): ValueType {
  return new SampleReader(options.closed === true).read(values, 0);
}
