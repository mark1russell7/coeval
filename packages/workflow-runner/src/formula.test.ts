import { fakeClock } from "@mark1russell7/algebra/clock";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import * as vex from "@mark1russell7/vex";
import { NumDomain, TextDomain } from "@mark1russell7/vex-domains";
import { vexFormulas } from "@mark1russell7/workflow";
import { describe, expect, test } from "vitest";
import { type ProcedureCall, type RunnerOptions, memoryStore, triggerInputs, workflowRunner } from "./index.ts";

const self = (...path: unknown[]): unknown => ({ type: "ref", value: ["self", ...path] });
const names = (...path: unknown[]): unknown => ({ type: "ref", value: ["names", ...path] });
const op = (name: string, ...args: unknown[]): unknown => ({ type: ["ops", name], value: args });
const formula = (program: unknown, inputs: Record<string, unknown>): unknown => ({ type: ["formula", "vex"], value: { program, inputs } });

const formulas = [vexFormulas(vex, [NumDomain, TextDomain])];

function host(overrides: Partial<RunnerOptions> = {}) {
  const calls: ProcedureCall[] = [];
  const clock = fakeClock(1_000_000);
  const store = memoryStore();
  const runner = workflowRunner({
    procedures: { "shop.order": {}, "shop.ship": {}, "shop.poll": {} },
    call: (call) => {
      calls.push(call);
      return Promise.resolve(call.procedure[1] === "order" ? { price: 40, count: 3 } : { done: calls.length });
    },
    access: () => ({ ok: true, why: "test" }),
    redact: (value) => value,
    store,
    clock,
    wall: () => clock.now(),
    holder: "test",
    formulas,
    ...overrides,
  });
  return { runner, calls, store };
}

const call = (name: string, inputs: Record<string, unknown> = {}): unknown => ({ type: ["procedure", "shop", name], value: inputs });
const workflow = (steps: readonly Record<string, unknown>[], more: Record<string, unknown> = {}, job: Record<string, unknown> = {}): unknown => ({
  type: "workflow",
  value: { name: "Shop", workspace: "team", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs: { only: { type: "job", value: { ...job, steps: steps.map((step) => ({ type: "step", value: step })) } } }, ...more },
});
const start = (doc: unknown) => ({ doc, owner: "team", trigger: { kind: "manual", id: "m-1" } });
const total = { price: names("steps", "order", "price"), count: names("steps", "order", "count") };

describe("a formula in a run (D322)", () => {
  test("decides a condition and gives an input, with no step of its own", async () => {
    const { runner, calls } = host();
    const result = await runner.start(start(workflow([
      { id: "order", do: call("order") },
      { id: "ship", if: formula(op("gt", op("multiply", self("price"), self("count")), 100), total), do: call("ship", { total: formula(op("multiply", self("price"), self("count")), total) }) },
      { id: "gift", if: formula(op("gt", op("multiply", self("price"), self("count")), 500), total), do: call("ship") },
    ])));
    expect(result.status, result.why).toBe("succeeded");
    expect(calls.map((one) => [one.procedure.join("."), one.inputs])).toEqual([["shop.order", {}], ["shop.ship", { total: 120 }]]);
  });

  test("ends a repeat", async () => {
    const { runner, calls } = host();
    const result = await runner.start(start(workflow([{ id: "poll", do: call("poll"), repeat: { until: formula(op("gte", self("done"), 3), { done: names("pass", "value", "done") }), passes: 5 } }])));
    expect(result.status, result.why).toBe("succeeded");
    expect(calls).toHaveLength(3);
  });

  test("gives an input of a workflow from the event of a trigger", async () => {
    const doc = workflow([{ id: "order", do: call("order") }], { inputs: { size: { type: "number" } }, triggers: [{ type: ["trigger", "event"], value: { id: "e", event: "order", inputs: { size: formula(op("add", self("n"), 1), { n: 4 }) } } }] });
    expect(await triggerInputs(doc, "e", { kind: "event", id: "e-1" }, { formulas })).toEqual({ ok: true, inputs: { size: 5 } });
  });

  test("stops a run before its first effect when the program is not valid, or when the runner has no engine", async () => {
    const bad = host();
    const invalid = await bad.runner.start(start(workflow([{ id: "ship", if: formula({ type: "nothing", value: 1 }, {}), do: call("ship") }])));
    expect([invalid.status, invalid.why]).toEqual(["invalid", expect.stringContaining("formula-program")]);
    const none = host({ formulas: [] });
    expect((await none.runner.start(start(workflow([{ id: "ship", if: formula(self("a"), { a: 1 }), do: call("ship") }])))).status).toBe("invalid");
    expect([...bad.calls, ...none.calls]).toEqual([]);
  });

  test("fails the step with the code of the formula, and the span of the step has the error", async () => {
    const telemetry = captureTelemetry();
    const unregister = telemetry.register();
    try {
      const { runner, calls } = host();
      const result = await runner.start(start(workflow([{ id: "ship", do: call("ship", { each: formula(op("divide", self("a"), 0), { a: 1 }) }) }])));
      expect(result.status).toBe("failed");
      expect(calls).toEqual([]);
      const step = (await telemetry.spans()).find((span) => span.name === "workflow.step ship");
      expect(step?.status.code).toBe(2);
      expect(JSON.stringify(step?.events)).toContain("#NUM!");
    } finally {
      unregister();
      await telemetry.shutdown();
    }
  });
});
