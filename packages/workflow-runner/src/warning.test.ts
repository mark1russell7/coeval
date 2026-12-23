import { fakeClock } from "@mark1russell7/algebra/clock";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SeverityNumber } from "@opentelemetry/api";
import { expect, test, vi } from "vitest";
import { type RunEntry, type RunnerOptions, RunHeld, memoryStore, workflowRunner } from "./index.ts";

test("with no port `warn`, a warning is a log record with its kind and its run, and the console stays empty", async () => {
  const capture = captureTelemetry();
  const unregister = capture.register();
  const console = vi.spyOn(globalThis.console, "warn").mockImplementation(() => undefined);
  try {
    const clock = fakeClock(1_000_000);
    const store = memoryStore();
    const options: RunnerOptions = {
      procedures: { "work.do": { idempotent: true } },
      call: () => new Promise(() => undefined),
      access: () => ({ ok: true, why: "open" }),
      redact: (value) => value,
      store,
      clock,
      wall: () => clock.now(),
      holder: "same",
    };
    const step = { type: "step", value: { id: "a", do: { type: ["procedure", "work", "do"], value: {} } } };
    const doc = { type: "workflow", value: { name: "W", workspace: "w", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs: { main: { type: "job", value: { steps: [step] } } } } };
    void workflowRunner(options).start({ doc, owner: "w", trigger: { kind: "manual", id: "1" } });
    await clock.advance(10);
    const [run] = (await store.open?.()) ?? [];
    expect((store.read(run!) as readonly RunEntry[]).some((entry) => entry.type === "lease")).toBe(true);

    await expect(workflowRunner(options).resume(run!)).rejects.toBeInstanceOf(RunHeld);
    const records = await capture.logRecords();
    expect(records.map((record) => [record.severityNumber, record.instrumentationScope.name, record.attributes])).toEqual([
      [SeverityNumber.WARN, "@mark1russell7/workflow-runner", { "coeval.workflow.warning.kind": "holder-in-use", "coeval.workflow.run.id": run }],
    ]);
    expect(records[0]!.body).toContain("has the holder id same and another nonce");
    expect(console).not.toHaveBeenCalled();
  } finally {
    console.mockRestore();
    unregister();
    await capture.shutdown();
  }
});
