import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { addJob, addStep, getIn, refChoices, setNeed } from "@mark1russell7/workflow";
import { GITHUB_CONTEXT_CHOICES, checkGitHub, fromGitHub, toGitHub } from "../index.ts";
import { describe, expect, it } from "vitest";
import { jobDiagram, jobsBoard } from "./diagram.ts";
import { PALETTE, actionStep, blockOf, expressionsOf, githubJob, newWorkflow, runStep, type Block } from "./model.ts";

const CORPUS = join(import.meta.dirname, "../../corpus/template");
const files = readdirSync(CORPUS).filter((name) => name.endsWith(".yml"));

/** This function gives each block of a document, with its children. */
function blocks(doc: unknown): Block[] {
  const block = blockOf(doc);
  const children = block.shape === "op" || block.shape === "template" ? block.slots.flatMap((slot) => blocks(getIn(doc, slot.at))) : [];
  return [block, ...children];
}

const imported = (name: string): unknown => {
  const result = fromGitHub(readFileSync(join(CORPUS, name), "utf8"), { file: name });
  if (!result.ok) throw new Error(name);
  return result.doc;
};

describe("the blocks", () => {
  it("show each expression of the corpus as blocks, with no code", () => {
    let count = 0;
    const code: string[] = [];
    for (const name of files) {
      for (const { at, doc } of expressionsOf(imported(name))) {
        for (const block of blocks(doc)) {
          count++;
          if (block.shape === "code") code.push(`${name} ${at.join("/")}: ${block.text}`);
        }
      }
    }
    expect(code).toEqual([]);
    expect(count).toBeGreaterThan(600);
  });

  it("make each block of the palette a valid expression of GitHub", () => {
    for (const item of PALETTE) {
      const doc = newWorkflow();
      const at = ["value", "jobs", "build", "value", "steps", 1, "value", "if"];
      const withIf = JSON.parse(JSON.stringify(doc));
      withIf.value.jobs.build.value.steps[1].value.if = item.make();
      if (item.id === "secret") continue;
      expect(checkGitHub(withIf).filter((issue) => issue.level === "error"), item.id).toEqual([]);
      const back = fromGitHub(toGitHub(withIf));
      expect(back.ok, item.id).toBe(true);
      if (back.ok) expect(getIn(back.doc, at), item.id).toBeDefined();
    }
  });
});

describe("the edits through the YAML", () => {
  it("export a new workflow that reads back, with a runner for each job", () => {
    const doc = newWorkflow();
    expect(checkGitHub(doc)).toEqual([]);
    const text = toGitHub(doc);
    expect(text).toContain("runs-on: ubuntu-latest");
    expect(text).toContain("workflow_dispatch:\n");
    const back = fromGitHub(text);
    expect(back.ok).toBe(true);
  });

  it("keep the comments of an imported file after a new job and a new step", () => {
    const doc = imported("ci.yml");
    const source = readFileSync(join(CORPUS, "ci.yml"), "utf8");
    const comments = source.split("\n").filter((line) => line.trim().startsWith("#"));
    const { doc: withJob, id } = addJob(doc, "lint", [actionStep("actions/checkout@v4"), runStep("pnpm lint")]);
    const first = Object.keys(getIn(doc, ["value", "jobs"]) as object)[0] ?? "";
    const needed = setNeed(withJob, id, first, true);
    expect(needed.ok).toBe(true);
    if (!needed.ok) return;
    const text = toGitHub(addStep(needed.doc, id, runStep("echo done")));
    for (const line of comments) expect(text).toContain(line.trim());
    const back = fromGitHub(text);
    expect(back.ok).toBe(true);
    if (back.ok) expect(getIn(back.doc, ["value", "jobs", id, "value", "needs"])).toEqual([first]);
  });

  it("offer the GitHub contexts and the matrix in a step", () => {
    const doc = imported("ci.yml");
    const jobs = Object.keys(getIn(doc, ["value", "jobs"]) as object);
    const labels = refChoices(doc, ["value", "jobs", jobs[0] ?? "", "value", "steps", 0, "value", "if"], GITHUB_CONTEXT_CHOICES).map((choice) => choice.label);
    expect(labels).toContain("github.event_name");
  });
});

describe("the diagram", () => {
  it("puts a job after the jobs that it needs, and routes each need", () => {
    let doc = newWorkflow();
    doc = addJob(doc, "release", [runStep("pnpm release")]).doc;
    doc = addJob(doc, "docs", [runStep("pnpm docs")]).doc;
    for (const [job, need] of [["release", "build"], ["docs", "build"], ["release", "docs"]] as const) {
      const result = setNeed(doc, job, need, true);
      if (result.ok) doc = result.doc;
    }
    for (const side of ["right", "bottom"] as const) {
      const diagram = jobDiagram(doc, [], side);
      const box = (id: string) => diagram.boxes.find((item) => item.id === id);
      const axis = side === "right" ? "x" : "y";
      expect(box("release")?.[axis]).toBeGreaterThan(box("docs")?.[axis] ?? Infinity);
      expect(box("docs")?.[axis]).toBeGreaterThan(box("build")?.[axis] ?? Infinity);
      expect(diagram.routes).toHaveLength(3);
      for (const route of diagram.routes) expect(route.d).toMatch(/^M/);
      for (const item of diagram.boxes) {
        expect(item.x).toBeGreaterThanOrEqual(0);
        expect(item.x + item.w).toBeLessThanOrEqual(diagram.width);
      }
    }
  });

  it("gives a valid board of the jobs", () => {
    const doc = imported("reusable-ci.yml");
    const diagram = jobDiagram(doc, [], "right");
    const board = jobsBoard("CI", diagram);
    expect(board.shapes.filter((shape) => shape.kind === "box")).toHaveLength(diagram.boxes.length);
    expect(board.shapes.filter((shape) => shape.kind === "arrow")).toHaveLength(diagram.routes.length);
  });

  it("gives board ids from the job ids, the same in each order of the jobs", () => {
    const long = `deploy_${"x".repeat(60)}`;
    const box = (id: string) => ({ id, x: 0, y: 0, w: 100, h: 56, steps: 1, errors: 0 });
    const route = (from: string, to: string) => ({ id: `${from}->${to}`, from, to, d: "M 0 0", head: { x: 0, y: 0, angle: 0 } });
    // two needs whose plain ids are the same text: a-b to c, and a to b-c
    const boxes = [box("build"), box(long), box(`${long}2`), box("a-b"), box("c"), box("a"), box("b-c")];
    const routes = [route("build", long), route("a-b", "c"), route("a", "b-c")];
    const ids = (order: readonly number[]) => {
      const board = jobsBoard("CI", { boxes: order.map((at) => boxes[at]!), routes: [...routes].reverse(), width: 100, height: 100 });
      return Object.fromEntries(board.shapes.map((shape) => [shape.kind === "box" ? shape.text : `${String(shape.kind)} ${JSON.stringify(shape.kind === "arrow" ? [shape.from, shape.to] : [])}`, shape.id]));
    };
    const first = ids([0, 1, 2, 3, 4, 5, 6]);
    expect(ids([6, 5, 4, 3, 2, 1, 0])).toEqual(first);
    expect(first["build"]).toBe("job-build");
    expect(first["a-b"]).toBe("job-a-b");
    const all = Object.values(first);
    expect(new Set(all).size).toBe(all.length);
    for (const id of all) expect(id).toMatch(/^[A-Za-z0-9_-]{1,40}$/);
    expect(first[long]).toMatch(/^job-deploy_x+-[0-9a-f]{8}$/);
    expect(first[long]).not.toBe(first[`${long}2`]);
  });

  it("lays out each workflow of the corpus", () => {
    for (const name of files) {
      const diagram = jobDiagram(imported(name), [], "right");
      expect(diagram.boxes.length, name).toBe(Object.keys(getIn(imported(name), ["value", "jobs"]) as object).length);
    }
  });
});

it("gives a new job a runner", () => {
  expect(getIn(githubJob([]), ["value", "layers", "github", "keys", "runs-on"])).toBe("ubuntu-latest");
});
