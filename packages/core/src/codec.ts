import { type Json, isEnvelope, isRecord } from "./doc.ts";
import { type Result, describe, fail, ok } from "./errors.ts";
import { type Machine, evaluateOnce } from "./evaluate.ts";
import { type Domain, type DomainCodec, domainOf, lineOf, member } from "./types.ts";

/*
 * The codec of the values that JSON cannot write (K140, D40). A document holds such a value as a standard extension:
 * `ext.number` for `NaN`, an infinity and `-0`, `ext.undefined` for `undefined`, and `ext.domain` for a member of a
 * domain with a codec. Thus the same value has the same document in each language (D12).
 */

/** The domains of a machine, by their names. */
type Domains = Readonly<Record<string, Domain>> | undefined;

/** This function gives the codec of a domain, or `undefined` when the domain has no codec. The function is internal: `codecLaws` uses it too. */
export function codecOf(domain: Domain): DomainCodec | undefined {
  const codec: unknown = domain.codec;
  if (typeof codec !== "object" || codec === null) return undefined;
  const { encode, decode } = codec as Partial<DomainCodec>;
  return typeof encode === "function" && typeof decode === "function" ? (codec as DomainCodec) : undefined;
}

/**
 * This function reads the value of an extension `ext.domain` (EXT.DOMAIN). The value is a record with only the text
 * `domain` and the JSON `data`. The codec of the named domain reads the data, and the result must be a member of the
 * domain.
 *
 * @param data - The value of the extension document.
 * @param domains - The domains of the machine.
 * @returns The member, `#NAME?` for a domain without a codec, or `#VALUE!` for data that the codec cannot read.
 */
export function decodeDomain(data: Json, domains: Domains): Result {
  if (!isRecord(data) || typeof data["domain"] !== "string" || !Object.hasOwn(data, "data") || Object.keys(data).length !== 2) {
    return fail("#VALUE!", "The value of ext.domain is a record with only the text domain and the data.");
  }
  const name = data["domain"];
  const domain = domainOf(name, domains);
  if (domain === undefined) return fail("#NAME?", `The machine has no domain ${name}.`);
  const codec = codecOf(domain);
  if (codec === undefined) return fail("#NAME?", `The domain ${name} has no codec.`);
  let value: unknown;
  try {
    value = codec.decode(data["data"] as Json);
  } catch (error) {
    return fail("#VALUE!", `The codec of the domain ${name} cannot read the data: ${describe(error)}`, { cause: error });
  }
  if (!member(value, name, domains)) return fail("#VALUE!", `The codec of the domain ${name} gives a value that is not a member of the domain.`);
  return ok(value);
}

/**
 * This function gives the static type of an extension `ext.domain`: the name of its domain when that domain has a
 * codec. A run then gives a member of the domain or an error, because `decodeDomain` tests the membership.
 *
 * @param data - The value of the extension document.
 * @param domains - The domains of the machine.
 * @returns The name of the domain, or `unknown`.
 */
export function domainTypeOf(data: unknown, domains: Domains): string {
  if (!isRecord(data) || typeof data["domain"] !== "string") return "unknown";
  const domain = domainOf(data["domain"], domains);
  return domain !== undefined && codecOf(domain) !== undefined ? data["domain"] : "unknown";
}

/** This function sets an own data property. Only the key `__proto__` needs `defineProperty`. */
function setOwn(target: Record<string, Json>, key: string, value: Json): void {
  if (key === "__proto__") Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
  else target[key] = value;
}

/** The state of one call of `encodeValue`. */
interface Encoder {
  readonly domains: Domains;
  /** The domains with a codec, in the order of `codecOrder`. */
  readonly codecs: readonly (readonly [string, DomainCodec])[];
  /** The answer of `isJson` for each container that it examined. */
  readonly json: WeakMap<object, boolean>;
  /** The containers on the way from the root to the value. A container on the way again is a cycle. */
  readonly open: Set<object>;
  /** The document of each container that the call wrote. A value that shares its parts writes each part one time (D207). */
  readonly done: Map<object, Json>;
}

/** A list or a record in a walk of `encodeValue`: its keys, and the index of the item that the walk reads. */
interface EncodeFrame {
  readonly source: object;
  /** The keys of a record. A list has `undefined`, and the walk reads its indexes. */
  readonly keys: readonly string[] | undefined;
  readonly size: number;
  at: number;
}

function encodeFrame(source: object): EncodeFrame {
  const keys = Array.isArray(source) ? undefined : Object.keys(source);
  return { source, keys, size: keys === undefined ? (source as readonly unknown[]).length : keys.length, at: 0 };
}

/** This function gives the item at the index of a frame. A hole of a sparse list is `undefined`. */
function itemAt(frame: EncodeFrame): unknown {
  return frame.keys === undefined ? (frame.source as readonly unknown[])[frame.at] : (frame.source as Readonly<Record<string, unknown>>)[frame.keys[frame.at] as string];
}

/**
 * This function tells if JSON writes a value exactly. Such a value is a finite number other than `-0`, a text, a truth
 * value, `null`, or a container of such values. The walk keeps its own stack, thus a value of any depth gets an answer.
 */
function isJson(value: unknown, encoder: Encoder): boolean {
  const first = jsonLeaf(value, encoder);
  if (first !== undefined) return first;
  const stack = [openJson(value as object, encoder)];
  for (;;) {
    const top = stack[stack.length - 1] as EncodeFrame;
    if (top.at === top.size) {
      encoder.json.set(top.source, true);
      stack.pop();
      if (stack.length === 0) return true;
      continue;
    }
    const item = itemAt(top);
    top.at += 1;
    const known = jsonLeaf(item, encoder);
    // Each container on the stack holds the item, and its mark is false already.
    if (known === false) return false;
    if (known === undefined) stack.push(openJson(item as object, encoder));
  }
}

/** This function gives the answer of `isJson` without a walk, or `undefined` for a container that no walk examined. */
function jsonLeaf(value: unknown, encoder: Encoder): boolean | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0);
  if (!Array.isArray(value) && !isRecord(value)) return false;
  return encoder.json.get(value);
}

/** This function starts the walk of a container. A cycle is not JSON, thus the mark stays false until each item is JSON. */
function openJson(container: object, encoder: Encoder): EncodeFrame {
  encoder.json.set(container, false);
  return encodeFrame(container);
}

/** This function gives the text of a number that JSON cannot write, for `ext.number`. */
function numberText(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (value === Number.POSITIVE_INFINITY) return "Infinity";
  if (value === Number.NEGATIVE_INFINITY) return "-Infinity";
  return "-0";
}

/** A list or a record whose document the walk of `encodeTerm` makes. */
interface TermFrame extends EncodeFrame {
  readonly out: Json[] | Record<string, Json>;
}

/** This function gives the term document of a value in one call of `encodeValue`. The walk keeps its own stack. */
function encodeTerm(value: unknown, encoder: Encoder): Json {
  const first = encodeLeaf(value, encoder);
  if (first !== undefined) return first;
  const stack = [openTerm(value as object, encoder)];
  for (;;) {
    const top = stack[stack.length - 1] as TermFrame;
    if (top.at < top.size) {
      const item = itemAt(top);
      const leaf = encodeLeaf(item, encoder);
      if (leaf === undefined) stack.push(openTerm(item as object, encoder));
      else putTerm(top, leaf);
      continue;
    }
    encoder.open.delete(top.source);
    stack.pop();
    const out: Json = { type: top.keys === undefined ? "list" : "record", value: top.out };
    encoder.done.set(top.source, out);
    const parent = stack[stack.length - 1];
    if (parent === undefined) return out;
    putTerm(parent, out);
  }
}

/** This function gives the document of a value without a walk, or `undefined` for a container that the walk must write. */
function encodeLeaf(value: unknown, encoder: Encoder): Json | undefined {
  if (isJson(value, encoder)) return isEnvelope(value) ? { type: "lit", value: value as Json } : (value as Json);
  if (value === undefined) return { type: ["ext", "undefined"], value: null };
  if (typeof value === "number") return { type: ["ext", "number"], value: numberText(value) };
  const known = typeof value === "object" && value !== null ? encoder.done.get(value) : undefined;
  if (known !== undefined) return known;
  for (const [name, codec] of encoder.codecs) {
    if (member(value, name, encoder.domains)) return { type: ["ext", "domain"], value: { domain: name, data: codec.encode(value) } };
  }
  if (!Array.isArray(value) && !isRecord(value)) {
    throw new TypeError(`encodeValue cannot write the value ${describe(value)}: no domain of the machine with a codec holds it.`);
  }
  if (encoder.open.has(value)) throw new TypeError("encodeValue cannot write a value with a cycle.");
  return undefined;
}

function openTerm(source: object, encoder: Encoder): TermFrame {
  encoder.open.add(source);
  return { ...encodeFrame(source), out: Array.isArray(source) ? [] : {} };
}

/** This function puts the document of the item at the index of a frame into the frame, and steps on. */
function putTerm(frame: TermFrame, item: Json): void {
  if (frame.keys === undefined) (frame.out as Json[]).push(item);
  else setOwn(frame.out as Record<string, Json>, frame.keys[frame.at] as string, item);
  frame.at += 1;
}

/**
 * This function writes a host value as a term document of the formula kit (EXT.ENCODE, D40). Thus the same value has
 * the same document in each language (D12).
 *
 * - A value that JSON writes exactly stays as it is. A literal with the shape of an envelope goes into `lit`.
 * - `NaN`, an infinity and `-0` become `ext.number`, and `undefined` becomes `ext.undefined`.
 * - A member of a domain with a codec becomes `ext.domain`. The codec of a domain under another domain comes first
 *   (EXT.SPECIFIC, D109). The order of the names decides between unrelated domains.
 * - A list or a plain record with such a value becomes the construct `list` or `record`.
 *
 * A container at two places of the value gives one document at both places (D207). Thus a value that shares its parts
 * gives a document that shares its parts, and the work grows with the count of distinct containers.
 *
 * @param machine - The machine, or only its domains.
 * @param value - The host value.
 * @returns The document. `decodeValue` gives the value again (EXT.ROUNDTRIP).
 * @throws {TypeError} The value has a cycle, or it is not JSON and no domain with a codec holds it.
 */
export function encodeValue(machine: Pick<Machine, "domains">, value: unknown): Json {
  const domains = machine.domains;
  return encodeTerm(value, { domains, codecs: codecOrder(domains), json: new WeakMap(), open: new Set(), done: new Map() });
}

/**
 * This function gives the domains with a codec in the order of `encodeValue` (EXT.SPECIFIC, D109). The depth of a
 * domain is the count of the other domains with a codec in its line. A deeper domain comes first, and the order of the
 * names decides between domains of the same depth (EXT.TIE). Thus a domain comes before each domain with a codec above it.
 */
function codecOrder(domains: Domains): readonly (readonly [string, DomainCodec])[] {
  const codecs: (readonly [string, DomainCodec])[] = [];
  if (domains === undefined) return codecs;
  let parents = false;
  for (const name of Object.keys(domains).sort()) {
    const domain = domainOf(name, domains);
    const codec = domain === undefined ? undefined : codecOf(domain);
    if (domain === undefined || codec === undefined) continue;
    codecs.push([name, codec]);
    if (Array.isArray(domain.under)) parents = true;
  }
  // Without a parent of a domain with a codec, each depth is zero, thus the order of the names stays.
  if (!parents) return codecs;
  const depth = new Map<string, number>();
  for (const [name] of codecs) {
    const line = lineOf(name, domains);
    depth.set(name, codecs.filter(([other]) => other !== name && line.has(other)).length);
  }
  // The sort is stable, thus the order of the names stays between domains of the same depth.
  return codecs.sort(([a], [b]) => (depth.get(b) as number) - (depth.get(a) as number));
}

/**
 * This function reads a document of `encodeValue` again: it evaluates the document as a term, in an empty context.
 * A bare root value is a literal. An object that the document holds at many places gives two values at most
 * (EXT.SHARED).
 *
 * @param machine - A machine of the formula kit, with the domains of the document.
 * @param doc - The document.
 * @returns The value, or the error of the evaluation.
 */
export function decodeValue(machine: Machine, doc: unknown): Result {
  return evaluateOnce(machine, doc, "lit");
}
