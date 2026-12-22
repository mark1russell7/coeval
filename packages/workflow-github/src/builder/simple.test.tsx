// @vitest-environment happy-dom
import { act } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SAMPLE_WORKFLOW, getIn } from "@mark1russell7/workflow";
import { type RunEntry, type RunnerOptions, memoryStore, workflowRunner } from "@mark1russell7/workflow-runner";
import { fromGitHub } from "../index.ts";
import { SAMPLE_CATALOG } from "./catalog.ts";
import { BUILDER_SPANS, type BuilderRunRequest, type BuilderRunResult, type BuilderTracer, type SavedWorkflow, type WorkflowBuilderProps, type WorkflowStore, mountBuilder } from "./index.tsx";
import { actionStep, runStep } from "./model.ts";
import { WORKFLOW_SAMPLES } from "./samples.ts";
import { blockKindOf, blockOutputs, hiddenParts, lostFields, newBlockStep, outputText, promptEntry, simpleBlocks } from "./simple.ts";
import { STARTERS } from "../starters.ts";
import { starterDoc } from "./starters.ts";

// The simple view (D258): one job as a column of blocks, a + between two blocks, and Run with the output of each block.
// The gate: a document goes through the two views and keeps each field. A test shows that the gate finds a lost field.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.replaceChildren();
});

const call = (path: readonly string[], value: Record<string, unknown> = {}, id?: string): unknown => ({ type: "step", value: { ...(id === undefined ? {} : { id }), do: { type: ["procedure", ...path], value } } });

describe("the blocks of a job", () => {
  it("gives a prompt for a call with a prompt, a tool for another call, and a script and an action for GitHub steps", () => {
    expect(blockKindOf(call(["llm", "complete"], { prompt: "Hi" }), SAMPLE_CATALOG)).toBe("prompt");
    // The catalog entry has the field prompt, so a call with no prompt yet is a prompt too.
    expect(blockKindOf(call(["llm", "complete"]), SAMPLE_CATALOG)).toBe("prompt");
    expect(blockKindOf(call(["git", "status"]), SAMPLE_CATALOG)).toBe("tool");
    expect(blockKindOf(runStep("make"), SAMPLE_CATALOG)).toBe("script");
    expect(blockKindOf(actionStep("actions/checkout@v4"), SAMPLE_CATALOG)).toBe("action");
    expect(blockKindOf({ type: "step", value: { do: { type: ["github", "workflow"], value: {} } } }, SAMPLE_CATALOG)).toBe("other");
    expect(blockKindOf(null, SAMPLE_CATALOG)).toBe("other");
  });

  it("gives each step of the sample as a block with its path, its id and its main field", () => {
    const blocks = simpleBlocks(SAMPLE_WORKFLOW, "build", SAMPLE_CATALOG);
    expect(blocks.map((block) => [block.id, block.kind, block.title])).toEqual([
      ["source", "tool", "Get the source"],
      ["test", "tool", "Test"],
    ]);
    expect(blocks[1]?.at).toEqual(["value", "jobs", "build", "value", "steps", 1]);
    expect(blocks[0]?.main).toEqual({ form: "procedure", procedure: "git.clone", label: "Procedure" });
    expect(simpleBlocks(SAMPLE_WORKFLOW, "none", SAMPLE_CATALOG)).toEqual([]);
  });

  it("counts the parts that only the full view shows", () => {
    expect(hiddenParts(SAMPLE_WORKFLOW, "build", SAMPLE_CATALOG)).toEqual({ starts: 2, inputs: 2, jobs: 1, steps: 0 });
  });

  it("makes a new block with a free id, so the runner can name each step", () => {
    const doc = { type: "workflow", value: { jobs: { main: { type: "job", value: { steps: [call(["llm", "complete"], { prompt: "a" }, "prompt")] } } } } };
    const prompt = newBlockStep(doc, "main", "prompt", SAMPLE_CATALOG);
    expect(getIn(prompt, ["value", "id"])).toBe("prompt-2");
    expect(getIn(prompt, ["value", "do", "value", "prompt"])).toBe("");
    expect(getIn(prompt, ["value", "do", "type"])).toEqual(["procedure", "llm", "complete"]);
    expect(getIn(newBlockStep(doc, "main", "script", SAMPLE_CATALOG), ["value", "id"])).toBe("script");
    expect(getIn(newBlockStep(doc, "main", "action", SAMPLE_CATALOG), ["value", "id"])).toBe("action");
    const status = SAMPLE_CATALOG.entries.find((entry) => entry.key === "git.status");
    expect(getIn(newBlockStep(doc, "main", "tool", SAMPLE_CATALOG, status), ["value", "id"])).toBe("status");
    expect(newBlockStep(doc, "main", "tool", SAMPLE_CATALOG)).toBeUndefined();
    expect(newBlockStep(doc, "main", "prompt", { entries: [], problems: [] })).toBeUndefined();
    expect(promptEntry(SAMPLE_CATALOG)?.key).toBe("llm.complete");
  });

  it("cuts a long output, and gives a value that is not a text as JSON", () => {
    expect(outputText("short")).toBe("short");
    expect(outputText({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(outputText("x".repeat(700))).toHaveLength(601);
    const loop: Record<string, unknown> = {};
    loop["self"] = loop;
    expect(outputText(loop)).toBe("[object Object]");
  });
});

describe("the gate of a lost field", () => {
  it("finds a field that a lossy view drops, and a value that it changes", () => {
    const before = { value: { name: "n", summary: "s", jobs: { a: { steps: [1, 2] } } } };
    const dropped = { value: { name: "n", jobs: { a: { steps: [1, 2] } } } };
    expect(lostFields(before, dropped)).toEqual(["value/summary"]);
    expect(lostFields(before, { value: { ...before.value, jobs: { a: { steps: [1, 3] } } } })).toEqual(["value/jobs/a/steps/1"]);
    expect(lostFields(before, { value: { ...before.value, extra: true } })).toEqual([]);
  });

  it("does not count a change under an edited path", () => {
    const before = { value: { name: "n", jobs: { a: { steps: [1, 2] } } } };
    expect(lostFields(before, { value: { name: "m", jobs: {} } }, [["value", "name"], ["value", "jobs", "a"]])).toEqual([]);
    expect(lostFields(before, { value: { jobs: {} } }, [["value", "jobs"]])).toEqual(["value/name"]);
    expect(lostFields({ a: [] }, { a: [1] })).toEqual(["a"]);
  });
});

/** A host page with a store of the given workflows, a tracer (a fake one by default), and an optional run port. */
async function mountWith(saved: readonly SavedWorkflow[], extra: { run?: NonNullable<WorkflowBuilderProps["run"]>; workspace?: string; tracer?: BuilderTracer } = {}) {
  const writes: SavedWorkflow[] = [];
  const spans: { name: string; attributes: Record<string, unknown>; status?: { code: number; message?: string }; ended: boolean }[] = [];
  const fake: BuilderTracer = {
    startSpan: (name, options) => {
      const span: (typeof spans)[number] = { name, attributes: { ...options?.attributes }, ended: false };
      spans.push(span);
      return {
        setAttribute: (key, value) => {
          span.attributes[key] = value;
        },
        setStatus: (status) => {
          span.status = status;
        },
        end: () => {
          span.ended = true;
        },
      };
    },
  };
  const store: WorkflowStore = {
    list: async () => saved,
    save: async (item) => {
      writes.push(item);
    },
    remove: async () => undefined,
  };
  const host = document.createElement("div");
  document.body.append(host);
  let remove: () => void = () => undefined;
  await act(async () => {
    remove = mountBuilder(host, { store, workspace: extra.workspace ?? "technical", manifest: undefined, tracer: extra.tracer ?? fake, ...(extra.run === undefined ? {} : { run: extra.run }) }, { styles: false });
  });
  const unmount = async (): Promise<void> => {
    await act(async () => {
      remove();
    });
  };
  const click = async (element: Element | null | undefined): Promise<void> => {
    if (!(element instanceof HTMLElement)) throw new Error("No element to click.");
    await act(async () => {
      element.click();
    });
  };
  const button = (words: string): HTMLButtonElement | undefined => [...host.querySelectorAll("button")].find((one) => one.textContent?.trim() === words || one.getAttribute("aria-label") === words);
  const open = async (id: string): Promise<void> => {
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Open a workflow"]');
    if (select === null) throw new Error("No select of the saved workflows.");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, `saved:${id}`);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  const type = async (element: Element | null | undefined, value: string): Promise<void> => {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) throw new Error("No field to type in.");
    await act(async () => {
      const proto = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const save = async (): Promise<SavedWorkflow> => {
    await click(button("Save changes") ?? button("Save"));
    const last = writes.at(-1);
    if (last === undefined) throw new Error("No save.");
    return last;
  };
  return { host, writes, spans, click, button, open, type, save, unmount };
}

/** The corpus of the round trip: the sample workflow, each GitHub sample and each starter. */
function corpus(): readonly SavedWorkflow[] {
  const out: SavedWorkflow[] = [{ id: "sample", name: "Sample", mode: "general", workspace: "technical", updated: "2026-12-11T00:00:00Z", doc: SAMPLE_WORKFLOW }];
  for (const sample of WORKFLOW_SAMPLES) {
    const read = fromGitHub(sample.text, { file: `${sample.id}.yml` });
    if (read.ok) out.push({ id: `gh-${sample.id}`, name: sample.label, mode: "github", workspace: "technical", updated: "2026-12-11T00:00:00Z", doc: read.doc });
  }
  for (const starter of STARTERS) out.push({ id: `st-${starter.id}`, name: starter.title, mode: "github", workspace: "technical", updated: "2026-12-11T00:00:00Z", doc: starterDoc(starter).doc });
  return out;
}

describe("the round trip of a document through the two views", () => {
  it("keeps each field of each document of the corpus after Simple, then Full, then Save", async () => {
    const saved = corpus();
    expect(saved.length).toBeGreaterThan(5);
    const page = await mountWith(saved);
    for (const item of saved) {
      await page.open(item.id);
      await page.click(page.button("Simple"));
      expect(page.host.querySelector(".wfb-simple-column, .wfb-add-job"), item.id).not.toBeNull();
      await page.click(page.button("Full"));
      expect(page.host.querySelector(".wfb-simple"), item.id).toBeNull();
      const written = await page.save();
      // Save moves a general workflow into the workspace of the store. Each other field must stay.
      expect(lostFields(item.doc, written.doc, [["value", "workspace"]]), item.id).toEqual([]);
    }
    // The corpus mounts each document two times. CI runs about three times slower than a local run.
  }, 60_000);

  it("keeps each other field after an edit of a title, a new block between two blocks and a move", async () => {
    const page = await mountWith(corpus().slice(0, 1));
    await page.open("sample");
    await page.click(page.button("Simple"));
    expect(page.host.querySelectorAll(".wfb-simple-block")).toHaveLength(2);
    await page.type(page.host.querySelector(".wfb-simple-title"), "Clone the repository");
    await page.click(page.button("Add a block after the block 1"));
    await page.click(page.button("A prompt to a model"));
    const blocks = [...page.host.querySelectorAll(".wfb-simple-block")];
    expect(blocks.map((block) => block.getAttribute("data-kind"))).toEqual(["tool", "prompt", "tool"]);
    await page.type(blocks[1]?.querySelector("textarea"), "Sum up the change");
    await page.click(page.button("Move the block Test up"));
    const written = await page.save();
    const steps = getIn(written.doc, ["value", "jobs", "build", "value", "steps"]) as unknown[];
    expect(steps.map((step) => getIn(step, ["value", "id"]))).toEqual(["source", "test", "prompt"]);
    expect(getIn(steps[0], ["value", "name"])).toBe("Clone the repository");
    expect(getIn(steps[2], ["value", "do", "value", "prompt"])).toBe("Sum up the change");
    // Each change is under the steps of the job build. Each other field stays.
    expect(lostFields(SAMPLE_WORKFLOW, written.doc, [["value", "jobs", "build", "value", "steps"]])).toEqual([]);
    // The gate is not empty: without the edited path, it names the changed steps.
    expect(lostFields(SAMPLE_WORKFLOW, written.doc).length).toBeGreaterThan(0);
  });
});

describe("the spans of the builder", () => {
  it("gives a span for each edit command, with its operation and view, and an error status for a refusal", async () => {
    const page = await mountWith(corpus().slice(0, 1));
    await page.open("sample");
    await page.click(page.button("Simple"));
    await page.click(page.button("Remove the block Test"));
    const edits = page.spans.filter((span) => span.name === BUILDER_SPANS.edit);
    expect(edits.at(-1)).toMatchObject({ attributes: { "workflow.operation": "removeStep", "workflow.builder.view": "simple" }, status: { code: 1 }, ended: true });
    // A refused operation gives an error status: the full view renames the job build to the id of the other job.
    await page.click(page.button("Full"));
    const id = page.host.querySelector('input[aria-label="The id of the job build"]');
    await page.type(id, "release");
    await act(async () => {
      id?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const last = page.spans.filter((span) => span.name === BUILDER_SPANS.edit).at(-1);
    expect(last?.attributes["workflow.builder.view"]).toBe("full");
    expect(last?.status?.code).toBe(2);
    expect(page.spans.every((span) => span.ended)).toBe(true);
  });
});

/** A clean workflow for the runs: a tool, then a prompt. The check finds no problem in it. */
const ASK: SavedWorkflow = {
  id: "ask",
  name: "Ask",
  mode: "general",
  workspace: "technical",
  updated: "2026-12-11T00:00:00Z",
  doc: { type: "workflow", value: { name: "Ask", workspace: "technical", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs: { main: { type: "job", value: { steps: [call(["git", "status"], {}, "status"), call(["llm", "complete"], { prompt: "Say hi" }, "prompt")] } } } } },
};

/** A run port on the real runner: each call gives a fixed answer, and the port gives each entry to the builder. */
function runPort(fail?: string) {
  return async (request: BuilderRunRequest) => {
    const store = memoryStore();
    const now = Date.now();
    const options: RunnerOptions = {
      procedures: { "git.clone": { idempotent: true }, "pnpm.test": { idempotent: true }, "npm.publish": { idempotent: true }, "llm.complete": { idempotent: true }, "git.status": { idempotent: true } },
      call: async (one) => {
        const key = one.procedure.join(".");
        if (key === fail) throw new Error(`The procedure ${key} failed.`);
        return key === "llm.complete" ? { text: `An answer to: ${String(one.inputs["prompt"])}` } : { clean: true };
      },
      access: () => ({ ok: true, why: "test" }),
      redact: (value) => value,
      store: {
        ...store,
        append: async (run: string, seq: number, entry: RunEntry) => {
          await store.append(run, seq, entry);
          request.onEntry(entry);
        },
      },
      clock: { now: () => now, after: (_ms: number, _fn: () => void) => () => undefined } as unknown as RunnerOptions["clock"],
      wall: () => now,
      holder: "test",
    };
    return workflowRunner(options).start({ doc: request.doc, owner: request.workspace ?? "technical", trigger: { kind: "manual", id: "t1" } });
  };
}

describe("Run in the simple view", () => {
  it("is off with no run port, and tells why", async () => {
    const page = await mountWith([ASK]);
    await page.open("ask");
    await page.click(page.button("Simple"));
    expect(page.button("▶ Run")?.disabled).toBe(true);
    expect(page.host.querySelector(".wfb-simple-run")?.textContent).toMatch(/no runner/u);
  });

  it("runs through the port, shows the output of each block under it, and gives a run span", async () => {
    const page = await mountWith([ASK], { run: runPort() });
    await page.open("ask");
    await page.click(page.button("Simple"));
    await page.click(page.button("Add a block after the block 2"));
    await page.click(page.button("A prompt to a model"));
    await page.type(page.host.querySelectorAll(".wfb-simple-block")[2]?.querySelector("textarea"), "Say hello");
    expect([...page.host.querySelectorAll(".wfb-simple-block")].map((block) => block.getAttribute("data-kind"))).toEqual(["tool", "prompt", "prompt"]);
    const run = page.button("▶ Run");
    expect(run?.disabled, page.host.querySelector(".wfb-simple-run")?.textContent ?? "").toBe(false);
    await page.click(run);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const outputs = [...page.host.querySelectorAll(".wfb-simple-block")].map((block) => block.querySelector(".wfb-simple-output")?.getAttribute("data-state"));
    expect(outputs).toEqual(["done", "done", "done"]);
    expect(page.host.querySelectorAll(".wfb-simple-value")[2]?.textContent).toContain("An answer to: Say hello");
    expect(page.host.querySelector(".wfb-simple-run [role=status]")?.textContent).toMatch(/succeeded/u);
    const span = page.spans.find((one) => one.name === BUILDER_SPANS.run);
    expect(span).toMatchObject({ attributes: { "workflow.run.status": "succeeded", "workflow.builder.view": "simple" }, status: { code: 1 }, ended: true });
  });

  it("shows a failed block, and gives the run span an error status", async () => {
    const page = await mountWith([ASK], { run: runPort("git.status") });
    await page.open("ask");
    await page.click(page.button("Simple"));
    await page.click(page.button("▶ Run"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const states = [...page.host.querySelectorAll(".wfb-simple-block")].map((block) => block.querySelector(".wfb-simple-output")?.getAttribute("data-state"));
    // The tool fails, so the prompt after it does not run.
    expect(states).toEqual(["failed", "skipped"]);
    expect(page.host.querySelector(".wfb-simple-value")?.textContent).toContain("The procedure git.status failed.");
    expect(page.spans.find((one) => one.name === BUILDER_SPANS.run)?.status?.code).toBe(2);
  });

  it("tells a port that throws, and ends its span", async () => {
    const page = await mountWith([ASK], { run: () => Promise.reject(new Error("The host is down.")) });
    await page.open("ask");
    await page.click(page.button("Simple"));
    await page.click(page.button("▶ Run"));
    expect(page.host.querySelector(".wfb-simple-run [role=status]")?.textContent).toBe("The run did not start: The host is down.");
    expect(page.spans.find((one) => one.name === BUILDER_SPANS.run)).toMatchObject({ status: { code: 2, message: "The host is down." }, ended: true });
  });
});

/** A run port that waits for the test, as a slow host does. The test settles it after the run stopped. */
function heldPort() {
  const signals: AbortSignal[] = [];
  let settle: (result: BuilderRunResult) => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  const port = (request: BuilderRunRequest): Promise<BuilderRunResult> => {
    signals.push(request.signal);
    return new Promise<BuilderRunResult>((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
  };
  const later = async (step: () => void): Promise<void> => {
    await act(async () => {
      step();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  return {
    port,
    signals,
    resolve: (status: string) => later(() => settle({ run: "late", status, why: "", entries: [] })),
    reject: () => later(() => fail(new Error("The run was aborted."))),
  };
}

/** The page of `mountWith`. */
type Page = Awaited<ReturnType<typeof mountWith>>;

describe("the end of the run span", () => {
  // The capture of the OpenTelemetry SDK. The builder registers no tracer: the host page gives the tracer of the capture.
  const capture = captureTelemetry();
  const tracer = (): BuilderTracer => capture.tracerProvider.getTracer("workflow-builder");
  /** The run spans that the capture exported. A span with no end is not exported. */
  const runSpans = async () => (await capture.spans()).filter((span) => span.name === BUILDER_SPANS.run);
  beforeEach(async () => {
    await capture.reset();
  });
  afterAll(async () => {
    await capture.shutdown();
  });

  /** A page with a live run: the port holds the run until the test settles it. */
  const running = async (port: ReturnType<typeof heldPort>, builderTracer: BuilderTracer = tracer()): Promise<Page> => {
    const page = await mountWith([ASK, { ...ASK, id: "ask-2", name: "Ask 2" }], { run: port.port, tracer: builderTracer });
    await page.open("ask");
    await page.click(page.button("Simple"));
    await page.click(page.button("▶ Run"));
    expect(page.button("Stop"), "The run is live.").toBeDefined();
    return page;
  };

  // Each way out of a live run before the port settles. The view, a load and an unmount remove the simple view.
  const ways: readonly (readonly [reason: string, leave: (page: Page) => Promise<void>])[] = [
    ["stop", (page) => page.click(page.button("Stop"))],
    ["view", (page) => page.click(page.button("Full"))],
    ["load", (page) => page.open("ask-2")],
    ["unmount", (page) => page.unmount()],
  ];

  for (const [reason, leave] of ways) {
    it(`ends the span at once with the reason ${reason} and the status cancelled, and a late port changes nothing`, async () => {
      const port = heldPort();
      const page = await running(port);
      expect(await runSpans()).toEqual([]);
      await leave(page);
      expect(port.signals[0]?.aborted).toBe(true);
      const ended = await runSpans();
      expect(ended).toHaveLength(1);
      expect(ended[0]?.attributes).toMatchObject({ "workflow.builder.run.end": reason, "workflow.run.status": "cancelled", "workflow.builder.view": "simple" });
      expect(ended[0]?.status).toEqual({ code: 2, message: "cancelled" });
      // The host settles the port after the abort. The span keeps its first end, and no other run span comes.
      await port.resolve("cancelled");
      const after = await runSpans();
      expect(after).toHaveLength(1);
      expect(after[0]?.attributes["workflow.run.id"]).toBeUndefined();
    });
  }

  it("ends the span one time only: a late error of the port, the full view and an unmount after Stop end it no more", async () => {
    const ends: string[] = [];
    const inner = tracer();
    // The tracer of the capture, with a count of each call of end. The SDK itself ignores a second end.
    const counting: BuilderTracer = {
      startSpan: (name, options) => {
        const span = inner.startSpan(name, options);
        return {
          setAttribute: (key, value) => span.setAttribute(key, value),
          setStatus: (status) => span.setStatus(status),
          end: () => {
            ends.push(name);
            span.end();
          },
        };
      },
    };
    const port = heldPort();
    const page = await running(port, counting);
    await page.click(page.button("Stop"));
    await port.reject();
    await page.click(page.button("Full"));
    await page.unmount();
    expect(ends.filter((name) => name === BUILDER_SPANS.run)).toEqual([BUILDER_SPANS.run]);
    expect((await runSpans()).map((span) => span.attributes["workflow.builder.run.end"])).toEqual(["stop"]);
  });

  it("ends the span with the reason result or error when the port settles first, and a later unmount changes nothing", async () => {
    const done = await mountWith([ASK], { run: runPort(), tracer: tracer() });
    await done.open("ask");
    await done.click(done.button("Simple"));
    await done.click(done.button("▶ Run"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await done.unmount();
    const failed = await mountWith([ASK], { run: () => Promise.reject(new Error("The host is down.")), tracer: tracer() });
    await failed.open("ask");
    await failed.click(failed.button("Simple"));
    await failed.click(failed.button("▶ Run"));
    await failed.unmount();
    const ended = await runSpans();
    expect(ended.map((span) => [span.attributes["workflow.builder.run.end"], span.attributes["workflow.run.status"], span.status.code])).toEqual([
      ["result", "succeeded", 1],
      ["error", undefined, 2],
    ]);
    expect(ended[0]?.attributes["workflow.run.id"]).toEqual(expect.any(String));
    expect(ended[1]?.status.message).toBe("The host is down.");
  });
});

describe("the outputs of a run record", () => {
  it("gives no output for a job with no steps in the record", () => {
    expect(blockOutputs([], "build").size).toBe(0);
  });
});
