// The inputs of a workflow from an event, by the map inputs of a trigger (WF-60). A host starts the workflow with them, as a call does.
import { describe, expect, it } from "vitest";
import { triggerInputs } from "./index.ts";

const doc = {
  type: "workflow",
  value: {
    name: "Note",
    workspace: "alpha",
    inputs: { item: { type: "text", required: true }, size: { type: "number", default: 1 } },
    triggers: [
      {
        type: ["trigger", "feed"],
        value: {
          id: "new-note",
          from: "alpha",
          collection: "notes",
          inputs: { item: { type: "ref", value: ["event", "data", "id"] }, size: 3, kind: { type: "ref", value: ["event", "collection"] } },
        },
      },
      { type: ["trigger", "feed"], value: { id: "broken", from: "alpha", collection: "notes", inputs: { item: { type: ["procedure", "db", "get"], value: {} } } } },
      { type: ["trigger", "manual"], value: {} },
    ],
    jobs: {},
  },
};
const event = { kind: "feed", id: "e-1", data: { id: "N7" }, from: "alpha", collection: "notes" };

describe("triggerInputs", () => {
  it("evaluates each value of the map against the event, and keeps a plain value", async () => {
    expect(await triggerInputs(doc, "new-note", event)).toEqual({ ok: true, inputs: { item: "N7", size: 3, kind: "notes" } });
  });

  it("gives no inputs for a trigger with no map, and a reason for a trigger that is not in the document", async () => {
    expect(await triggerInputs(doc, "2", event)).toEqual({ ok: true, inputs: {} });
    expect(await triggerInputs(doc, "gone", event)).toEqual({ ok: false, why: "The workflow has no trigger gone." });
  });

  it("refuses a call in the map, because a map has no capability", async () => {
    const answer = await triggerInputs(doc, "broken", event);
    expect(answer.ok).toBe(false);
    expect(!answer.ok && answer.why).toContain("#CAP!");
  });
});
