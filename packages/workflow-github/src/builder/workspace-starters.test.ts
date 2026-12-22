import { describe, expect, it } from "vitest";
import { checkWorkflow, getIn, withCatalogs } from "@mark1russell7/workflow";
import { actionStep, githubJob, runStep } from "./model.ts";
import { STARTERS, blankPlaces } from "../starters.ts";
import { starterDoc, starterMode } from "./starters.ts";
import type { SavedStarter } from "./store.ts";
import { type SelectedBlank, blankChoices, openStarterOf, starterOf } from "./workspace-starters.ts";

// The change of a workflow into a starter of a workspace: the values that can be blanks, and the document with its marks.

const call = (id: string, inputs: Readonly<Record<string, unknown>>): unknown => ({ type: "step", value: { id, do: { type: ["procedure", "notify", "send"], value: inputs } } });
const flow = (steps: readonly unknown[]): unknown => ({ type: "workflow", value: { name: "Tell", workspace: "team", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs: { main: { type: "job", value: { steps } } } } });
const at = (step: number, key: string): readonly (string | number)[] => ["value", "jobs", "main", "value", "steps", step, "value", "do", "value", key];

const DOC = flow([
  call("a", { topicName: "k3v9", title: "Done", message: { type: "ref", value: ["names", "inputs", "text"] } }),
  call("b", { topicName: "k3v9", title: "For <owner>", message: "line one\nline two", tags: ["red", "x".repeat(201)] }),
]);
const place = { mode: "general", workspace: "team", now: new Date("2026-12-22T10:00:00.000Z"), saved: [] } as const;
const select = (doc: unknown, ...marks: readonly string[]): readonly SelectedBlank[] => blankChoices(doc).filter((choice) => marks.includes(choice.mark));

describe("the values that can be blanks", () => {
  it("gives each mark first, then each short text of the inputs one time, with all its places", () => {
    expect(blankChoices(DOC)).toEqual([
      { mark: "<owner>", label: "Owner", hint: "", paths: [at(1, "title")] },
      { mark: "<topic name>", label: "Topic name", hint: "", value: "k3v9", paths: [at(0, "topicName"), at(1, "topicName")] },
      { mark: "<title>", label: "Title", hint: "", value: "Done", paths: [at(0, "title")] },
      { mark: "<tags>", label: "Tags", hint: "", value: "red", paths: [[...at(1, "tags"), 0]] },
    ]);
  });

  it("gives two values of one field two marks, and keeps the words of the open starter", () => {
    const two = blankChoices(flow([call("a", { topic: "one" }), call("b", { topic: "two", title: "<topic>" })]), [{ mark: "<topic>", label: "The topic", hint: "A long name." }]);
    expect(two.map((choice) => [choice.mark, choice.label, choice.hint])).toEqual([["<topic>", "The topic", "A long name."], ["<topic 2>", "Topic 2", ""], ["<topic 3>", "Topic 3", ""]]);
  });

  it("reads the field `with` of a GitHub action, and no script and no name of an action", () => {
    const doc = { type: "workflow", value: { jobs: { build: githubJob([actionStep("actions/setup-node@v4", { "node-version": "24" }), runStep("npm test")]) } } };
    expect(blankChoices(doc).map((choice) => [choice.mark, choice.value])).toEqual([["<node version>", "24"]]);
  });

  it("gives nothing for a document of another shape", () => {
    for (const doc of [undefined, null, 1, "text", {}, { value: { jobs: [] } }, { value: { jobs: { a: { value: { steps: 4 } } } } }]) expect(blankChoices(doc)).toEqual([]);
  });
});

describe("the starter of a workflow", () => {
  it("has a mark at each place of a selected value, and keeps the other values and the open document", () => {
    const before = structuredClone(DOC);
    const made = starterOf(DOC, { title: " Tell the team ", summary: "Sends a notice.", blanks: select(DOC, "<owner>", "<topic name>") }, place);
    if (!made.ok) throw new Error(made.why);
    expect(made.starter).toMatchObject({ title: "Tell the team", summary: "Sends a notice.", mode: "general", workspace: "team", updated: "2026-12-22T10:00:00.000Z" });
    expect(made.starter.id).toMatch(/^tell-the-team-/);
    expect(made.starter.blanks).toEqual([{ mark: "<owner>", label: "Owner", hint: "" }, { mark: "<topic name>", label: "Topic name", hint: "" }]);
    expect([getIn(made.starter.doc, at(0, "topicName")), getIn(made.starter.doc, at(1, "topicName")), getIn(made.starter.doc, at(0, "title"))]).toEqual(["<topic name>", "<topic name>", "Done"]);
    expect(JSON.stringify(made.starter)).not.toContain("k3v9");
    expect(DOC).toEqual(before);
  });

  it("opens in the builder with all its blanks open, also after a trip as JSON", () => {
    const made = starterOf(DOC, { title: "Tell", summary: "", blanks: select(DOC, "<topic name>") }, place);
    if (!made.ok) throw new Error(made.why);
    const open = openStarterOf(JSON.parse(JSON.stringify(made.starter)) as SavedStarter);
    expect(starterMode(open)).toBe("general");
    const { doc, problems } = starterDoc(open);
    expect(problems).toEqual([]);
    expect(blankPlaces(doc, open.blanks).map((item) => item.paths.length)).toEqual([2]);
    expect(checkWorkflow(doc).filter((issue) => issue.level === "error")).toEqual(checkWorkflow(DOC).filter((issue) => issue.level === "error"));
  });

  it("a starter of a starter gives the same document: no value is lost", () => {
    for (const starter of STARTERS) {
      const { doc } = starterDoc(starter);
      const blanks = blankChoices(doc, starter.blanks).filter((choice) => choice.value === undefined);
      const made = starterOf(doc, { title: starter.title, summary: starter.summary, blanks }, { ...place, mode: starterMode(starter) });
      expect(made, starter.id).toMatchObject({ ok: true, starter: { doc } });
      if (made.ok) expect(made.starter.blanks.map((blank) => blank.mark).toSorted(), starter.id).toEqual(starter.blanks.map((blank) => blank.mark).toSorted());
    }
  });

  it("does not keep the hashes of the catalogs", () => {
    const made = starterOf(withCatalogs(DOC, { procedures: "a", starts: "b" }), { title: "Tell", summary: "", blanks: [] }, place);
    expect(made).toMatchObject({ ok: true, starter: { doc: DOC } });
    if (made.ok) expect(getIn(made.starter.doc, ["value", "catalogs"])).toBeUndefined();
  });

  it("replaces a starter with the same title, and refuses an empty title and a blank with no name", () => {
    const saved: readonly SavedStarter[] = [{ id: "old", title: "Tell the team", summary: "", mode: "general", workspace: "team", updated: "", doc: {}, blanks: [] }];
    expect(starterOf(DOC, { title: "tell the TEAM ", summary: "", blanks: [] }, { ...place, saved })).toMatchObject({ ok: true, starter: { id: "old" } });
    expect(starterOf(DOC, { title: "  ", summary: "", blanks: [] }, place)).toEqual({ ok: false, why: "Give the starter a title." });
    expect(starterOf(DOC, { title: "Tell", summary: "", blanks: select(DOC, "<owner>").map((blank) => ({ ...blank, label: " " })) }, place)).toEqual({ ok: false, why: "Give the blank <owner> a name." });
  });

  it("refuses a secret in a value or in the words, and takes the workflow when the secret is a blank", () => {
    const token = `ghp_${"a1".repeat(18)}`;
    const doc = flow([call("a", { topic: token })]);
    const refused = starterOf(doc, { title: "Tell", summary: "", blanks: [] }, place);
    expect(refused).toMatchObject({ ok: false, why: expect.stringContaining("a GitHub token") });
    expect(JSON.stringify(refused)).not.toContain(token);
    expect(starterOf(doc, { title: "Tell", summary: "", blanks: select(doc, "<topic>") }, place)).toMatchObject({ ok: true });
    expect(starterOf(DOC, { title: "Tell", summary: `Use ${token}`, blanks: [] }, place)).toMatchObject({ ok: false, why: expect.stringContaining("Make this value a blank") });
  });
});
