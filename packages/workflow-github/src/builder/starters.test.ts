import { checkWorkflow, proceduresOfCatalog, type WorkflowIssue } from "@mark1russell7/workflow";
import { describe, expect, it } from "vitest";
import { checkGitHub, fromGitHub, toGitHub } from "../index.ts";
import { SAMPLE_STARTS } from "./catalog.ts";
import { blankPlaces, marksIn, openBlanks, STARTER_TASKS, STARTERS, startersByTask, type WorkflowStarter } from "../starters.ts";
import { STARTER_CATALOG, starterDoc } from "./starters.ts";
import type { Path } from "./model.ts";

/** The examples that fill each mark in the test. */
const FILL: Readonly<Record<string, string>> = {
  "<owner>": "octo-org",
  "<image>": "web-app",
  "<node version>": "24",
  "<install command>": "npm ci",
  "<test command>": "npm test",
  "<package folder>": ".",
  "<repository folder>": "/srv/app",
  "<topic>": "k3v9-daily-check",
  "<workflow name>": "CI",
  "<documents folder>": "/srv/guides",
};

const errorsOf = (starter: WorkflowStarter, doc: unknown): readonly WorkflowIssue[] =>
  (starter.source.kind === "github" ? checkGitHub(doc) : checkWorkflow(doc, { procedures: proceduresOfCatalog(STARTER_CATALOG), starts: SAMPLE_STARTS.entries })).filter((issue) => issue.level === "error");

const under = (at: readonly unknown[], path: Path): boolean => path.every((key, index) => at[index] === key) || at.every((key, index) => path[index] === key);

/** This function replaces each mark of a text or a document with its example. */
function filled(starter: WorkflowStarter): unknown {
  const fill = (text: string): string => Object.entries(FILL).reduce((out, [mark, value]) => out.split(mark).join(value), text);
  if (starter.source.kind === "github") {
    const result = fromGitHub(fill(starter.source.text), { file: `${starter.id}.yml` });
    expect(result.ok).toBe(true);
    return result.ok ? result.doc : undefined;
  }
  return JSON.parse(fill(JSON.stringify(starter.source.doc)));
}

describe("the starters of the gallery", () => {
  it("have unique ids, tasks of the gallery, and a group for each task", () => {
    expect(new Set(STARTERS.map((starter) => starter.id)).size).toBe(STARTERS.length);
    for (const starter of STARTERS) expect(STARTER_TASKS).toContain(starter.task);
    expect(startersByTask().map((group) => group.task)).toEqual([...STARTER_TASKS]);
    expect(startersByTask().flatMap((group) => group.starters)).toHaveLength(STARTERS.length);
  });

  it.each(STARTERS.map((starter) => [starter.id, starter] as const))("%s opens with no import problem, and each blank has a place", (_id, starter) => {
    const { doc, problems } = starterDoc(starter);
    expect(problems).toEqual([]);
    for (const { blank, paths } of blankPlaces(doc, starter.blanks)) expect(paths.length, blank.mark).toBeGreaterThan(0);
    // A GitHub starter gives its YAML again, byte for byte.
    if (starter.source.kind === "github") expect(toGitHub(doc)).toBe(starter.source.text);
  });

  it.each(STARTERS.map((starter) => [starter.id, starter] as const))("%s has errors only at its blanks, and none when they are filled", (_id, starter) => {
    const { doc } = starterDoc(starter);
    const places = blankPlaces(doc, starter.blanks).flatMap((item) => item.paths);
    for (const issue of errorsOf(starter, doc)) expect(places.some((path) => under(issue.at, path)), `${issue.code} at ${issue.at.join("/")}`).toBe(true);
    const done = filled(starter);
    expect(blankPlaces(done, starter.blanks).every((item) => item.paths.length === 0)).toBe(true);
    expect(errorsOf(starter, done)).toEqual([]);
  });

  it("gives a fresh document each time, so an edit does not change the starter", () => {
    const general = STARTERS.find((starter) => starter.source.kind === "general");
    if (general === undefined) throw new Error("no general starter");
    const first = starterDoc(general).doc as { value: { name: string } };
    first.value.name = "changed";
    expect((starterDoc(general).doc as { value: { name: string } }).value.name).not.toBe("changed");
  });
});

describe("the entry /starters", () => {
  it("imports nothing, so a host loads it with no builder and no YAML parser", async () => {
    const { readFile } = await import("node:fs/promises");
    const text = await readFile(new URL("../starters.ts", import.meta.url), "utf8");
    expect(text).not.toMatch(/^\s*(import|export .* from)\b/m);
  });
});

describe("the marks of a blank", () => {
  it("are each text value that holds the mark, in the order of the document", () => {
    const doc = { a: "x <m> y", b: ["<m>", 3, null, { c: "no" }], d: { e: "<m><m>" } };
    expect(marksIn(doc, "<m>")).toEqual([["a"], ["b", 0], ["d", "e"]]);
    expect(marksIn("plain", "<m>")).toEqual([]);
  });

  it("are not in the source text that an import keeps, and a layer below the workflow is a place to fill", () => {
    const doc = { type: "workflow", value: { name: "<m>", layers: { github: { source: "name: <m>", texts: { "[1]": ["<m>"] }, extra: "<m>" } }, triggers: [{ layers: { github: { source: "<m>" } } }] } };
    expect(marksIn(doc, "<m>")).toEqual([
      ["value", "name"],
      ["value", "layers", "github", "extra"],
      ["value", "triggers", 0, "layers", "github", "source"],
    ]);
  });

  it("openBlanks gives the first place of each blank that is not filled", () => {
    const blank = (mark: string) => ({ mark, label: mark, hint: "" });
    expect(openBlanks({ a: ["<m>", "<m>"], b: "<n>" }, [blank("<n>"), blank("<gone>"), blank("<m>")])).toEqual([
      { blank: blank("<n>"), at: ["b"] },
      { blank: blank("<m>"), at: ["a", 0] },
    ]);
    for (const starter of STARTERS) expect(openBlanks(starterDoc(starter).doc, starter.blanks).map((item) => item.blank), starter.id).toEqual([...starter.blanks]);
  });
});
