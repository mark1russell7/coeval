import { canonicalHash, canonicalJson } from "@mark1russell7/rigor-generators";
import { type Json, docEquals } from "./doc.ts";
import type { ValueType } from "./types.ts";

/**
 * The definition of a domain as data: each function is a text of source code. `domainModule` writes the module of the
 * domain from it, and `domainContentId` gives its content id (TYPE.CONTENT-ID).
 *
 * Each source is one JavaScript expression that gives a function, for example `(value) => value === 1`. It reads only the
 * globals of each host. The id covers the text of the source. It does not cover code that the source reads from another
 * place. The module runs the source as code, thus a definition comes only from an author that the reader trusts.
 */
export interface DomainDefinition {
  /** The name of the domain in the table `domains` of a machine. */
  readonly name: string;
  /** One sentence that tells what the domain holds, as in `Domain`. */
  readonly summary?: string | undefined;
  /** The source of the test `is` of the domain. */
  readonly is: string;
  /** The sources of the codec of the domain. */
  readonly codec?: { readonly encode: string; readonly decode: string } | undefined;
  /** The names of the parents, as in `Domain`. */
  readonly under?: readonly string[] | undefined;
  /** The types of the steps, as in `Domain`. */
  readonly steps?: Readonly<Record<string, ValueType>> | undefined;
  /** The covers, as in `Domain`. */
  readonly covers?: readonly (readonly string[])[] | undefined;
  /** The full list of the members as JSON. With a codec, each item is the JSON that `encode` gives. */
  readonly values?: readonly Json[] | undefined;
  /** Some members as JSON. With a codec, each item is the JSON that `encode` gives. */
  readonly samples?: readonly Json[] | undefined;
}

/** The start of each content id. A new form of the module or of the hash gets a new start, thus an old id does not equal a new one. */
const ID_FORMAT = "domain/1";

/**
 * This function gives the normal form of a definition. An empty list of parents or covers, and an empty record of steps, drop out, because
 * the merge reads each of them as absent.
 *
 * The function throws for data that its canonical JSON does not keep, for example `-0` or `NaN`. With no error, the module has another
 * member than the definition, and two definitions get one id.
 */
function normalOf({ name, summary, is, codec, under, steps, covers, values, samples }: DomainDefinition): Record<string, unknown> {
  for (const [field, data] of Object.entries({ under, steps, covers, values, samples })) {
    if (data !== undefined && !docEquals(JSON.parse(canonicalJson(data)), data)) throw new TypeError(`JSON does not keep the field ${field} of the domain ${name}. Give a codec that writes such a member as other data.`);
  }
  return {
    name,
    summary,
    is,
    codec: codec === undefined ? undefined : { encode: codec.encode, decode: codec.decode },
    under: under?.length === 0 ? undefined : under,
    steps: steps === undefined || Object.keys(steps).length === 0 ? undefined : steps,
    covers: covers?.length === 0 ? undefined : covers,
    values,
    samples,
  };
}

/**
 * This function gives the content id of a definition: a format name and the SHA-256 hash of the canonical JSON of the
 * definition (TYPE.CONTENT-ID). The order of the fields does not change the id. Each change of a source, a parent or a sample gives a new id.
 *
 * @param definition - The definition of the domain.
 * @returns The id, for the field `id` of the domain.
 * @throws {Error} JSON does not keep a value of the definition, for example `-0` or `NaN`.
 */
export function domainContentId(definition: DomainDefinition): string {
  return `${ID_FORMAT}:${canonicalHash(normalOf(definition))}`;
}

/** This function writes a value as an expression that reads its JSON. A literal is not the same, because `__proto__` in it sets the prototype. */
const dataText = (value: unknown): string => `JSON.parse(${JSON.stringify(canonicalJson(value))})`;

/**
 * This function writes the source of the module of a domain (TYPE.CONTENT-ID). The module is an ES module with no import. It
 * exports `name` and `domain`, and `domain.id` is the content id of the definition. Thus two installed copies of the module
 * merge, and two versions of the module are a conflict that names both ids.
 *
 * One definition gives one text on each computer. The function does not run the sources.
 *
 * @param definition - The definition of the domain.
 * @returns The text of the module.
 * @throws {Error} JSON does not keep a value of the definition, for example `-0` or `NaN`.
 */
export function domainModule(definition: DomainDefinition): string {
  const { name, summary, is, codec, under, steps, covers, values, samples } = normalOf(definition) as unknown as DomainDefinition;
  const members = (list: readonly Json[]): string => (codec === undefined ? dataText(list) : `${dataText(list)}.map((data) => decode(data))`);
  // Each source gets its own lines, thus a comment at its end does not hide the bracket.
  const source = (key: string, text: string): string => `  const ${key} = (\n${text}\n  );`;
  const lines = [
    "// `domainModule` of @mark1russell7/coeval wrote this file. Change the definition of the domain, not this file.",
    `export const name = ${JSON.stringify(name)};`,
    "export const domain = /* @__PURE__ */ (() => {",
    source("is", is),
    ...(codec === undefined ? [] : [source("encode", codec.encode), source("decode", codec.decode)]),
    "  return {",
    `    id: ${JSON.stringify(domainContentId(definition))},`,
    "    is,",
    ...(summary === undefined ? [] : [`    summary: ${JSON.stringify(summary)},`]),
    ...(codec === undefined ? [] : ["    codec: { encode, decode },"]),
    ...(under === undefined ? [] : [`    under: ${dataText(under)},`]),
    ...(steps === undefined ? [] : [`    steps: ${dataText(steps)},`]),
    ...(covers === undefined ? [] : [`    covers: ${dataText(covers)},`]),
    ...(values === undefined ? [] : [`    values: ${members(values)},`]),
    ...(samples === undefined ? [] : [`    samples: ${members(samples)},`]),
    "  };",
    "})();",
  ];
  return `${lines.join("\n")}\n`;
}
