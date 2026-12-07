import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GITHUB_CONTEXT_TABLE, checkGitHub, fromGitHub, scriptOutputs } from "./index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const yamlTexts = (folder: string): [string, string][] =>
  readdirSync(folder)
    .filter((file) => file.endsWith(".yml") || file.endsWith(".yaml"))
    .map((file) => [file, readFileSync(join(folder, file), "utf8")]);
const CORPUS = [...yamlTexts(join(here, "..", "corpus", "template")), ...yamlTexts(join(here, "..", "..", "..", ".github", "workflows"))];

const NEW_CODES = new Set(["context-unavailable", "function-unavailable", "step-field", "step-output-unknown"]);

/** This function gives the new problems of a YAML text, as the code and the path with slashes. */
function found(text: string): string[][] {
  const result = fromGitHub(text, { file: "test.yml" });
  expect(result.ok).toBe(true);
  return checkGitHub(result.doc)
    .filter((issue) => NEW_CODES.has(issue.code))
    .map((issue) => [issue.code, issue.at.join("/")]);
}

describe("the table of contexts", () => {
  it("has the 34 keys of the GitHub documentation, and only known contexts and functions", () => {
    expect(Object.keys(GITHUB_CONTEXT_TABLE)).toHaveLength(34);
    const contexts = new Set(["github", "env", "vars", "job", "jobs", "steps", "runner", "secrets", "strategy", "matrix", "needs", "inputs"]);
    for (const row of Object.values(GITHUB_CONTEXT_TABLE)) {
      for (const name of row.contexts) expect(contexts).toContain(name);
      for (const name of row.functions) expect(["always", "cancelled", "success", "failure", "hashFiles"]).toContain(name);
    }
  });
});

describe("the contexts of a key", () => {
  it("refuse a context that GitHub does not give at the key, also in a raw key", () => {
    const text = [
      "on: push",
      "env:",
      "  A: ${{ runner.os }}",
      "jobs:",
      "  build:",
      "    if: ${{ matrix.os == 'a' }}",
      "    runs-on: ${{ env.RUNNER }}",
      "    strategy:",
      "      matrix:",
      "        os: [a, b]",
      "    steps:",
      "      - if: ${{ secrets.TOKEN != '' }}",
      "        run: echo hi",
      "",
    ].join("\n");
    expect(found(text)).toEqual([
      ["context-unavailable", "value/env/A"],
      ["context-unavailable", "value/jobs/build/value/if/value/0"],
      ["context-unavailable", "value/jobs/build/value/layers/github/keys/runs-on"],
      ["context-unavailable", "value/jobs/build/value/steps/0/value/if/value/0"],
    ]);
  });

  it("refuse a special function outside its keys", () => {
    const text = [
      "on: push",
      "jobs:",
      "  build:",
      "    runs-on: ubuntu-latest",
      "    outputs:",
      "      key: ${{ hashFiles('a') }}",
      "    steps:",
      "      - if: ${{ always() }}",
      "        run: echo hi",
      "        env:",
      "          KEY: ${{ hashFiles('b') }}",
      "          DONE: ${{ success() }}",
      "",
    ].join("\n");
    expect(found(text)).toEqual([
      ["function-unavailable", "value/jobs/build/value/outputs/key"],
      ["function-unavailable", "value/jobs/build/value/steps/0/value/env/DONE"],
    ]);
  });

  it("give one problem at a path that the core check already tells", () => {
    const text = ["on: push", "jobs:", "  build:", "    if: ${{ steps.a.outcome == 'success' }}", "    runs-on: ubuntu-latest", "    steps:", "      - run: echo hi", ""].join("\n");
    const result = fromGitHub(text);
    const codes = checkGitHub(result.doc).map((issue) => issue.code);
    expect(codes).toContain("ref-name");
    expect(codes).not.toContain("context-unavailable");
  });
});

describe("the outputs of a GitHub step", () => {
  const text = [
    "on: push",
    "jobs:",
    "  build:",
    "    runs-on: ubuntu-latest",
    "    outputs:",
    "      version: ${{ steps.v.outputs.version }}",
    "    steps:",
    "      - id: v",
    '        run: echo "version=1" >> "$GITHUB_OUTPUT"',
    "      - id: tool",
    "        uses: actions/setup-node@v4",
    "      - run: echo done",
    "        env:",
    "          A: ${{ steps.v.outputs.versoin }}",
    "          B: ${{ steps.v.result }}",
    "          C: ${{ steps.tool.outputs.anything }}",
    "          D: ${{ steps.v.outcome }}",
    "          E: ${{ steps.V.Outputs.Version }}",
    "  after:",
    "    needs: build",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: echo done",
    "        env:",
    "          A: ${{ needs.build.outputs.version }}",
    "          B: ${{ needs.build.outputs.other }}",
    "          C: ${{ needs.build.state }}",
    "",
  ].join("\n");

  it("refuse a field that a step does not give, and warn about an output that its script does not write", () => {
    expect(found(text)).toEqual([
      ["step-output-unknown", "value/jobs/build/value/steps/2/value/env/A"],
      ["step-field", "value/jobs/build/value/steps/2/value/env/B"],
    ]);
  });

  it("refuse an output and a field that a needed job does not give", () => {
    const issues = checkGitHub(fromGitHub(text).doc).map((issue) => [issue.code, issue.at.join("/")]);
    expect(issues).toContainEqual(["ref-needs-output", "value/jobs/after/value/steps/0/value/env/B"]);
    expect(issues).toContainEqual(["ref-needs-field", "value/jobs/after/value/steps/0/value/env/C"]);
    expect(issues.filter(([, at]) => at === "value/jobs/after/value/steps/0/value/env/A")).toEqual([]);
    // GitHub reads the keys without case, thus steps.V.Outputs.Version is the output version of the step v.
    expect(issues.filter(([, at]) => at === "value/jobs/build/value/steps/2/value/env/E")).toEqual([]);
  });
});

describe("the outputs of a script", () => {
  const of = (script: unknown) => {
    const result = scriptOutputs(script);
    return { names: [...result.names], open: result.open };
  };

  it("are the fixed names of each write to GITHUB_OUTPUT", () => {
    expect(of('echo "a=1" >> "$GITHUB_OUTPUT"\necho b=2 >> $GITHUB_OUTPUT\nprintf \'c=%s\\n\' "$X" >> "$GITHUB_OUTPUT"')).toEqual({ names: ["a", "b", "c"], open: false });
    expect(of('"tag=1" >> $env:GITHUB_OUTPUT')).toEqual({ names: ["tag"], open: false });
    expect(of('echo "::set-output name=old::1"')).toEqual({ names: ["old"], open: false });
    expect(of({ type: "template", value: ['echo "v=', { type: "ref", value: ["names", "inputs", "v"] }, '" >> $GITHUB_OUTPUT'] })).toEqual({ names: ["v"], open: false });
  });

  it("are open for a computed name, a command output, a script with no write, and a value that is not a text", () => {
    expect(of('echo "$KEY=$VALUE" >> "$GITHUB_OUTPUT"').open).toBe(true);
    expect(of("node version.js >> $GITHUB_OUTPUT").open).toBe(true);
    expect(of('echo "body<<EOF" >> $GITHUB_OUTPUT\necho "$BODY" >> $GITHUB_OUTPUT\necho EOF >> $GITHUB_OUTPUT')).toEqual({ names: ["body"], open: true });
    expect(of("npm test").open).toBe(true);
    expect(of({ type: "template", value: ['echo "', { type: "ref", value: ["names", "inputs", "k"] }, '=1" >> $GITHUB_OUTPUT'] }).open).toBe(true);
    expect(of(42).open).toBe(true);
  });
});

describe("the corpus of real workflows", () => {
  // Each workflow of the corpus runs on GitHub, thus a new problem in it is a false alarm of the check.
  it.each(CORPUS)("%s: has no problem of a context or of a step output", (_name, text) => {
    expect(found(text)).toEqual([]);
  });
});
