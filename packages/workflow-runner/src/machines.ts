import type { Machine } from "@mark1russell7/algebra";

const SOURCES: Machine["sources"] = [{ ref: "docs/WORKFLOW.md#the-runner-w4", rung: "implemented", note: "D225" }];

/**
 * The state machine of a run. A run is queued, then it runs. It ends with one status. The runner records each
 * transition, and a test checks the record against this machine.
 */
export const RUN_MACHINE: Machine = {
  format: "mark1russell7.machine/1",
  id: "workflow.run",
  title: "The run of a workflow",
  layer: "self",
  version: "1.0.0",
  sources: SOURCES,
  states: {
    queued: { initial: true },
    running: {},
    succeeded: { final: true },
    failed: { final: true },
    refused: { final: true, note: "A grant, an owner or a check refused the run. No later effect happened." },
    invalid: { final: true, note: "The document has an error. No effect happened." },
    "in-doubt": { note: "An effect started and has no outcome, and its procedure does not remove a second call. The run stays here until an answer settles each doubt (D323)." },
    cancelled: { final: true },
  },
  events: {
    start: { kind: "app" },
    succeed: { kind: "local" },
    fail: { kind: "local" },
    refuse: { kind: "local" },
    reject: { kind: "local" },
    doubt: { kind: "local" },
    cancel: { kind: "app" },
    settle: { kind: "app" },
  },
  knobs: {},
  timers: {},
  transitions: [
    { id: "start", from: "queued", to: "running", on: "start" },
    { id: "reject", from: "queued", to: "invalid", on: "reject" },
    { id: "refuse-early", from: "queued", to: "refused", on: "refuse" },
    { id: "succeed", from: "running", to: "succeeded", on: "succeed" },
    { id: "fail", from: "running", to: "failed", on: "fail" },
    { id: "refuse", from: "running", to: "refused", on: "refuse" },
    { id: "doubt", from: "running", to: "in-doubt", on: "doubt" },
    { id: "cancel", from: ["queued", "running"], to: "cancelled", on: "cancel" },
    { id: "settle", from: "in-doubt", to: "running", on: "settle" },
  ],
};

/**
 * The state machine of one step of one job instance. A failed try waits for its retry. A refusal and a doubt end the
 * step at once: no retry and no `continue` changes them.
 */
export const STEP_MACHINE: Machine = {
  format: "mark1russell7.machine/1",
  id: "workflow.step",
  title: "The step of a job",
  layer: "self",
  version: "1.0.0",
  sources: SOURCES,
  states: {
    pending: { initial: true },
    running: {},
    waiting: { note: "A try failed. The next try starts at the due time of the record." },
    succeeded: { final: true },
    skipped: { final: true },
    failed: { final: true },
    "timed-out": { final: true },
    refused: { final: true },
    "in-doubt": { note: "An answer settles the doubt, and the same try goes on (D323)." },
    cancelled: { note: "A step that a doubt cancelled starts when an answer settles the doubt (D323)." },
  },
  events: {
    run: { kind: "local" },
    skip: { kind: "local" },
    succeed: { kind: "local" },
    fail: { kind: "local" },
    retry: { kind: "local" },
    due: { kind: "timer" },
    expire: { kind: "timer" },
    refuse: { kind: "local" },
    doubt: { kind: "local" },
    cancel: { kind: "app" },
    settle: { kind: "app" },
  },
  knobs: {},
  timers: {},
  transitions: [
    { id: "run", from: "pending", to: "running", on: "run" },
    { id: "skip", from: "pending", to: "skipped", on: "skip" },
    { id: "succeed", from: "running", to: "succeeded", on: "succeed" },
    { id: "fail", from: "running", to: "failed", on: "fail" },
    { id: "retry", from: "running", to: "waiting", on: "retry" },
    { id: "due", from: "waiting", to: "running", on: "due" },
    { id: "expire", from: "running", to: "timed-out", on: "expire" },
    { id: "refuse", from: ["pending", "running"], to: "refused", on: "refuse" },
    { id: "doubt", from: ["pending", "running"], to: "in-doubt", on: "doubt" },
    { id: "cancel", from: ["pending", "running", "waiting"], to: "cancelled", on: "cancel" },
    { id: "settle", from: "in-doubt", to: "running", on: "settle" },
    { id: "settle-cancelled", from: "cancelled", to: "pending", on: "settle" },
  ],
};
