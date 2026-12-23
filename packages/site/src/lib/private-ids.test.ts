import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

/** An item id of a private tracker: a prefix of two letters, a hyphen and a number. The pattern does not name an id. */
const PRIVATE_ID = new RegExp(`\\b(?:${["WF", "WS", "TK"].join("|")})-\\d+\\b`, "u");

describe("the private item ids", () => {
  // This repository is public. A name of a private tracker item tells nothing to a reader, and it names a private project.
  it("are in no tracked text file", () => {
    const files = execFileSync("git", ["ls-files", "--", "packages", "docs", "README.md", ".changeset"], { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter((file) => /\.(?:ts|tsx|mts|mjs|md|mdx|json|css|astro)$/u.test(file) && !file.endsWith("pnpm-lock.yaml"));
    expect(files.length).toBeGreaterThan(50);
    const found = files.flatMap((file) =>
      readFileSync(join(root, file), "utf8")
        .split("\n")
        .flatMap((line, index) => (PRIVATE_ID.test(line) ? [`${file}:${index + 1}`] : [])),
    );
    expect(found).toEqual([]);
  });
});
