import { checkWorkflow, procedureStep, proceduresOfCatalog } from "@mark1russell7/workflow";
import { describe, expect, test } from "vitest";
import { newGeneralWorkflow, stepPlaces, stepProcedure, workflowStepTitle } from "./model.ts";
import { SAMPLE_CATALOG, SAMPLE_MANIFEST, SAMPLE_MANIFEST_SOURCE, filterCatalog, loadCatalog } from "./catalog.ts";

describe("the general mode of the builder", () => {
  test("the sample catalog reads with no problem", () => {
    expect(SAMPLE_CATALOG.problems).toEqual([]);
    expect(SAMPLE_CATALOG.entries.length).toBe(SAMPLE_MANIFEST.procedures.length);
  });

  test("a new general workflow has no error of the check", () => {
    const doc = newGeneralWorkflow(SAMPLE_CATALOG);
    const errors = checkWorkflow(doc, { procedures: proceduresOfCatalog(SAMPLE_CATALOG) }).filter((issue) => issue.level === "error");
    expect(errors).toEqual([]);
  });

  test("a step of a procedure has a title, a key and a place for each input", () => {
    const entry = SAMPLE_CATALOG.entries.find((item) => item.key === "notify.send");
    if (entry === undefined) throw new Error("no entry");
    const step = procedureStep(entry, "tell");
    expect(stepProcedure(step)).toBe("notify.send");
    expect(workflowStepTitle(step)).toBe("Call notify.send");
    expect(stepPlaces(step).map((place) => place.label)).toEqual(["topic", "title", "message"]);
  });

  test("the sample is the source manifest at one commit, with only the fields that the catalog reads", () => {
    expect(SAMPLE_MANIFEST_SOURCE.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(SAMPLE_MANIFEST.hash).toBe(SAMPLE_MANIFEST_SOURCE.hash);
    const fields = new Set(["path", "key", "description", "tags", "effects", "input", "package", "host"]);
    for (const procedure of SAMPLE_MANIFEST.procedures) expect(Object.keys(procedure).filter((field) => !fields.has(field))).toEqual([]);
    expect(SAMPLE_CATALOG.entries.every((entry) => entry.package?.startsWith("@procedures/") === true)).toBe(true);
  });

  test("a search keeps the entries that hold each word", () => {
    expect(filterCatalog(SAMPLE_CATALOG, "git").map((entry) => entry.key)).toEqual(["git.clone", "git.status", "git.commit"]);
    expect(filterCatalog(SAMPLE_CATALOG, "JSON schema").map((entry) => entry.key)).toEqual(["json.validate"]);
    expect(filterCatalog(SAMPLE_CATALOG, "")).toHaveLength(SAMPLE_CATALOG.entries.length);
  });

  test("a load reads a manifest, or the output of a call that gives one", async () => {
    const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    expect((await loadCatalog("http://host/manifest", answer(SAMPLE_MANIFEST))).entries).toHaveLength(SAMPLE_CATALOG.entries.length);
    expect((await loadCatalog("http://host/call", answer({ output: SAMPLE_MANIFEST }))).entries).toHaveLength(SAMPLE_CATALOG.entries.length);
    expect((await loadCatalog("http://host/x", answer({}, 404))).problems).toEqual(["The host answered 404."]);
    expect((await loadCatalog("http://host/x", answer({ other: 1 }))).entries).toEqual([]);
    const refuse = (async () => Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof fetch;
    expect((await loadCatalog("http://host/x", refuse)).problems[0]).toMatch(/did not answer/);
    const text = (body: string) => (async () => new Response(body)) as unknown as typeof fetch;
    expect((await loadCatalog("http://host/x", text("not json"))).problems).toEqual(["The answer is not JSON."]);
  });
});
