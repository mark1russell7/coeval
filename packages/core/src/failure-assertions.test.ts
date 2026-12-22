import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const packages = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The number of lines after `expect(x.ok).toBe(false)` in which the test examines the error of `x`. */
const NEAR = 6;

/** The fields that tell why a result is a failure. */
const DETAIL = "(?:error|issues?|problems|why|reason|targets)";

/** This function gives each line of a test text that examines only `ok: false`, thus each failure passes there. */
function bareFailures(text: string): number[] {
  const lines = text.split("\n");
  return lines.flatMap((line, index) => {
    if (/(?:toMatchObject\(|\w: )\{ ok: false \}/.test(line)) return [index + 1];
    const flag = /expect\((.*)\.ok(?:, [^()]*)?\)\.toBe\(false\)/.exec(line);
    if (flag === null) return [];
    // The error of a name is examined in the lines that follow. The result of an expression has no name to examine.
    const name = /^(?:\w+\??\.)*\w+\??$/.test(flag[1] ?? "") ? (flag[1] ?? "").replace(/\?$/, "") : undefined;
    const examined = name !== undefined && new RegExp(`\\b${name.replace(/[.?\\]/g, "\\$&")}\\??\\.${DETAIL}\\b`).test(lines.slice(index + 1, index + 1 + NEAR).join("\n"));
    return examined ? [] : [index + 1];
  });
}

describe("the assertions of a failure", () => {
  it("[AGREE.FAILURES-NAMED] each test that expects a failure examines its code and place, its issue or its reason", () => {
    const files = readdirSync(packages, { recursive: true, encoding: "utf8" }).filter((name) => /^[^/\\]+[/\\]src[/\\].*\.test\.tsx?$/.test(name) && !name.includes("failure-assertions.test"));
    expect(files.length).toBeGreaterThan(50);
    const bare = files.flatMap((name) => bareFailures(readFileSync(join(packages, name), "utf8")).map((line) => `${name}:${line}`));
    expect(bare).toEqual([]);
  });

  it("finds each form of a bare failure, and lets a named failure pass", () => {
    const bare = ["expect(f(1)).toMatchObject({ ok: false });", "expect(agree(m, d)).toMatchObject({ ok: true, result: { ok: false } });", "expect(f(1).ok).toBe(false);", "expect(f(1).ok, source).toBe(false);", "expect(result.ok).toBe(false);\nexpect(other.error.code).toBe(1);"];
    for (const text of bare) expect(bareFailures(text), text).toEqual([1]);
    const named = ['expect(f(1)).toMatchObject({ ok: false, error: { code: "#CAP!", place: [] } });', "expect(result.ok).toBe(false);\nif (result.ok) return;\nexpect(result.error.code).toBe(1);", "expect(trace?.ok).toBe(false);\nexpect(trace?.error?.code).toBe(1);", "expect(back.ok && same(back.doc)).toBe(false);"];
    for (const text of named) expect(bareFailures(text), text).toEqual([]);
  });
});
