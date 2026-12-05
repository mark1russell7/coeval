import { describe, expect, it } from "vitest";
import { BASE_STARTS, MAX_WAIT_SECONDS, SAMPLE_WORKFLOW, STARTS_FORMAT, STARTS_LIMIT, checkWorkflow, startKey, startKeyOf, startsOf } from "./index.ts";

const clone = <T>(value: T): any => JSON.parse(JSON.stringify(value));

const CATALOG = {
  format: STARTS_FORMAT,
  events: [
    {
      event: "push",
      title: "A push",
      types: ["branch", "tag"],
      data: { type: "object", properties: { ref: { type: "string" }, size: { type: "integer" } }, required: ["ref"] },
    },
  ],
  feeds: [{ workspace: "product", collection: "ideas", record: { type: "object", properties: { title: { type: "string" } } } }],
};

/** The codes and paths of the issues of a document. */
const found = (doc: unknown, options: Parameters<typeof checkWorkflow>[1] = {}) => checkWorkflow(doc, options).map((issue) => [issue.level, issue.code, issue.at.join("/")]);

describe("startsOf", () => {
  it("reads the events and the feeds, after the base starts, with the fields of their data", () => {
    const starts = startsOf(CATALOG);
    expect(starts.problems).toEqual([]);
    expect(starts.entries.map((entry) => entry.key)).toEqual([...BASE_STARTS.map((entry) => entry.key), '["event","push"]', '["feed","product","ideas"]']);
    const push = starts.entries.find((entry) => entry.kind === "event");
    expect(push?.label).toBe("A push");
    expect(push?.types).toEqual(["branch", "tag"]);
    expect(push?.fields.map((field) => [field.name, field.kind, field.required])).toEqual([["ref", "text", true], ["size", "integer", false]]);
    expect(push?.trigger).toEqual({ type: ["trigger", "event"], value: { event: "push" } });
    const feed = starts.entries.find((entry) => entry.kind === "feed");
    expect(feed?.label).toBe("ideas of product");
    expect(feed?.trigger).toEqual({ type: ["trigger", "feed"], value: { from: "product", collection: "ideas" } });
  });

  it("keeps the base starts and gives a problem for a value of another format", () => {
    for (const doc of [null, [], { format: "procedures.manifest/1" }, "workflow.starts/1"]) {
      const starts = startsOf(doc);
      expect(starts.entries).toEqual(BASE_STARTS);
      expect(starts.problems).toHaveLength(1);
    }
  });

  it("keeps the good parts of a bad catalog, and a problem for each bad part", () => {
    const starts = startsOf({
      format: STARTS_FORMAT,
      events: [{ event: "" }, { title: "no name" }, { event: "push", types: ["a", 3] }, { event: "push" }, 7],
      feeds: { workspace: "a" },
    });
    expect(starts.entries.filter((entry) => entry.kind === "event").map((entry) => entry.types)).toEqual([["a"]]);
    expect(starts.problems).toHaveLength(6);
  });

  it("keeps a part of a text as a part: a key is JSON, thus a separator in a name makes no second key", () => {
    const starts = startsOf({ format: STARTS_FORMAT, feeds: [{ workspace: "a.b", collection: "c" }, { workspace: "a", collection: "b.c" }] });
    expect(starts.problems).toEqual([]);
    expect(new Set(starts.entries.map((entry) => entry.key)).size).toBe(starts.entries.length);
  });

  it("stops at the limit of entries", () => {
    const events = Array.from({ length: STARTS_LIMIT + 2 }, (_, index) => ({ event: `e${String(index)}` }));
    const starts = startsOf({ format: STARTS_FORMAT, events });
    expect(starts.entries).toHaveLength(BASE_STARTS.length + STARTS_LIMIT);
    expect(starts.problems).toHaveLength(2);
  });

  it("gives the key of each trigger kind, and no key for a value that is not a trigger", () => {
    expect(startKeyOf({ type: ["trigger", "event"], value: { event: "push", types: ["tag"] } })).toBe(startKey("event", "push"));
    expect(startKeyOf({ type: ["trigger", "feed"], value: { from: "product", collection: "ideas" } })).toBe(startKey("feed", "product", "ideas"));
    expect(startKeyOf({ type: ["trigger", "schedule"], value: { cron: "0 6 * * 1" } })).toBe(startKey("schedule"));
    expect(startKeyOf({ type: ["trigger", "github", "push"], value: {} })).toBe('["github","push"]');
    for (const value of [null, { type: "trigger" }, { type: ["job"] }, { type: ["trigger", "event"], value: {} }, { type: ["trigger", 3] }]) expect(startKeyOf(value)).toBeUndefined();
  });

  it("makes each base start a trigger that the check takes", () => {
    for (const entry of BASE_STARTS) {
      const doc = clone(SAMPLE_WORKFLOW);
      doc.value.triggers = [entry.trigger];
      expect(found(doc, { starts: BASE_STARTS })).toEqual([]);
      expect(startKeyOf(entry.trigger)).toBe(entry.key);
    }
  });
});

describe("the check of the starts", () => {
  const starts = startsOf(CATALOG).entries;

  it("takes the starts of the catalog", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    doc.value.triggers.push({ type: ["trigger", "feed"], value: { from: "product", collection: "ideas" } });
    doc.value.triggers[0].value.types = ["tag"];
    expect(found(doc, { starts })).toEqual([]);
  });

  it("warns about an unknown event, type, feed and kind, and refuses them with unknownStart error", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    doc.value.triggers = [
      { type: ["trigger", "event"], value: { event: "issue" } },
      { type: ["trigger", "event"], value: { event: "push", types: ["branch", "note"] } },
      { type: ["trigger", "feed"], value: { from: "product", collection: "notes" } },
      { type: ["trigger", "call"], value: {} },
    ];
    const only = [...starts.filter((entry) => entry.kind !== "call")];
    const expected = [
      ["event-unknown", "value/triggers/0/value/event"],
      ["event-type-unknown", "value/triggers/1/value/types/1"],
      ["feed-unknown", "value/triggers/2/value/collection"],
      ["start-unknown", "value/triggers/3"],
    ];
    expect(found(doc, { starts: only })).toEqual(expected.map(([code, at]) => ["warning", code, at]));
    expect(found(doc, { starts: only, unknownStart: "error" })).toEqual(expected.map(([code, at]) => ["error", code, at]));
    expect(found(doc)).toEqual([]);
  });
});

describe("the check of retries and time limits", () => {
  const withStep = (step: Record<string, unknown>, job: Record<string, unknown> = {}) => ({
    type: "workflow",
    value: { name: "One", workspace: "w", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs: { only: { type: "job", value: { ...job, steps: [{ type: "step", value: { id: "s", do: { type: ["procedure", "a", "b"], value: {} }, ...step } }] } } } },
  });
  const at = (field: string) => `value/jobs/only/value/steps/0/value/${field}`;

  it("takes a good retry and good time limits", () => {
    expect(found(withStep({ retry: { tries: 3, delay: 1, factor: 2, cap: 60 }, timeout: 30 }, { timeout: 600 }))).toEqual([]);
  });

  it("refuses a retry with no tries, with tries of 0 or a part, and a retry that is not a record", () => {
    expect(found(withStep({ retry: { delay: 1 } }))).toEqual([["error", "retry-tries", at("retry/tries")]]);
    expect(found(withStep({ retry: { tries: 0 } }))).toEqual([["error", "retry-tries", at("retry/tries")]]);
    expect(found(withStep({ retry: { tries: 1.5 } }))).toEqual([["error", "retry-tries", at("retry/tries")]]);
    expect(found(withStep({ retry: 3 }))).toEqual([["error", "retry-form", at("retry")]]);
  });

  it("warns above 10 tries with no limit, and refuses more tries than the limit of a runner", () => {
    expect(found(withStep({ retry: { tries: 11 } }))).toEqual([["warning", "retry-tries-many", at("retry/tries")]]);
    expect(found(withStep({ retry: { tries: 11 } }), { maxTries: 20 })).toEqual([]);
    expect(found(withStep({ retry: { tries: 6 } }), { maxTries: 5 })).toEqual([["error", "retry-tries", at("retry/tries")]]);
  });

  it("refuses NaN, an infinity, a negative value and a wait past the bound; it warns about an unknown field", () => {
    expect(found(withStep({ retry: { tries: 2, delay: Number.NaN, factor: Number.POSITIVE_INFINITY, cap: -1 } }))).toEqual([
      ["error", "retry-value", at("retry/delay")],
      ["error", "retry-value", at("retry/factor")],
      ["error", "retry-value", at("retry/cap")],
    ]);
    expect(found(withStep({ retry: { tries: 2, delay: MAX_WAIT_SECONDS + 1 } }))).toEqual([["error", "retry-value", at("retry/delay")]]);
    expect(found(withStep({ retry: { tries: 2, jitter: 1 } }))).toEqual([["warning", "retry-field-unknown", at("retry/jitter")]]);
  });

  it("refuses a growth past the bound with no cap, and takes it with a cap", () => {
    expect(found(withStep({ retry: { tries: 10, delay: 60, factor: 10 } }))).toEqual([["error", "retry-wait-long", at("retry")]]);
    expect(found(withStep({ retry: { tries: 10, delay: 60, factor: 10, cap: 3600 } }))).toEqual([]);
  });

  it("refuses a time limit of 0, NaN or past the bound, for a step and for a job", () => {
    for (const bad of [0, -1, Number.NaN, MAX_WAIT_SECONDS + 1]) {
      expect(found(withStep({ timeout: bad }))).toContainEqual(["error", "timeout-value", at("timeout")]);
      expect(found(withStep({}, { timeout: bad }))).toContainEqual(["error", "timeout-value", "value/jobs/only/value/timeout"]);
    }
  });

  it("warns about an axis of a matrix with no value", () => {
    const matrix = { type: "matrix", value: { axes: { node: [], os: { type: "list", value: [] }, ok: ["a"] } } };
    expect(found(withStep({}, { matrix }))).toEqual([
      ["warning", "matrix-axis-empty", "value/jobs/only/value/matrix/value/axes/node"],
      ["warning", "matrix-axis-empty", "value/jobs/only/value/matrix/value/axes/os"],
    ]);
  });
});
