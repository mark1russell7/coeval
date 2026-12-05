import { BASE_STARTS, MANIFEST_FORMAT, SAMPLE_WORKFLOW, STARTS_FORMAT, checkWorkflow, getIn, setIn, startsOf } from "@mark1russell7/workflow";
import { fromGitHub, toGitHub } from "@mark1russell7/workflow-github";
import { describe, expect, it } from "vitest";
import {
  GITHUB_STARTS,
  axisValueOf,
  matrixAxes,
  matrixRuns,
  newTrigger,
  retryText,
  startEntryOf,
  startGroups,
  timeText,
  timeZones,
  triggerText,
  unitOf,
} from "./workflow-builder.ts";
import { SAMPLE_MANIFEST, SAMPLE_STARTS, SAMPLE_STARTS_DOC, loadHostCatalog } from "./workflow-catalog.ts";

const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("the catalog of starts of the builder (W27)", () => {
  it("has the base starts and the sample events and feeds, with no problem", () => {
    expect(SAMPLE_STARTS.problems).toEqual([]);
    expect(SAMPLE_STARTS.entries.map((entry) => entry.key)).toEqual([
      ...BASE_STARTS.map((entry) => entry.key),
      '["event","message"]',
      '["event","release"]',
      '["feed","team","tasks"]',
      '["feed","team","notes"]',
    ]);
    expect(GITHUB_STARTS.problems).toEqual([]);
  });

  it("puts the starts in the groups of the picker, and an add-on kind in the last group", () => {
    const addOn = { ...BASE_STARTS[0], key: '["webhook"]', kind: "webhook", label: "A webhook" } as (typeof BASE_STARTS)[number];
    const groups = startGroups([...SAMPLE_STARTS.entries, addOn]);
    expect(groups.map((group) => [group.label, group.entries.length])).toEqual([
      ["A person, a time or a call", 3],
      ["An event of the host", 2],
      ["A record of a workspace", 2],
      ["Other starts", 1],
    ]);
    expect(startGroups(BASE_STARTS).map((group) => group.label)).toEqual(["A person, a time or a call"]);
  });

  it("finds the entry of a trigger, and a new trigger is a copy", () => {
    const feed = SAMPLE_STARTS.entries.find((entry) => entry.kind === "feed");
    if (feed === undefined) throw new Error("no feed");
    const trigger = newTrigger(feed);
    expect(startEntryOf(SAMPLE_STARTS, trigger)).toBe(feed);
    expect(trigger).toEqual(feed.trigger);
    expect(trigger).not.toBe(feed.trigger);
    expect(startEntryOf(SAMPLE_STARTS, { type: ["trigger", "event"], value: { event: "unknown" } })).toBeUndefined();
    expect(triggerText(trigger)).toBe("On a record of tasks in the workspace team");
    expect(triggerText({ type: ["trigger", "event"], value: { event: "pull_request", types: ["opened", "closed"] } })).toBe("On the event pull request: opened, closed");
  });

  it("gives the check no start warning for a start of the catalog, and one for another start", () => {
    const withStart = (trigger: unknown) => setIn(SAMPLE_WORKFLOW, ["value", "triggers"], [trigger]);
    const starts = SAMPLE_STARTS.entries;
    for (const entry of starts) expect(checkWorkflow(withStart(newTrigger(entry)), { starts }).filter((issue) => issue.code.endsWith("-unknown"))).toEqual([]);
    const other = checkWorkflow(withStart({ type: ["trigger", "feed"], value: { from: "team", collection: "secrets" } }), { starts });
    expect(other.map((issue) => [issue.code, issue.level])).toContainEqual(["feed-unknown", "warning"]);
  });

  it("keeps the types of a GitHub event through the YAML", () => {
    const pull = GITHUB_STARTS.entries.find((entry) => entry.key === '["event","pull_request"]');
    if (pull === undefined) throw new Error("no pull request");
    const trigger = setIn(newTrigger(pull), ["value", "types"], ["opened", "closed"]);
    const read = fromGitHub(toGitHub(setIn(fromGitHubDoc(), ["value", "triggers"], [trigger])), { file: "w.yml" });
    expect(read.ok && getIn(read.doc, ["value", "triggers", 0, "value", "types"])).toEqual(["opened", "closed"]);
  });

  it("loads a catalog of a host by its format", async () => {
    const starts = await loadHostCatalog("http://host/starts", answer(SAMPLE_STARTS_DOC));
    expect(starts.kind === "starts" && starts.starts.entries.length).toBe(SAMPLE_STARTS.entries.length);
    const wrapped = await loadHostCatalog("http://host/call", answer({ output: { format: STARTS_FORMAT, feeds: [{ workspace: "a", collection: "b" }] } }));
    expect(wrapped.kind === "starts" && wrapped.starts.entries.at(-1)?.key).toBe('["feed","a","b"]');
    const procedures = await loadHostCatalog("http://host/manifest", answer(SAMPLE_MANIFEST));
    expect(procedures.kind === "procedures" && procedures.catalog.entries.length).toBeGreaterThan(0);
    expect(await loadHostCatalog("http://host/x", answer({}, 404))).toEqual({ kind: "problem", problem: "The host answered 404." });
    expect((await loadHostCatalog("http://host/x", answer({ format: MANIFEST_FORMAT, procedures: [] }))).kind).toBe("problem");
    expect((await loadHostCatalog("http://host/x", answer({ format: "other/1" }))).kind).toBe("problem");
  });

  it("gives the time zones of the browser, with UTC", () => {
    expect(timeZones()).toContain("UTC");
    expect(new Set(timeZones()).size).toBe(timeZones().length);
  });
});

describe("the run rules of the builder (W27)", () => {
  it("shows a time in its largest whole unit", () => {
    expect([600, 90, 3600, 7200, 1, 0].map(timeText)).toEqual(["10 minutes", "90 seconds", "1 hour", "2 hours", "1 second", "0 seconds"]);
    expect(unitOf(0.5).id).toBe("s");
  });

  it("gives the words of a retry rule, with the defaults of the runner", () => {
    expect(retryText({ tries: 3 })).toBe("At most 3 tries. The first wait is 1 second, and each next wait is 2 times longer.");
    expect(retryText({ tries: 2, delay: 5, factor: 1, cap: 60 })).toBe("At most 2 tries. The first wait is 5 seconds, and each next wait is the same, up to 1 minute.");
  });

  it("reads the axes of a matrix in each form, and counts the runs", () => {
    const job = (matrix: unknown) => ({ type: "job", value: { matrix } });
    const matrix = (axes: unknown, more: object = {}) => job({ type: "matrix", value: { axes, ...more } });
    const forms = matrix({ bare: [1, 2], lit: { type: "lit", value: ["a", "b", "c"] }, list: { type: "list", value: [true] }, expr: { type: ["ref"], value: "inputs.x" } });
    expect(matrixAxes(forms).map((axis) => [axis.name, axis.values])).toEqual([
      ["bare", [1, 2]],
      ["lit", ["a", "b", "c"]],
      ["list", [true]],
      ["expr", undefined],
    ]);
    expect(matrixRuns(forms)).toBeUndefined();
    expect(matrixRuns(matrix({ node: [20, 22], os: { type: "list", value: ["linux", "mac", "windows"] } }))).toBe(6);
    expect(matrixRuns(matrix({ node: [20, 22] }, { include: [] }))).toBeUndefined();
    expect(matrixRuns(matrix({ node: [] }))).toBe(0);
    expect(matrixRuns({ type: "job", value: {} })).toBe(1);
  });

  it("reads a typed value of an axis", () => {
    expect(["18", "true", "false", "1.5e3", "-2", "018", "v1", " x "].map(axisValueOf)).toEqual([18, true, false, 1500, -2, "018", "v1", "x"]);
  });
});

/** A small GitHub workflow document. */
function fromGitHubDoc(): unknown {
  const read = fromGitHub("on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n", { file: "w.yml" });
  if (!read.ok) throw new Error("the sample does not read");
  return read.doc;
}

it("reads a catalog of starts that the sample document gives", () => {
  expect(startsOf(SAMPLE_STARTS_DOC).entries).toEqual(SAMPLE_STARTS.entries);
});
