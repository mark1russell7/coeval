import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GUIDE } from "./guide.ts";
import { PROBE_FOLDER, PROBES } from "./probes.ts";

const config = JSON.parse(readFileSync(new URL("../../../../.github/site.json", import.meta.url), "utf8")) as Record<string, string>;
const listed = (key: string): readonly string[] => (config[key] ?? "").split(",");

describe("the guide", () => {
  it("lists each page of its folder", () => {
    const files = readdirSync(new URL("../content/docs/learn/", import.meta.url)).map((file) => file.replace(/\.mdx?$/, ""));
    expect([...GUIDE].sort()).toEqual(files.sort());
  });

  it("has each page in the site check, with the probe of the guide", () => {
    expect(listed("site-check-pages")).toEqual(expect.arrayContaining(GUIDE.map((slug) => `/learn/${slug}/`)));
    expect(listed("site-check-probe")).toEqual(expect.arrayContaining(GUIDE.map((slug) => `/learn/${slug}/=${PROBE_FOLDER}/guide.js`)));
  });

  it("has the accessibility probe on each page of this site in the site check", () => {
    // Another package makes the pages of the releases and of the status, and it has its own check.
    const own = listed("site-check-pages").filter((page) => page !== "/releases/" && page !== "/status/");
    const probed = listed("site-check-probe").flatMap((entry, index) => {
      const [page = "", file = ""] = index === 0 ? [own[0], entry] : entry.split("=");
      return Object.keys(PROBES).some((name) => file === `${PROBE_FOLDER}/${name}.js`) ? [page] : [];
    });
    expect(probed.toSorted()).toEqual([...own].sort());
  });
});
