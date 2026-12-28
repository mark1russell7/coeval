import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const TOOL = join(ROOT, "node_modules", "@mark1russell7", "api-report");
/** The time of one test: it starts git and the tool in processes of their own. */
const TIMEOUT = 30_000;

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** This function gives the text of a report of one entry, with a declaration for each name. */
function reportOf(names: readonly string[]): string {
  const list = names.map((name) => `${name}: .#${name}\n`).join("");
  const texts = names.map((name) => `### .#${name}\nexport declare const ${name}: number;\n`).join("\n");
  return `# The public API of made-up\n\n## . (build/index.d.ts): names\n\n${list}\n## Declarations\n\n${texts}`;
}

/** This function starts the call of the shared CI step on a request that changes the exports `one` and `two` of a made-up package. */
function gateOf(exports: readonly string[], bump?: "patch" | "minor"): { readonly status: number | null; readonly output: string } {
  const root = mkdtempSync(join(tmpdir(), "api-check-"));
  folders.push(root);
  const git = (...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8", stdio: "pipe" });
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write("package.json", '{ "name": "root", "private": true }\n');
  write("pnpm-workspace.yaml", 'packages:\n  - "packages/*"\n');
  write(".changeset/config.json", "{}\n");
  write("packages/one/package.json", '{ "name": "made-up", "version": "0.1.0", "exports": "./build/index.js" }\n');
  write("packages/one/test/api/public-api.txt", reportOf(["one", "two"]));
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "base");
  write("README.md", "The request.\n");
  write("packages/one/test/api/public-api.txt", reportOf(exports));
  if (bump !== undefined) write(".changeset/change.md", `---\n"made-up": ${bump}\n---\n\nA change.\n`);
  git("add", ".");
  git("commit", "-qm", "request");
  const { bin } = JSON.parse(readFileSync(join(TOOL, "package.json"), "utf8")) as { readonly bin: Readonly<Record<string, string>> };
  const run = spawnSync(process.execPath, [join(TOOL, bin["api-report"] ?? ""), "semver", "--base", "HEAD^1"], { cwd: root, encoding: "utf8" });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

// The shared CI starts `api-report semver --base <commit>`, and each exit code but 0 is an error from 2027-01-15.
describe("the installed api-report holds the version bump to the change of the API (D403)", () => {
  it("passes a request that does not change the API", { timeout: TIMEOUT }, () => {
    const { status, output } = gateOf(["one", "two"]);
    expect(output).toContain("made-up (packages/one): pass: no change of the API");
    expect(status).toBe(0);
  });

  it("fails for a removed export with a bump that is too small", { timeout: TIMEOUT }, () => {
    const { status, output } = gateOf(["one"], "patch");
    expect(output).toContain("made-up (packages/one): FAIL: a break of the API needs a MINOR bump from 0.1.0");
    expect(output).toContain("removed: two");
    expect(status).toBe(1);
  });

  it("passes a removed export with a MINOR, and a new export with a PATCH", { timeout: TIMEOUT }, () => {
    expect(gateOf(["one"], "minor").status).toBe(0);
    expect(gateOf(["one", "two", "three"], "patch").status).toBe(0);
  });
});
