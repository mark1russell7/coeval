// The groups of jobs that repeat as one unit (D361): the check, the scope of the expressions, the graph and the edits.
import { describe, expect, test } from "vitest";
import { type Key } from "@mark1russell7/coeval";
import { checkWorkflow, groupsOf, outputChoices, refChoices, removeJob, renameJob, scopeAt, workflowGraph } from "./index.ts";

const ref = (...path: readonly string[]): unknown => ({ type: "ref", value: ["names", ...path] });
const step = (id: string, value: Record<string, unknown> = {}): unknown => ({ type: "step", value: { id, do: { type: ["procedure", "work", id], value } } });
const job = (value: Record<string, unknown> = {}): unknown => ({ type: "job", value: { steps: [step("run")], ...value } });
const group = (jobs: readonly string[], repeat: Record<string, unknown> = { until: true }): unknown => ({ jobs, repeat });
const flow = (jobs: Record<string, unknown>, groups?: Record<string, unknown>): { type: string; value: Record<string, unknown> } => ({
  type: "workflow",
  value: { name: "Review", workspace: "w", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs, ...(groups === undefined ? {} : { groups }) },
});
const codes = (doc: unknown, options = {}): readonly string[] => checkWorkflow(doc, options).map((issue) => `${issue.code} ${issue.at.join(".")}`);

/** A writer and a critic that repeat until the critic accepts, with one job before them and one after. */
const review = (): ReturnType<typeof flow> =>
  flow(
    {
      ask: job(),
      draft: job({ needs: ["ask"], steps: [step("write", { notes: ref("pass", "carry"), round: ref("pass", "number") })], outputs: { text: ref("steps", "write") } }),
      critic: job({ needs: ["draft"], outputs: { ok: ref("steps", "run", "ok"), notes: ref("steps", "run", "notes") } }),
      send: job({ needs: ["critic"] }),
    },
    { review: group(["draft", "critic"], { until: ref("jobs", "critic", "outputs", "ok"), passes: 5, carry: ref("jobs", "critic", "outputs", "notes") }) },
  );

describe("the groups of jobs that repeat", () => {
  test("a good group has no problem, and its needs are the needs that leave it", () => {
    expect(codes(review())).toEqual([]);
    expect(groupsOf(review())).toMatchObject([{ id: "review", jobs: ["draft", "critic"], needs: ["ask"], repeat: { passes: 5 } }]);
  });

  test("a job outside the group that is between two of its jobs is an error", () => {
    const between = flow({ a: job(), b: job({ needs: ["a"] }), c: job({ needs: ["b"] }) }, { loop: group(["a", "c"]) });
    expect(codes(between)).toEqual(["group-cycle value.groups.loop.jobs"]);
    expect(codes(flow({ a: job(), b: job({ needs: ["a"] }), c: job({ needs: ["b"] }) }, { loop: group(["a", "b", "c"]) }))).toEqual([]);
  });

  test("two groups that need each other are an error, and two groups in a line are not", () => {
    const jobs = { a1: job(), a2: job({ needs: ["b2"] }), b1: job({ needs: ["a1"] }), b2: job() };
    expect(codes(flow(jobs, { a: group(["a1", "a2"]), b: group(["b1", "b2"]) }))).toContain("group-cycle value.groups.a.jobs");
    expect(codes(flow({ ...jobs, a2: job() }, { a: group(["a1", "a2"]), b: group(["b1", "b2"]) }))).toEqual([]);
  });

  test.each([
    ["an empty group", { loop: group([]) }, "group-empty value.groups.loop.jobs"],
    ["an unknown job", { loop: group(["a", "x"]) }, "group-job value.groups.loop.jobs.1"],
    ["a job two times", { loop: group(["a", "a"]) }, "group-job-twice value.groups.loop.jobs.1"],
    ["a job in two groups", { one: group(["a"]), two: group(["a"]) }, "group-job-twice value.groups.two.jobs.0"],
    ["the id of a job", { a: group(["a"]) }, "group-id value.groups.a"],
    ["a bad id", { "1x": group(["a"]) }, "group-id value.groups.1x"],
  ])("%s is an error", (_name, groups, code) => {
    expect(codes(flow({ a: job() }, groups))).toEqual([code]);
  });

  test("the rule of a group reads the jobs of the group and the pass, and nothing else", () => {
    const rule = (until: unknown): readonly string[] => {
      const doc = review();
      doc.value["groups"] = { review: group(["draft", "critic"], { until }) };
      return checkWorkflow(doc).map((issue) => issue.code);
    };
    expect(rule(ref("jobs", "ask", "result"))).toEqual(["ref-group"]);
    expect(rule(ref("jobs", "critic", "outputs", "nothing"))).toEqual(["ref-job-output"]);
    expect(rule(ref("pass", "value"))).toEqual(["ref-pass"]);
    expect(rule(ref("steps", "run"))).toEqual(["ref-name"]);
    expect(rule(ref("pass", "number"))).toEqual([]);
  });

  test("a job outside a group reads no pass", () => {
    const doc = flow({ a: job({ steps: [step("run", { round: ref("pass", "number") })] }) });
    expect(checkWorkflow(doc).map((issue) => issue.code)).toEqual(["ref-name"]);
  });

  test("the limit of passes of the runner covers a group", () => {
    const doc = flow({ a: job() }, { loop: group(["a"], { until: true, passes: 20, every: 1e9 }) });
    expect(codes(doc, { maxPasses: 10 })).toEqual(["repeat-passes value.groups.loop.repeat.passes", "repeat-value value.groups.loop.repeat.every"]);
  });

  test("a repeat with an unknown field does not pass the check", () => {
    expect(codes(flow({ a: job() }, { loop: { jobs: ["a"], repeat: { until: true, times: 2 } } })).length).toBeGreaterThan(0);
    expect(codes(flow({ a: job() }, { loop: { jobs: ["a"] } })).length).toBeGreaterThan(0);
  });

  test("the choices of a rule are the outputs of the jobs of the group", () => {
    const at: readonly Key[] = ["value", "groups", "review", "repeat", "until"];
    expect(scopeAt(review(), at)?.jobs).toEqual(new Set(["draft", "critic"]));
    const read = refChoices(review(), at).filter((choice) => choice.group === "jobs").map((choice) => choice.label);
    expect(read).toEqual(["jobs.draft.outputs.text", "jobs.critic.outputs.ok", "jobs.critic.outputs.notes"]);
    expect(new Set(outputChoices(review(), at).map((choice) => choice.job))).toEqual(new Set(["draft", "critic"]));
  });

  test("the graph names the group of a job, and it has no edge back", () => {
    const graph = workflowGraph(review());
    expect(graph.nodes.filter((node) => node.kind === "job").map((node) => [node.label, node.group])).toEqual([["ask", undefined], ["draft", "review"], ["critic", "review"], ["send", undefined]]);
    expect(graph.layers).toEqual([["ask"], ["draft"], ["critic"], ["send"]]);
  });

  test("a rename and a removal of a job change its group", () => {
    const renamed = renameJob(review(), "critic", "judge");
    expect(renamed.ok && codes(renamed.doc)).toEqual([]);
    expect(renamed.ok && groupsOf(renamed.doc)[0]?.jobs).toEqual(["draft", "judge"]);
    expect(groupsOf(removeJob(review(), "draft"))[0]?.jobs).toEqual(["critic"]);
    expect(removeJob(flow({ a: job(), b: job() }, { loop: group(["a"]) }), "a")).toEqual(flow({ b: job() }));
  });
});
