import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GUIDE } from "./guide.ts";

const config = JSON.parse(readFileSync(new URL("../../../../.github/site.json", import.meta.url), "utf8")) as Record<string, string>;
const listed = (key: string): readonly string[] => (config[key] ?? "").split(",");

describe("the guide", () => {
  it("lists each page of its folder", () => {
    const files = readdirSync(new URL("../content/docs/learn/", import.meta.url)).map((file) => file.replace(/\.mdx?$/, ""));
    expect([...GUIDE].sort()).toEqual(files.sort());
  });

  it("has each page in the site check, with the probe of the guide", () => {
    expect(listed("site-check-pages")).toEqual(expect.arrayContaining(GUIDE.map((slug) => `/learn/${slug}/`)));
    expect(listed("site-check-probe")).toEqual(expect.arrayContaining(GUIDE.map((slug) => `/learn/${slug}/=packages/site/src/guide-probe.ts`)));
  });
});
