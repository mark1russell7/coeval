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

/** The day after the day on which the shared CI step gives an error in place of a warning. */
const DAY = "2027-01-16T12:00:00Z";
/** A module that starts the tool with its clock at `DAY`, thus a rule of the tool that starts by then applies. */
const CLOCK = `data:text/javascript,${encodeURIComponent(
  `const Real = Date; globalThis.Date = class extends Real { constructor(...args) { super(...(args.length === 0 ? ["${DAY}"] : args)); } static now() { return Real.parse("${DAY}"); } };`,
)}`;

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

/** This function starts the installed tool, the one that `pnpm exec api-report` of the CI step starts, with its clock at `DAY`. */
function toolOf(cwd: string, ...args: string[]): { readonly status: number | null; readonly output: string } {
  const { bin } = JSON.parse(readFileSync(join(TOOL, "package.json"), "utf8")) as { readonly bin: Readonly<Record<string, string>> };
  const run = spawnSync(process.execPath, ["--import", CLOCK, join(TOOL, bin["api-report"] ?? ""), ...args], { cwd, encoding: "utf8" });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

/** This function starts the call of the shared CI step on a request that changes the report of a made-up package from `before` to `after`. */
function gateOfReports(before: string, after: string, bump?: "patch" | "minor"): { readonly status: number | null; readonly output: string } {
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
  write("packages/one/test/api/public-api.txt", before);
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "base");
  write("README.md", "The request.\n");
  write("packages/one/test/api/public-api.txt", after);
  if (bump !== undefined) write(".changeset/change.md", `---\n"made-up": ${bump}\n---\n\nA change.\n`);
  git("add", ".");
  git("commit", "-qm", "request");
  return toolOf(root, "semver", "--base", "HEAD^1");
}

/** This function starts the call of the shared CI step on a request that changes the exports `one` and `two` of a made-up package. */
function gateOf(exports: readonly string[], bump?: "patch" | "minor"): { readonly status: number | null; readonly output: string } {
  return gateOfReports(reportOf(["one", "two"]), reportOf(exports), bump);
}

/** The committed report of the kernel. It has two declarations with the name `Part`. */
const KERNEL = readFileSync(join(ROOT, "packages", "core", "test", "api", "public-api.txt"), "utf8");

/** This function gives the report of the kernel with one more member in its public interface `Part`. */
function kernelWith(member: string): string {
  const head = "### .#Part\nexport interface Part {\n";
  expect(KERNEL.split(head)).toHaveLength(2);
  return KERNEL.replace(head, () => `${head}  ${member}\n`);
}

// The shared CI starts `api-report semver --base <commit>`, and each exit code but 0 is an error from 2027-01-15.
describe("the installed api-report holds the version bump to the change of the API (D403)", () => {
  // The CI step asks for this help to find out if the tool has the command. Version 0.5.40 gave its general help and the exit code 0.
  it("has the help text of the command semver", { timeout: TIMEOUT }, () => {
    const { status, output } = toolOf(ROOT, "semver", "--help");
    expect(output).toContain("Usage: api-report semver [--base <commit>]");
    expect(status).toBe(0);
  });

  it("has the clock of the test", () => {
    const run = spawnSync(process.execPath, ["--import", CLOCK, "-p", "new Date().toISOString() + Date.now()"], { encoding: "utf8" });
    expect(run.stdout.trim()).toBe(`2027-01-16T12:00:00.000Z${Date.parse(DAY)}`);
  });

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

  // Version 0.7.3 read the two declarations as one name, and its type check stopped. Thus each change of `Part` was a break.
  it("passes a change of the kernel that fits with a PATCH (D411)", { timeout: TIMEOUT }, () => {
    const { status, output } = gateOfReports(KERNEL, kernelWith("readonly planted?: number;"), "patch");
    expect(output).toContain("changed: Part (fits)");
    expect(status).toBe(0);
  });

  it("fails for a break of the kernel with a PATCH, and names its cause (D411)", { timeout: TIMEOUT }, () => {
    const { status, output } = gateOfReports(KERNEL, kernelWith("readonly planted: number;"), "patch");
    expect(output).toContain("made-up (packages/one): FAIL: a break of the API needs a MINOR bump from 0.1.0");
    expect(output).toContain("changed: Part (breaks: TS2741: Property 'planted' is missing");
    expect(status).toBe(1);
  });
});
