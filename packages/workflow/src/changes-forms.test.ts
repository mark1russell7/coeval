// The changes that a form makes: a new id of a job, a typed text, the guard of a second place and the names of new entries.
// The laws of this file take generated lists of each kind of change, also with the names that each object inherits.
import { decide } from "@mark1russell7/coeval/versions";
import { err, ok } from "@mark1russell7/optional";
import { canonicalJson, seedsFrom } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  TEXT_SHAPES,
  WORKFLOW_CHANGE_OPERATIONS,
  type TextShapes,
  type WorkflowChange,
  applyOperation,
  applyWorkflowChanges,
  diffWorkflow,
  getIn,
  inverseOf,
  isWorkflowChange,
  readTextShape,
  setIn,
  setNeed,
  workflowChangePlace,
  workflowChangeText,
  workflowChanges,
  workflowGraph,
} from "./index.ts";

const [SEED = 406] = seedsFrom(process.env["COEVAL_SEED"], [406]);
const OPTIONS = { seed: SEED, numRuns: 500 };

const step = (id: string, value: unknown = 1): unknown => ({ type: "step", value: { id, do: { type: ["procedure", "echo"], value: { value } } } });
const job = (steps: readonly unknown[], more: Record<string, unknown> = {}): unknown => ({ type: "job", value: { ...more, steps } });
const flow = (jobs: Record<string, unknown>, more: Record<string, unknown> = {}): unknown => ({ type: "workflow", value: { workspace: "alpha", ...more, jobs } });
const stepsOf = (doc: unknown, id: string): readonly unknown[] => {
  const steps = getIn(doc, ["value", "jobs", id, "value", "steps"]);
  return Array.isArray(steps) ? steps : [];
};
const idOf = (one: unknown): string => String(getIn(one, ["value", "id"]));

const done = (doc: unknown, changes: readonly WorkflowChange[]): unknown => {
  const result = applyWorkflowChanges(doc, changes);
  if (result.tag === "err") throw new Error(result.error.join(" "));
  return result.value;
};

/** The ids of the jobs, the steps and the fields. Each object inherits the last three. */
const id = fc.constantFrom("a", "b", "c", "constructor", "toString", "__proto__");
const value = fc.oneof(fc.integer({ min: 0, max: 3 }), fc.constantFrom("x", "", null, true), fc.record({ type: fc.constant("ref"), value: fc.tuple(fc.constant("names"), fc.constantFrom("needs", "jobs"), id) }));
/** A record from pairs. `Object.fromEntries` also makes a key of its own from `__proto__`. */
const record = <T>(item: fc.Arbitrary<T>, maxLength: number): fc.Arbitrary<Record<string, T>> => fc.uniqueArray(fc.tuple(id, item), { maxLength, selector: ([key]) => key }).map((pairs) => Object.fromEntries(pairs) as Record<string, T>);
const jobs = record(
  fc.record({ steps: fc.uniqueArray(fc.tuple(id, value), { maxLength: 4, selector: ([one]) => one }), needs: fc.uniqueArray(id, { maxLength: 2 }), env: record(value, 3) }, { requiredKeys: ["steps"] }).map(({ steps, ...more }) => job(steps.map(([one, now]) => step(one, now)), more)),
  4,
);
const docs = fc.record({ jobs, env: record(value, 3), groups: record(fc.record({ jobs: fc.uniqueArray(id, { maxLength: 2 }) }), 2) }, { requiredKeys: ["jobs"] }).map(({ jobs: all, ...more }) => flow(all, more));

/** The draws of one change. `pick` selects a job, a step and a place of the document of that moment. */
const draw = fc.record({ op: fc.constantFrom("set", "setText", "renameJob", "removeJob", "addStep", "editStep", "removeStep", "newJob"), pick: fc.nat(), name: id, value, gone: fc.boolean(), when: fc.boolean(), entry: fc.boolean(), typed: fc.constantFrom(["text", "New"], ["number", "7"], ["boolean", "true"], ["list", "1, b"], ["list", ""], ["json", "{\"a\":[1]}"], ["text", ""] as const) });
type Draw = typeof draw extends fc.Arbitrary<infer T> ? T : never;

/** This function makes the change of a draw for the present document, with the values that the document has before the change. */
function changeFor(doc: unknown, one: Draw): WorkflowChange {
  const all = Object.keys(getIn(doc, ["value", "jobs"]) as object);
  const jobId = all[one.pick % Math.max(1, all.length)] ?? "a";
  const now = getIn(doc, ["value", "jobs", jobId]);
  const steps = stepsOf(doc, jobId);
  const at = steps[one.pick % Math.max(1, steps.length)];
  const placed = (path: readonly (string | number)[]) => {
    const before = getIn(doc, path);
    const when = one.when ? { when: { at: ["value", "jobs", jobId], ...(now === undefined ? {} : { value: now }) } } : {};
    return { at: path, ...(before === undefined ? {} : { before }), ...when, ...(one.entry ? { entry: true as const } : {}) };
  };
  const place = [["value", "env", one.name], ["value", "jobs", jobId, "value", "env", one.name], ["value", "jobs", jobId, "value", "steps", one.pick % (steps.length + 1), "value", "env", one.name]][one.pick % 3]!;
  if (one.op === "set") return { op: "set", ...placed(place), ...(one.gone ? {} : { value: one.value }) };
  if (one.op === "setText") return { op: "setText", ...placed(place), shape: one.typed[0]!, text: one.typed[1]! };
  if (one.op === "newJob") return { op: "set", ...placed(["value", "jobs", one.name]), value: job([step("new", one.value)]) };
  if (one.op === "renameJob") return { op: "renameJob", job: jobId, to: one.name };
  if (one.op === "removeJob") return { op: "removeJob", job: jobId, before: now ?? null };
  if (one.op === "addStep") return { op: "addStep", job: jobId, after: steps.map(idOf).toReversed(), step: step(one.name, one.value) };
  if (one.op === "editStep") return { op: "editStep", job: jobId, id: idOf(at), step: step(idOf(at), one.value), before: at ?? {} };
  return { op: "removeStep", job: jobId, id: idOf(at), before: at ?? {} };
}

/** This function gives the changes of the draws that fit the document, each one after the earlier ones. */
function changesFor(doc: unknown, draws: readonly Draw[]): readonly WorkflowChange[] {
  const changes: WorkflowChange[] = [];
  let now = doc;
  for (const one of draws) {
    const change = changeFor(now, one);
    const next = applyWorkflowChanges(now, [change]);
    if (next.tag === "err") continue;
    now = next.value;
    changes.push(change);
  }
  return changes;
}

describe("the laws of each kind of change", () => {
  it("a list of changes and then its inverse gives the same document, also after a write to a file", async () => {
    const seen = new Map<string, number>();
    await fc.assert(
      fc.property(docs, fc.array(draw, { maxLength: 6 }), (doc, draws) => {
        const kept = JSON.stringify(doc);
        const changes = JSON.parse(JSON.stringify(changesFor(doc, draws))) as readonly WorkflowChange[];
        expect(changes.every(isWorkflowChange)).toBe(true);
        for (const { op, ...fields } of changes) {
          seen.set(op, (seen.get(op) ?? 0) + 1);
          // The schema of an operation has each field of its changes, and a change has each field that the schema needs.
          const { properties, required } = WORKFLOW_CHANGE_OPERATIONS[op]?.input as { readonly properties: object; readonly required: readonly string[] };
          expect(Object.keys(properties)).toEqual(expect.arrayContaining(Object.keys(fields)));
          expect(Object.keys(fields)).toEqual(expect.arrayContaining([...required]));
        }
        const inverse = inverseOf(doc, changes);
        if (inverse.tag === "err") throw new Error(inverse.error.join(" "));
        expect(canonicalJson(done(done(doc, changes), JSON.parse(JSON.stringify(inverse.value)) as readonly WorkflowChange[]))).toBe(canonicalJson(doc));
        // An apply gives a new document, and the first one stays as it was.
        expect(JSON.stringify(doc)).toBe(kept);
      }),
      OPTIONS,
    );
    // A law with no change of a kind tells nothing about that kind.
    for (const op of ["set", "setText", "renameJob", "removeJob", "addStep", "editStep", "removeStep"]) expect(seen.get(op) ?? 0, op).toBeGreaterThan(20);
  });

  it("the diff of two documents gives the second one, for the names that each object inherits", async () => {
    await fc.assert(fc.property(docs, docs, (before, after) => { expect(canonicalJson(done(before, diffWorkflow(before, after)))).toBe(canonicalJson(after)); }), OPTIONS);
  });

  it("the text of a plain value reads back as that value", async () => {
    const place = { doc: undefined, now: undefined, entry: false };
    const plain = fc.oneof(fc.double({ noNaN: true, noDefaultInfinity: true }), fc.boolean(), fc.constantFrom("a", "b c", "x-1"));
    await fc.assert(
      fc.property(fc.array(plain, { minLength: 1, maxLength: 4 }), fc.jsonValue(), (list, json) => {
        const text = list.map((one) => (typeof one === "string" ? one : JSON.stringify(one))).join(", ");
        expect(canonicalJson(readTextShape("list", text, place).tag === "ok" ? (TEXT_SHAPES.list(text, place) as { value: unknown }).value : null)).toBe(canonicalJson(list));
        const read = readTextShape("json", JSON.stringify(json), place);
        expect(read.tag === "ok" && canonicalJson(read.value)).toBe(canonicalJson(json));
      }),
      OPTIONS,
    );
  });
});

describe("the changes of a form", () => {
  const REF = { type: "ref", value: ["names", "jobs", "build", "steps", "get", "count"] };
  const before = flow({ build: job([step("get")]), send: job([step("tell", REF)], { needs: ["build"] }) }, { name: "Build" });
  const apply = (...changes: readonly WorkflowChange[]): ReturnType<typeof applyWorkflowChanges> => applyWorkflowChanges(before, changes);

  it("renames a job with each need and each reference of it, and refuses a name that another job has", () => {
    const after = done(before, [{ op: "renameJob", job: "build", to: "make" }]);
    expect(Object.keys(getIn(after, ["value", "jobs"]) as object)).toEqual(["make", "send"]);
    expect(getIn(after, ["value", "jobs", "send", "value", "needs"])).toEqual(["make"]);
    expect(JSON.stringify(after)).not.toContain("build");
    expect(done(after, [{ op: "renameJob", job: "make", to: "build" }])).toEqual(before);
    expect(apply({ op: "renameJob", job: "build", to: "send" })).toEqual(err(["The workflow has a job send already."]));
    expect(apply({ op: "renameJob", job: "gone", to: "make" })).toEqual(err(["The workflow has no job gone."]));
    expect(apply({ op: "renameJob", job: "build", to: "" })).toMatchObject({ tag: "err" });
  });

  it("reads a typed text by its shape, and an empty text takes the field out", () => {
    const at = ["value", "jobs", "build", "value", "timeout"];
    const once = done(before, [{ op: "setText", at, shape: "number", text: "90" }]);
    expect(once).toEqual(flow({ build: job([step("get")], { timeout: 90 }), send: job([step("tell", REF)], { needs: ["build"] }) }, { name: "Build" }));
    expect(done(once, [{ op: "setText", at, shape: "number", text: "", before: 90 }])).toEqual(before);
    expect(apply({ op: "setText", at, shape: "number", text: "soon" })).toEqual(err(["The field timeout of the job build: This text is not a number, so the workflow keeps the last value."]));
    expect(applyWorkflowChanges(once, [{ op: "setText", at, shape: "number", text: "5", before: 60 }])).toEqual(err(["The field timeout of the job build is not as it was at the time of the proposal."]));
  });

  it("reads each shape of the core, and refuses a text that no file can hold", () => {
    const read = (shape: string, text: string, entry = false): unknown => {
      const result = readTextShape(shape, text, { doc: before, now: undefined, entry });
      return result.tag === "ok" ? result.value : result.error;
    };
    for (const shape of Object.keys(TEXT_SHAPES)) expect(read(shape, "  "), shape).toBeUndefined();
    expect(read("text", " a ")).toBe(" a ");
    expect([read("boolean", "true"), read("boolean", "false"), read("boolean", "yes")]).toEqual([true, false, "This text is not true or false, so the workflow keeps the last value."]);
    expect(read("list", "1, b,, true , 1e999")).toEqual([1, "b", true, "1e999"]);
    expect([read("list", "", true), read("json", "{\"a\":1}"), read("number", "1e999")]).toEqual([[], { a: 1 }, "This text is not a number, so the workflow keeps the last value."]);
    // `Number` reads these texts too, but the value is not the text that the person typed.
    for (const text of ["0x10", "0b11", "0o7", "Infinity", ".", "1e"]) expect(read("number", text), text).toBe("This text is not a number, so the workflow keeps the last value.");
    // A long run of digits takes a time that is linear in its length.
    expect(read("number", `${"0".repeat(200_000)}x`)).toBe("This text is not a number, so the workflow keeps the last value.");
    expect(["-1.5", "+2", ".5", "3.", " 1e3 "].map((text) => read("number", text))).toEqual([-1.5, 2, 0.5, 3, 1000]);
    expect([read("json", "{"), read("json", "[1e999]")]).toEqual(Array(2).fill("This text is not JSON yet, so the workflow keeps the last value."));
    expect([read("date", "x"), read("constructor", "x")]).toEqual(["No shape has the name date.", "No shape has the name constructor."]);
  });

  it("reads a text with a shape of the host, and an apply without that shape refuses it", () => {
    const shapes: TextShapes = {
      term: (text, { now }) => (text === "?" ? err("This text has no value.") : ok({ type: "ref", value: ["names", ...text.split(".")], ...(now === undefined ? {} : { was: now }) })),
      text: (text) => ok(text.toUpperCase()),
    };
    const change: WorkflowChange = { op: "setText", at: ["value", "name"], shape: "term", text: "inputs.title", before: "Build" };
    const algebra = workflowChanges("alpha", { shapes });
    const made = algebra.apply(before, [change]);
    expect(made).toEqual(ok(setIn(before, ["value", "name"], { type: "ref", value: ["names", "inputs", "title"], was: "Build" })));
    expect(algebra.apply(before, [{ ...change, text: "?" }])).toEqual(err(["The field name: This text has no value."]));
    expect(algebra.apply(before, [{ ...change, shape: "text", text: "new" }])).toEqual(ok(setIn(before, ["value", "name"], "NEW")));
    expect(applyWorkflowChanges(before, [change])).toEqual(err(["The field name: No shape has the name term."]));
    // The inverse needs the shapes of the host one time, and its changes apply without them.
    const inverse = inverseOf(before, [change], { shapes });
    expect(inverse.tag === "ok" && made.tag === "ok" && applyWorkflowChanges(made.value, inverse.value)).toEqual(ok(before));
    expect(inverseOf(before, [change]).tag).toBe("err");
    const decision = decide(algebra, { version: 1, doc: before }, { base: 1, changes: [change] }, [0]);
    expect(decision).toMatchObject({ tag: "ok", value: { doc: made.tag === "ok" ? made.value : null, decisions: ["kept"] } });
  });

  it("refuses a change of a place whose guard has another value", () => {
    const change = (name: string): WorkflowChange => ({ op: "set", at: ["value", "jobs", "build", "value", "steps", 0, "value", "if"], value: true, when: { at: ["value", "jobs", "build", "value", "steps", 0, "value", "id"], value: name } });
    expect(apply(change("get"))).toMatchObject({ tag: "ok" });
    expect(apply(change("other"))).toEqual(err(["The field steps.0.value.id of the job build is not as it was at the time of the proposal."]));
    expect(isWorkflowChange({ ...change("get"), when: { at: "id", value: 1 } })).toBe(false);
  });

  it("keeps an empty list and an old name in a record with free names", () => {
    const at = ["value", "env", "old name"];
    const doc = flow({}, { env: { "old name": ["a"] } });
    const empty = (more: object): unknown => applyWorkflowChanges(doc, [{ op: "setText", at, shape: "list", text: "", before: ["a"], ...more } as WorkflowChange]);
    expect(empty({ entry: true })).toMatchObject({ tag: "ok", value: { value: { env: { "old name": [] } } } });
    expect(empty({})).toMatchObject({ tag: "ok", value: { value: { env: {} } } });
    expect(isWorkflowChange({ op: "set", at, value: 1, entry: true })).toBe(true);
    expect(isWorkflowChange({ op: "set", at, value: 1, entry: "yes" })).toBe(false);
    expect(apply({ op: "set", at, value: 1, entry: true })).toMatchObject({ tag: "err" });
    expect(applyWorkflowChanges(doc, [{ op: "set", at, before: ["a"], entry: true }])).toMatchObject({ tag: "ok" });
  });

  // The first form of this algebra checked the name on each write of a value, and never on a typed text. The name is a
  // question of a new entry only: a person can still change an entry with an old name, and a typed text makes no bad name.
  it("checks the name of a new entry, for a value and for a text, and an old entry can change", () => {
    const at = ["value", "env", "old name"];
    const doc = flow({}, { env: { "old name": 1 } });
    expect(applyWorkflowChanges(doc, [{ op: "set", at, value: 2, before: 1, entry: true }])).toMatchObject({ tag: "ok" });
    expect(apply({ op: "setText", at, shape: "text", text: "x", entry: true })).toEqual(apply({ op: "set", at, value: "x", entry: true }));
    expect(apply({ op: "set", at: ["value", "env", "__proto__"], value: 1, entry: true })).toMatchObject({ tag: "err" });
    expect(apply({ op: "set", at: ["value", "env", "_a.b-1"], value: 1, entry: true })).toMatchObject({ tag: "ok" });
  });

  it("refuses a new part with an empty name, and an old one can change or go", () => {
    const at = ["value", "inputs", ""];
    expect(apply({ op: "set", at, value: {} })).toEqual(err(["The new part has no name. Give it a name first."]));
    expect(apply({ op: "set", at: [...at, "type"], value: "text" })).toMatchObject({ tag: "err" });
    const doc = flow({}, { inputs: { "": 1 } });
    expect(applyWorkflowChanges(doc, [{ op: "set", at, value: 2, before: 1 }, { op: "set", at, before: 2 }])).toEqual(ok(flow({}, { inputs: {} })));
  });

  it("refuses a write through a value that is not a record or a list, and a write past the end of a list", () => {
    const steps = ["value", "jobs", "build", "value", "steps"];
    expect(apply({ op: "set", at: ["value", "name", "short"], value: 1 })).toEqual(err(["The field name is not a record."]));
    expect(apply({ op: "set", at: [...steps, "first"], value: 1 })).toEqual(err(["The field steps of the job build is not a record."]));
    expect(apply({ op: "set", at: ["value", "jobs", 0], value: 1 })).toEqual(err(["The field jobs is not a list."]));
    expect(apply({ op: "set", at: [...steps, 5], value: 1 })).toEqual(err(["The field steps of the job build has no place 5."]));
    expect(apply({ op: "set", at: [...steps, 1], value: step("last") })).toMatchObject({ tag: "ok" });
    // A removal of a field that is not there makes no part of its path.
    expect(apply({ op: "set", at: ["value", "layers", "keys", "a"] })).toEqual(ok(before));
  });

  it("gives the words and the place of each change", () => {
    const at = ["value", "jobs", "build", "value", "env", "LIST"];
    const text = (more: object): string => workflowChangeText({ op: "setText", at, shape: "list", text: "", ...more } as WorkflowChange);
    expect([text({ text: "a, b" }), text({}), text({ entry: true })]).toEqual(["The field env.LIST of the job build is “a, b”", "The field env.LIST of the job build goes", "The field env.LIST of the job build is empty"]);
    const rename: WorkflowChange = { op: "renameJob", job: "build", to: "make" };
    expect(workflowChangeText(rename)).toBe("The job build gets the id make");
    // The operation cuts the spaces at the two ends of an id, so the words do the same.
    expect(workflowChangeText({ ...rename, to: " make " })).toBe("The job build gets the id make");
    expect(apply({ ...rename, to: " make " })).toEqual(apply(rename));
    expect([workflowChangePlace(rename), workflowChangePlace({ op: "setText", at, shape: "list", text: "" }), workflowChangePlace({ op: "setText", at: ["value", "name"], shape: "text", text: "" })]).toEqual([{ job: "build" }, { job: "build" }, {}]);
  });

  it("refuses a value that does not have the form of a change", () => {
    const good = { op: "setText", at: ["value", "name"], shape: "text", text: "" };
    expect([good, { op: "renameJob", job: "a", to: "b" }].every(isWorkflowChange)).toBe(true);
    const bad = [{ ...good, text: 1 }, { ...good, shape: undefined }, { ...good, at: [] }, { ...good, entry: false }, { op: "renameJob", job: "a" }, { op: "set", at: ["value"], when: 1 }];
    expect(bad.map(isWorkflowChange)).toEqual(bad.map(() => false));
    for (const one of bad) expect(applyWorkflowChanges(before, [one as unknown as WorkflowChange])).toEqual(err(["The list has a value that is not a change of a workflow."]));
  });

  it("refuses an operation of the table with a wrong form, and throws no error", () => {
    const set = { op: "set", at: ["value", "name"], value: "x", before: "Build" };
    const run = (operation: Parameters<typeof applyOperation>[1]): unknown => applyOperation(before, operation, {}, WORKFLOW_CHANGE_OPERATIONS);
    expect(run(set)).toMatchObject({ ok: true });
    for (const more of [{ when: null }, { when: {} }, { when: { at: "id" } }, { at: "name" }, { at: [] }, { entry: 1 }]) expect(run({ ...set, ...more })).toEqual({ ok: false, why: "The change has a path or a guard with a wrong form." });
    expect(run({ op: "setText", at: ["value", "name"], shape: "text" })).toEqual({ ok: false, why: "The change has no text." });
  });
});

describe("a name that each object inherits", () => {
  const doc = flow({ a: job([step("one")], { needs: ["constructor"] }) });

  it("is not the id of a job that the workflow does not have", () => {
    expect(getIn(doc, ["value", "jobs", "constructor"])).toBeUndefined();
    expect(applyOperation(doc, { op: "removeJob", job: "constructor" })).toEqual({ ok: false, why: "The workflow has no job constructor." });
    expect(applyOperation(doc, { op: "renameJob", from: "toString", to: "b" })).toEqual({ ok: false, why: "The workflow has no job toString." });
    expect(setNeed(doc, "a", "constructor", true)).toEqual({ ok: false, why: "The workflow has no such job." });
    expect(workflowGraph(doc).edges.filter((edge) => edge.kind === "needs")).toEqual([]);
  });

  it("is a good id of a new job", () => {
    expect(applyOperation(doc, { op: "renameJob", from: "a", to: "constructor" })).toMatchObject({ ok: true });
    const next = flow({ a: job([step("one")], { needs: ["constructor"] }), constructor: job([]) });
    expect(diffWorkflow(doc, next)).toEqual([{ op: "set", at: ["value", "jobs", "constructor"], value: job([]) }]);
    expect(Object.keys(setIn({}, ["__proto__"], 1) as object)).toEqual(["__proto__"]);
  });
});
