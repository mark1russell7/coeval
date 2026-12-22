import { STD_CAPS, evaluate, makeContext, type Json } from "@mark1russell7/coeval";
import { describe, expect, it } from "vitest";
import { SITE_MACHINE } from "../glyphs/Explorer.tsx";
import { LINK_LIMITS, linkHash, readJson, readLink } from "./link.ts";
import { CHOICE, PAGE_DOCUMENTS, PROGRAMS } from "./programs.ts";

/** A JSON text with a count of lists around each other. */
const nest = (depth: number): string => "[".repeat(depth) + "]".repeat(depth);
const reasonOf = (text: string): string | undefined => {
  const read = readLink(text);
  return read === undefined || read.ok ? undefined : read.reason;
};

describe("the link of the playground", () => {
  it("opens each document of the site with its names and its capabilities", () => {
    for (const { doc, names = {} } of [...PROGRAMS, ...PAGE_DOCUMENTS]) {
      const link = { doc, names, caps: STD_CAPS };
      expect(readLink(decodeURIComponent(linkHash(link)))).toEqual({ ok: true, value: link });
    }
  });

  it("gives a figure with names the same result in the playground", () => {
    const read = readLink(decodeURIComponent(linkHash({ doc: CHOICE, names: { size: 12 }, caps: STD_CAPS })));
    if (read?.ok !== true) throw new Error("The link does not open.");
    const { doc, names, caps } = read.value;
    expect(evaluate(SITE_MACHINE, doc, makeContext(names, caps)).result).toEqual({ ok: true, value: "big" });
  });

  it("keeps the capabilities: a link with none makes a log fail", () => {
    const doc: Json = { type: "log", value: ["a"] };
    const read = readLink(decodeURIComponent(linkHash({ doc, names: {}, caps: [] })));
    if (read?.ok !== true) throw new Error("The link does not open.");
    expect(evaluate(SITE_MACHINE, read.value.doc, makeContext(read.value.names, read.value.caps)).result).toMatchObject({ ok: false, error: { code: "#CAP!" } });
  });

  it("opens an older link, which has only the document", () => {
    expect(readLink('doc={"type":"number","value":1}')).toEqual({ ok: true, value: { doc: { type: "number", value: 1 }, names: {}, caps: STD_CAPS } });
  });

  it("does not read the hash of a heading", () => {
    expect(readLink("how-to-build")).toBeUndefined();
    expect(readLink("")).toBeUndefined();
  });

  it("refuses a text that is not JSON, a record with no document, and a bad context", () => {
    expect(reasonOf("link={")).toMatch(/^The text is not JSON\./);
    expect(reasonOf("link={}")).toBe("The link has no document.");
    expect(reasonOf("link=4")).toBe("The link has no document.");
    expect(reasonOf('link={"doc":1,"names":[1]}')).toBe("The names of the link are not a record.");
    expect(reasonOf('link={"doc":1,"caps":"log"}')).toBe("The capabilities of the link are not a list of names.");
    expect(reasonOf('link={"doc":1,"caps":[{}]}')).toBe("The capabilities of the link are not a list of names.");
  });

  it("refuses a text above a limit, in both forms", () => {
    expect(readJson(nest(LINK_LIMITS.depth)).ok).toBe(true);
    expect(reasonOf(`doc=${nest(LINK_LIMITS.depth + 1)}`)).toBe("The JSON is more than 100 levels deep.");
    expect(reasonOf(`link={"doc":${nest(20_000)}}`)).toBe("The JSON is more than 100 levels deep.");
    expect(reasonOf(`doc=[${"1,".repeat(LINK_LIMITS.values)}1]`)).toBe("The JSON has more than 5000 values.");
    expect(reasonOf(`doc="${"a".repeat(LINK_LIMITS.chars)}"`)).toBe("The text has 50002 characters, and the limit is 50000.");
  });
});
