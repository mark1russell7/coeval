import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { checkGitHub, fromGitHub, parseExpression, printExpression, sameJson, splitText, toGitHub, toGitHubObject } from "./index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const corpus = (folder: string): [string, string][] =>
  readdirSync(folder)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()
    .map((name) => [name, readFileSync(join(folder, name), "utf8")]);
const TEMPLATE = corpus(join(here, "..", "corpus", "template"));
const OWN = corpus(join(here, "..", "..", "..", ".github", "workflows"));
const ALL = [...TEMPLATE.map(([name, text]) => [`template/${name}`, text] as const), ...OWN.map(([name, text]) => [`own/${name}`, text] as const)];

const doc = (text: string): unknown => {
  const result = parseExpression(text);
  if (!result.ok) throw new Error(result.issue.message);
  return result.doc;
};

/** This function removes the source texts from the layer, thus the export makes new text. */
function withoutSource(value: unknown): unknown {
  const copy = structuredClone(value) as { value: { layers: { github: Record<string, unknown> } } };
  delete copy.value.layers.github["source"];
  delete copy.value.layers.github["texts"];
  return copy;
}

describe("GitHub expressions", () => {
  it("reads contexts, secrets, operators and functions", () => {
    expect(doc("inputs.version")).toEqual({ type: "ref", value: ["names", "inputs", "version"] });
    expect(doc("secrets.NPM_TOKEN")).toEqual({ type: "secret", value: "NPM_TOKEN" });
    expect(doc("github.event.pull_request.head.repo.full-name")).toEqual({
      type: "ref",
      value: ["names", "github", "event", "pull_request", "head", "repo", "full-name"],
    });
    expect(doc("a && b && c")).toEqual({ type: "and", value: [doc("a"), doc("b"), doc("c")] });
    expect(doc("!cancelled() && (x == 'y' || z != 1)")).toEqual({
      type: "and",
      value: [
        { type: ["ops", "not"], value: [{ type: ["ops", "cancelled"], value: [] }] },
        { type: "or", value: [{ type: ["ops", "eq"], value: [doc("x"), "y"] }, { type: ["ops", "ne"], value: [doc("z"), 1] }] },
      ],
    });
    expect(doc("fromJson(steps.plan.outputs.list)")).toEqual({ type: ["ops", "fromJSON"], value: [doc("steps.plan.outputs.list")] });
    expect(doc("matrix['node']")).toEqual(doc("matrix.node"));
    expect(doc("fromJSON(x)[0]")).toEqual({ type: ["ops", "at"], value: [doc("fromJSON(x)"), 0] });
    expect(doc("github.event.commits.*.message")).toEqual({ type: ["ops", "pluck"], value: [doc("github.event.commits"), "message"] });
    expect(doc("'it''s'")).toEqual({ type: "lit", value: "it's" });
    expect(doc("true")).toEqual({ type: "lit", value: true });
  });

  it("gives the offset of a problem", () => {
    expect(parseExpression("a &&")).toMatchObject({ ok: false, issue: { offset: 4, message: "A term is missing at the end of the text." } });
    expect(parseExpression("nope(1)")).toMatchObject({ ok: false, issue: { offset: 0 } });
    expect(parseExpression("'open")).toMatchObject({ ok: false, issue: { offset: 0 } });
  });

  it("prints a document that reads back to the same document", () => {
    for (const text of [
      "a && (b || c)",
      "(a && b) || c",
      "!(a == b)",
      "x[inputs.key].y",
      "format('{0}-{1}', matrix.os, 'it''s')",
      "github.event.commits.*.message",
      "a < 1 && b >= 2",
      "a.*.b['c']",
      "fromJSON(x).items[0].name",
      "secrets['my-key'] == inputs.x",
    ]) {
      const first = doc(text);
      expect(doc(printExpression(first)), text).toEqual(first);
    }
  });

  it("splits a text at each expression, and a }} in a quoted text does not end it", () => {
    expect(splitText("v${{ inputs.v }}-${{ format('}}') }}")).toEqual([
      { text: "v" },
      { source: " inputs.v ", offset: 4 },
      { text: "-" },
      { source: " format('}}') ", offset: 20 },
    ]);
    expect(splitText("${{ open")).toBeUndefined();
  });
});

describe("the import", () => {
  it("maps a small workflow to the kinds of the core", () => {
    const text = [
      "name: Test",
      "on:",
      "  push:",
      "    branches: [main]",
      "  workflow_dispatch:",
      "    inputs:",
      "      level: { type: string, default: low }",
      "jobs:",
      "  test:",
      "    if: github.event_name == 'push'",
      "    strategy:",
      "      matrix:",
      "        node: [24, 26]",
      "    steps:",
      "      - uses: actions/checkout@v5",
      "      - id: run",
      "        run: echo ${{ matrix.node }}",
      "        env:",
      "          TOKEN: ${{ secrets.TOKEN }}",
      "",
    ].join("\n");
    const result = fromGitHub(text, { file: "test.yml" });
    expect(result.ok).toBe(true);
    const value = (result.doc as { value: Record<string, unknown> }).value;
    expect(value["triggers"]).toMatchObject([{ type: ["trigger", "event"], value: { event: "push" } }, { type: ["trigger", "manual"] }]);
    expect(value["inputs"]).toEqual({ level: { type: "string", default: "low", on: ["manual"] } });
    const job = (value["jobs"] as Record<string, { value: Record<string, unknown> }>)["test"]?.value;
    expect(job?.["if"]).toEqual({ type: ["ops", "eq"], value: [doc("github.event_name"), "push"] });
    expect(job?.["matrix"]).toEqual({ type: "matrix", value: { axes: { node: [24, 26] } } });
    expect(job?.["steps"]).toMatchObject([
      { value: { do: { type: ["github", "action"], value: { uses: "actions/checkout@v5" } } } },
      {
        value: {
          id: "run",
          do: { type: ["github", "run"], value: { script: { type: "template", value: ["echo ", doc("matrix.node")] } } },
          env: { TOKEN: { type: "secret", value: "TOKEN" } },
        },
      },
    ]);
    expect(checkGitHub(result.doc).filter((issue) => issue.level === "error")).toEqual([]);
    expect(toGitHub(result.doc)).toBe(text);
  });

  it("refuses anchors and a text that is not a map", () => {
    expect(fromGitHub("a: &x 1\nb: *x\n")).toMatchObject({ ok: false, issues: [{ level: "error", at: [], message: "The workflow has YAML anchors or aliases. Version 1 of the add-on does not read them." }] });
    expect(fromGitHub("- 1\n")).toMatchObject({ ok: false, issues: [{ level: "error", at: [], message: "A workflow is a map at the top." }] });
    expect(fromGitHub("a: [\n")).toMatchObject({ ok: false, issues: [{ level: "error", at: [], message: "Flow sequence in block collection must be sufficiently indented and end with a ]" }] });
  });

  it("keeps the comments and the form of the other values after an edit", () => {
    const text = "# The release.\nname: Release\non: push\njobs:\n  go:\n    runs-on: ubuntu-latest # The runner.\n    steps:\n      - run: |\n          echo one\n          echo two\n      - run: echo ${{ inputs.a }}\n";
    const result = fromGitHub(text);
    const edited = structuredClone(result.doc) as unknown as { value: { jobs: { go: { value: { steps: { value: { do: { value: { script: unknown } } } }[] } } } } };
    const step = edited.value.jobs.go.value.steps[1];
    if (step === undefined) throw new Error("The step is absent.");
    step.value.do.value.script = { type: "template", value: ["echo ", doc("inputs.b")] };
    const out = toGitHub(edited);
    expect(out).toContain("# The release.");
    expect(out).toContain("# The runner.");
    expect(out).toContain("run: |\n          echo one\n          echo two\n");
    expect(out).toContain("echo ${{ inputs.b }}");
  });
});

describe("the round trip of the corpus", () => {
  it("has the files", () => {
    expect(TEMPLATE.length).toBe(29);
    expect(OWN.length).toBeGreaterThan(0);
  });

  it.each(ALL)("%s: the import has no error, and the export gives the same text", (_name, text) => {
    const result = fromGitHub(text);
    expect(result.issues.filter((issue) => issue.level === "error")).toEqual([]);
    expect(result.ok).toBe(true);
    expect(sameJson(toGitHubObject(result.doc), parse(text))).toBe(true);
    expect(toGitHub(result.doc)).toBe(text);
  });

  it.each(ALL)("%s: new text from the document reads back to the same document", (_name, text) => {
    const first = withoutSource(fromGitHub(text).doc);
    const again = fromGitHub(toGitHub(first));
    expect(again.ok).toBe(true);
    expect(withoutSource(again.doc)).toEqual(first);
  });

  it.each(ALL)("%s: the check of the add-on finds no error", (_name, text) => {
    const errors = checkGitHub(fromGitHub(text).doc).filter((issue) => issue.level === "error");
    expect(errors).toEqual([]);
  });

  it("makes most expressions blocks: few stay text", () => {
    let blocks = 0;
    let texts = 0;
    for (const [, text] of TEMPLATE) {
      const result = fromGitHub(text);
      texts += result.issues.filter((issue) => issue.message.includes("stays a text")).length;
      const layer = (result.doc as unknown as { value: { layers: { github: { texts: Record<string, string[]> } } } }).value.layers.github;
      blocks += Object.values(layer.texts).reduce((sum, list) => sum + list.length, 0);
    }
    expect(texts).toBe(0);
    expect(blocks).toBeGreaterThan(400);
  });
});

describe("a new workflow", () => {
  it("prints a trigger with no options as an empty value", () => {
    const doc = { type: "workflow", value: { triggers: [{ type: ["trigger", "manual"], value: {} }], jobs: { a: { type: "job", value: { steps: [{ type: "step", value: { do: { type: ["github", "run"], value: { script: "echo hi" } } } }] } } } } };
    const text = toGitHub(doc);
    expect(text).toContain("workflow_dispatch:\n");
    expect(text).not.toContain("null");
  });

  // each position of a new null: a value of a key, an item of a list, in the block and in the flow form
  const NULLS: Record<string, unknown> = {
    value: { x: null },
    item: [null],
    "last item": ["a", null],
    "list in a list": [[null]],
    "map in a list": [{ x: null }],
    "list in a map": { x: [null, "a"] },
    "map in a map": { x: { y: null } },
  };
  const SOURCE = "on: push\nconcurrency: {group: g}\npermissions: [read]\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n";

  it.each(Object.entries(NULLS))("reads back a new null at the position '%s', in each form", (_name, value) => {
    const parsed = fromGitHub(SOURCE);
    const flow = structuredClone(parsed.doc) as unknown as { value: { layers: { github: Record<string, unknown> & { keys: Record<string, unknown> } } } };
    flow.value.layers.github.keys["concurrency"] = value;
    flow.value.layers.github.keys["permissions"] = value;
    const block = structuredClone(flow);
    delete block.value.layers.github["source"];
    for (const doc of [flow, block]) {
      const text = toGitHub(doc);
      const back = parse(text) as Record<string, unknown>;
      expect(back["concurrency"]).toEqual(value);
      expect(back["permissions"]).toEqual(value);
    }
    // the flow form keeps the word null, and only a value of a key in the block form is empty
    expect(toGitHub(flow)).not.toMatch(/: *[,}]|, *\]/);
  });

  it("prints a new null of a key in the block form as an empty value, and a new null of a list as null", () => {
    const doc = structuredClone(fromGitHub(SOURCE).doc) as unknown as { value: { layers: { github: Record<string, unknown> & { keys: Record<string, unknown> } } } };
    delete doc.value.layers.github["source"];
    doc.value.layers.github.keys["concurrency"] = { x: null, y: [null] };
    expect(toGitHub(doc)).toContain("concurrency:\n  x:\n  y:\n    - null\n");
  });
});

describe("the repeat of a step (D254)", () => {
  it("refuses a repeat rule in a GitHub workflow, because GitHub Actions has no loop", () => {
    const text = "on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n";
    const doc = fromGitHub(text).doc as any;
    expect(checkGitHub(doc).filter((issue) => issue.level === "error")).toEqual([]);
    doc.value.jobs.a.value.steps[0].value.repeat = { until: { type: "lit", value: true }, passes: 3 };
    const errors = checkGitHub(doc).filter((issue) => issue.level === "error");
    expect(errors.map((issue) => [issue.code, issue.at.join("/")])).toEqual([["github-repeat", "value/jobs/a/value/steps/0/value/repeat"]]);
  });

  it("refuses a group of jobs that repeats (D361)", () => {
    const doc = fromGitHub("on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n").doc as any;
    doc.value.groups = { loop: { jobs: ["a"], repeat: { until: { type: "lit", value: true } } } };
    expect(checkGitHub(doc).filter((issue) => issue.level === "error").map((issue) => [issue.code, issue.at.join("/")])).toEqual([["github-repeat", "value/groups/loop"]]);
  });
});
