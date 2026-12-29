/**
 * The modules of domains and the laws of their merge (TYPE.CONTENT-ID).
 *
 * The tests write each module into a folder of its own, as a package manager installs a copy, and they import the files. Thus two copies give new
 * function objects. The property tests hold three laws of the merge: equal in both orders, equal in each grouping, and the same with itself.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DomainDefinition, domainContentId, domainModule } from "./domain-modules.ts";
import { codecLaws } from "./codec-laws.ts";
import { scaled } from "./corpus.test-support.ts";
import { STD_MACHINE } from "./stdlib.ts";
import { extendDomain, type MachinePart, MergeError, mergeMachines } from "./merge.ts";
import { type Domain, fits, member } from "./types.ts";

/** The seeds of the properties: `COEVAL_SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["COEVAL_SEED"], [seedOf("domain modules") | 0]);

/** A domain of host values with each field, thus the module needs its codec to make the samples. */
const DAY: DomainDefinition = {
  name: "day",
  summary: 'A day of the "host", as a Date.',
  is: "(value) => value instanceof Date && !Number.isNaN(value.getTime()) // the test",
  codec: { encode: "(value) => value.toISOString()", decode: "function (data) { return new Date(data); }" },
  under: ["moment"],
  steps: { year: "number", __proto__x: { list: "text" } },
  covers: [["past", "future"]],
  samples: ["2026-01-02T00:00:00.000Z"],
};
const HEX: DomainDefinition = { name: "hex", is: '(value) => value === "a" || value === "b"', under: ["text"], values: ["a", "b"] };

let root = "";
let copies = 0;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "coeval-domains-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** This function installs one more copy of the module of a definition, and imports it. */
async function install(definition: DomainDefinition): Promise<{ readonly name: string; readonly domain: Domain }> {
  copies += 1;
  const folder = join(root, `copy-${copies}`);
  mkdirSync(folder);
  const file = join(folder, "domain.mjs");
  writeFileSync(file, domainModule(definition));
  return (await import(/* @vite-ignore */ pathToFileURL(file).href)) as { name: string; domain: Domain };
}

const partOf = (domains: Readonly<Record<string, Domain | undefined>>): MachinePart => ({ domains: Object.fromEntries(Object.entries(domains).filter(([, domain]) => domain !== undefined)) as Record<string, Domain> });

/** The result of a merge without the function objects: the data of each domain, or the paths and the reasons of the conflicts. */
type Outcome = { readonly domains: Readonly<Record<string, unknown>> } | { readonly conflicts: readonly string[] };

const dataOf = ({ id, under, steps, covers }: Domain): unknown => ({ id: id === "" ? undefined : id, under: under ?? [], steps: steps ?? {}, covers: covers ?? [] });

/** This function gives the merge of parts, or `undefined` for a conflict. */
function merged(...parts: readonly MachinePart[]): MachinePart | undefined {
  try {
    return { domains: mergeMachines(...parts).domains ?? {} };
  } catch (error) {
    if (error instanceof MergeError) return undefined;
    throw error;
  }
}

/** This function gives the outcome of a merge. A reason names the ids in the order of the parts, thus the outcome holds its words in one order. */
function outcomeOf(...parts: readonly MachinePart[]): Outcome {
  try {
    const { domains = {} } = mergeMachines(...parts);
    return { domains: Object.fromEntries(Object.keys(domains).sort().map((name) => [name, dataOf(domains[name] as Domain)])) };
  } catch (error) {
    if (!(error instanceof MergeError)) throw error;
    return { conflicts: error.conflicts.map(({ path, reason }) => `${path.join("/")}: ${reason.split(/[ ,.]+/).sort().join(" ")}`).sort() };
  }
}

/** This function gives the outcome of a merge in two steps. A conflict in one of the steps is a conflict of the whole. */
const grouped = (first: MachinePart | undefined, second: MachinePart | undefined): unknown => {
  const whole = first === undefined || second === undefined ? undefined : merged(first, second);
  return whole === undefined ? "conflict" : outcomeOf(whole);
};

/** This function holds the three laws for the parts of a generator, and it counts the merges and the conflicts of the runs. */
async function holdLaws(part: fc.Arbitrary<MachinePart>): Promise<void> {
  const seen = { merged: 0, conflict: 0 };
  for (const seed of SEEDS) {
    await fc.assert(
      fc.property(part, part, part, (a, b, c) => {
        expect(outcomeOf(a, a), "with itself").toEqual(outcomeOf(a));
        expect(outcomeOf(a, b), "in both orders").toEqual(outcomeOf(b, a));
        const left = grouped(merged(a, b), c);
        expect(left, "in each grouping").toEqual(grouped(a, merged(b, c)));
        expect(left, "in one step").toEqual(merged(a, b, c) === undefined ? "conflict" : outcomeOf(a, b, c));
        seen[left === "conflict" ? "conflict" : "merged"] += 1;
      }),
      { seed, numRuns: scaled(300) },
    );
  }
  expect(Math.min(seen.merged, seen.conflict), JSON.stringify(seen)).toBeGreaterThan(20);
}

describe("the module of a domain", () => {
  it("[TYPE.CONTENT-ID] each generated module carries the content id of its definition", async () => {
    for (const definition of [DAY, HEX]) {
      const { name, domain } = await install(definition);
      expect(name).toBe(definition.name);
      expect(domain.id).toBe(domainContentId(definition));
      expect(domain.id).toMatch(/^domain\/1:[0-9a-f]{64}$/);
    }
    // The id is a promise to each installed copy. A change of this text needs a new format name in the id.
    expect(domainContentId(HEX)).toBe("domain/1:82b8fabe988926a6a0fb85ca25cdf614f111a938cc9c9fa7dc27580ee4328fd5");
  });

  it("the module gives each field of the definition, and its codec makes the samples", async () => {
    const { domain } = await install(DAY);
    expect([domain.summary, domain.under, domain.steps, domain.covers]).toEqual([DAY.summary, DAY.under, DAY.steps, DAY.covers]);
    expect(domain.samples).toEqual([new Date("2026-01-02T00:00:00.000Z")]);
    expect([domain.is(new Date(0)), domain.is("2026-01-02")]).toEqual([true, false]);
    const sameDay = (a: unknown, b: unknown): boolean | undefined => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : undefined);
    expect(codecLaws({ ...STD_MACHINE, domains: { day: { ...domain, under: [] } } }, "day", { equal: sameDay })).toEqual([]);
    const hex = await install(HEX);
    expect(Object.keys(hex.domain).sort()).toEqual(["id", "is", "under", "values"]);
    expect([member("a", "hex", { hex: hex.domain }), fits("hex", { one: ["a", "b", "c"] }, { hex: hex.domain })]).toEqual([true, true]);
    // A key such as `__proto__` stays a key.
    const odd = await install({ name: "odd", is: "() => false", steps: JSON.parse('{"__proto__":"number"}') as Record<string, "number"> });
    expect(Object.keys(odd.domain.steps ?? {})).toEqual(["__proto__"]);
  });

  it("[TYPE.CONTENT-ID] the id changes with each field, and it does not change with the order of the fields or with an empty list", () => {
    const ids = [
      DAY,
      { ...DAY, name: "date" },
      { ...DAY, summary: "A day." },
      { ...DAY, is: `${DAY.is} ` },
      { ...DAY, codec: { encode: "(value) => value.toJSON()", decode: DAY.codec?.decode ?? "" } },
      { ...DAY, codec: { encode: DAY.codec?.encode ?? "", decode: "(data) => new Date(data)" } },
      { ...DAY, codec: undefined },
      { ...DAY, under: ["text"] },
      { ...DAY, steps: { year: "text" } },
      { ...DAY, covers: [["past"]] },
      { ...DAY, values: [] },
      { ...DAY, samples: [] },
    ].map(domainContentId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(domainContentId(Object.fromEntries(Object.entries(DAY).reverse()) as unknown as DomainDefinition)).toBe(ids[0]);
    expect(domainContentId({ ...HEX, steps: {}, covers: [], summary: undefined })).toBe(domainContentId(HEX));
    expect(domainModule({ ...HEX, steps: {}, covers: [] })).toBe(domainModule(HEX));
  });

  it("[TYPE.CONTENT-ID] a member that JSON does not keep gives an error, because the module and the id lose it", () => {
    expect(() => domainModule({ ...HEX, values: [-0] })).toThrow("JSON does not keep the field values of the domain hex.");
    for (const lost of [-0, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => domainContentId({ ...HEX, steps: { a: { one: [lost] } } })).toThrow(/JSON/);
    expect(domainContentId({ ...HEX, samples: [0] })).toMatch(/^domain/);
  });
});

describe("the merge of installed copies", () => {
  it("[TYPE.CONTENT-ID] two installed copies of one module merge, and a changed copy is a conflict that names both ids", async () => {
    const [one, two] = [await install(DAY), await install(DAY)];
    expect(one.domain.is).not.toBe(two.domain.is);
    expect(mergeMachines({ domains: { day: one.domain } }, { domains: { day: two.domain } }).domains?.["day"]).toBe(one.domain);
    // The same module without its id: the functions decide, and they are not the same objects.
    const bare = ({ id: _, ...rest }: Domain): Domain => rest;
    expect(outcomeOf({ domains: { day: bare(one.domain) } }, { domains: { day: bare(two.domain) } })).toHaveProperty("conflicts");
    const changed = await install({ ...DAY, is: "(value) => value instanceof Date" });
    const reasons = (): readonly string[] => {
      try {
        mergeMachines({ domains: { day: one.domain } }, { domains: { day: changed.domain } });
        return [];
      } catch (error) {
        return (error as MergeError).conflicts.map(({ reason }) => reason);
      }
    };
    expect(reasons()).toEqual([`Two parts give two different domains for this base type, with the content ids ${one.domain.id} and ${changed.domain.id}.`]);
  });

  it("[TYPE.CONTENT-ID] the merge of domains with ids is equal in both orders and in each grouping, and a merge with itself changes nothing", async () => {
    // Three versions of two domains, three installed copies of each version, and an extension of the first copy.
    const pool: Record<"day" | "hex", Domain[]> = { day: [], hex: [] };
    for (const definition of [DAY, HEX]) {
      const name = definition.name as "day" | "hex";
      for (const summary of ["One.", "Two.", "Three."]) for (let copy = 0; copy < 3; copy += 1) pool[name].push((await install({ ...definition, summary })).domain);
      const extended = mergeMachines({ domains: { [name]: pool[name][0] as Domain } }, extendDomain(name, { steps: { more: "text" } })).domains?.[name];
      pool[name].push(extended as Domain);
    }
    // The first version is the most frequent, thus many of the runs merge.
    const pick = (domains: readonly Domain[]) => fc.oneof({ weight: 6, arbitrary: fc.constantFrom(...domains.slice(0, 3)) }, { weight: 1, arbitrary: fc.constantFrom(...domains) }, { weight: 3, arbitrary: fc.constant(undefined) });
    await holdLaws(fc.record({ day: pick(pool.day), hex: pick(pool.hex) }).map(partOf));
  });

  it("[TYPE.CONTENT-ID] a domain with no id between two parts does not hide an id: the laws hold for parts that share the functions", async () => {
    const is = (value: unknown): boolean => value === 1;
    const ids = [undefined, undefined, "", "v1:a", "v1:a", "v1:b"];
    await holdLaws(fc.constantFrom(...ids).map((id) => partOf({ one: { is, ...(id !== undefined && { id }) } })));
    // The part of the id is the part that the conflict names.
    const part = (id?: string): MachinePart => partOf({ one: { is, ...(id !== undefined && { id }) } });
    expect(() => mergeMachines(part(), part("v1:a"), part("v1:b"))).toThrow(MergeError);
    try {
      mergeMachines(part(), part("v1:a"), part("v1:b"));
    } catch (error) {
      expect((error as MergeError).conflicts.map(({ parts }) => parts)).toEqual([[1, 2]]);
    }
  });

  it("the limit of the laws: a copy with no id merges only with the functions that it has", () => {
    // The merge keeps one copy of a domain, thus it does not know the functions of the other copy. An id on each part removes the limit.
    const [f, g] = [(value: unknown): boolean => value === 1, (value: unknown): boolean => value === 1];
    const [a, b, c] = [partOf({ one: { is: f, id: "v1:a" } }), partOf({ one: { is: g, id: "v1:a" } }), partOf({ one: { is: g } })] as const;
    expect(grouped(merged(a, b), c)).toBe("conflict");
    expect(grouped(a, merged(b, c))).toEqual(outcomeOf(a));
  });
});
