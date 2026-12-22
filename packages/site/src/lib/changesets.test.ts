import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const cli = join(root, "node_modules", "@mark1russell7", "ste-lint", "dist", "cli.js");
const folder = mkdtempSync(join(tmpdir(), "changesets-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** This function gives the text of a changeset as Changesets writes it into a changelog: a list item after a commit hash. */
function changelogLine(changeset: string): string {
  const body = changeset.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, "").trim();
  const [first = "", ...rest] = body.split(/\r?\n/u);
  return ["- 0123abc: " + first, ...rest.map((line) => (line === "" ? "" : `  ${line}`))].join("\n");
}

/**
 * This function lints a changelog with one entry for each name, and gives the exit code and the output of the linter.
 * One process reads all the files, thus the time does not grow with a process for each changeset.
 */
function lint(entries: readonly (readonly [name: string, line: string])[]): { readonly code: number | null; readonly output: string } {
  const files = entries.map(([name, line]) => {
    const file = join(folder, name, "CHANGELOG.md");
    rmSync(dirname(file), { recursive: true, force: true });
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `# Changelog\n\n## 0.0.0\n\n### Patch Changes\n\n${line}\n`);
    return file;
  });
  const result = spawnSync(process.execPath, [cli, "--config", join(root, "ste.config.json"), ...files], { cwd: root, encoding: "utf8" });
  return { code: result.status, output: result.stdout };
}

describe("each changeset as a line of a changelog", () => {
  // Changesets writes a commit hash before the text, and the hash is one more word of the first sentence. A sentence of
  // 25 words in a changeset is thus 26 words in the changelog, and the versions pull request fails the linter.
  it("finds the extra word of the hash", () => {
    const text = "The table `OPERATIONS` gives each change of a workflow document as data: an id, a summary, a JSON Schema of its input and a pure function.";
    const bad = changelogLine(`---\n"a": patch\n---\n\n${text}\n`);
    expect(lint([["probe", bad]]).code).toBe(1);
    // One entry with a fault between good entries fails, and the output names its folder.
    const mixed = lint([["good", "- 0123abc: The parser is faster."], ["bad", bad], ["last", "- 0123abc: The parser is faster."]]);
    expect(mixed.code).toBe(1);
    expect(mixed.output).toMatch(/bad[\\/]CHANGELOG\.md/u);
  });

  it("obeys the writing rules for each open changeset", () => {
    const names = readdirSync(join(root, ".changeset")).filter((file) => file.endsWith(".md") && file !== "README.md");
    const entries = names
      .map((name) => [name.replace(/\.md$/u, ""), changelogLine(readFileSync(join(root, ".changeset", name), "utf8"))] as const)
      .filter(([, line]) => line !== "- 0123abc: ");
    // A linter without a file reads the whole repository.
    if (entries.length === 0) return;
    const result = lint(entries);
    expect(result.code, result.output).toBe(0);
  });
});
