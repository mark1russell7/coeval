// The scheduler: each due time starts one run, also after a full queue, a stop and an error of another schedule.
import { fakeClock } from "@mark1russell7/algebra/clock";
import { fireTimes, parseCron } from "@mark1russell7/algebra/cron";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { loop, type Schedule } from "@mark1russell7/service/loop";
import type { CronHome } from "@mark1russell7/workflow";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { memoryStore, workflowRunner, type StartRequest } from "./index.ts";
import { SCHEDULE_ATTRIBUTES, SCHEDULE_FAILURE_EVENT, SCHEDULE_METRICS, SCHEDULE_SPAN, runQueue, scheduler, type OfferAnswer, type ScheduledWorkflow } from "./service.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 2026-12-22T00:00:00Z. */
const START = Date.UTC(2026, 11, 22);

/** A cron home for the tests. It reads `<minute> <hour or star> * * *` in UTC, thus the rules of the real home are not the subject here. */
const cron: CronHome<{ readonly minute: number; readonly hour: number | undefined }> = {
  parseCron(text) {
    const match = /^(\d+) (\d+|\*) \* \* \*$/.exec(text);
    if (match === null) return { ok: false, why: `The line ${JSON.stringify(text)} is not a cron line.` };
    return { ok: true, cron: { minute: Number(match[1]), hour: match[2] === "*" ? undefined : Number(match[2]) } };
  },
  nextFire({ minute, hour }, after) {
    const step = hour === undefined ? HOUR : DAY;
    const first = Math.floor(after / step) * step + (hour ?? 0) * HOUR + minute * MINUTE;
    return first > after ? first : first + step;
  },
};

const trigger = (line: string, more: Record<string, unknown> = {}) => ({ type: ["trigger", "schedule"], value: { cron: line, ...more } });
const flow = (triggers: readonly unknown[], name = "Report", more: Record<string, unknown> = {}) => ({
  type: "workflow",
  value: { name, workspace: "w", triggers, jobs: { main: { type: "job", value: { steps: [{ type: "step", value: { id: "work", do: { type: ["procedure", "work", "do"], value: {} } } }] } } }, ...more },
});

/** A scheduler with a clock and a port that writes each run id one time, as a run store does. */
function setup(workflows: readonly ScheduledWorkflow[], more: { readonly missed?: "newest" | "all"; readonly lookback?: number } = {}) {
  const runs = new Map<string, StartRequest>();
  const runner = workflowRunner({ store: memoryStore(), clock: fakeClock(START), access: () => ({ ok: true, why: "open" }), redact: (value) => value, procedures: {}, call: () => Promise.resolve({}) });
  const state = { now: START, workflows, full: false };
  const offer = (request: StartRequest): OfferAnswer => {
    const run = runner.runIdOf(request);
    if (state.full) return { accepted: false, run, why: "full" };
    if (runs.has(run)) return { accepted: false, run, why: "duplicate" };
    runs.set(run, request);
    return { accepted: true, run };
  };
  const make = () => scheduler({ cron, workflows: () => state.workflows, offer, wall: () => state.now, ...more });
  return { state, runs, make, due: () => [...runs.values()].map((run) => (run.trigger.data as { due: string }).due) };
}

describe("the due times of a schedule", () => {
  test("each due time starts one run, and a tick between two due times starts none", async () => {
    const w = setup([{ doc: flow([trigger("30 6 * * *")]), owner: "w" }]);
    const ticks = w.make();
    for (; w.state.now <= START + 2 * DAY; w.state.now += 10 * MINUTE) await ticks.tick();
    expect(w.due()).toEqual(["2026-12-22T06:30:00.000Z", "2026-12-23T06:30:00.000Z"]);
    expect(ticks.next()).toBe(START + 2 * DAY + 6 * HOUR + 30 * MINUTE);
  });

  test("the first tick takes a due time of its own instant and none before it", async () => {
    const w = setup([{ doc: flow([trigger("0 * * * *")]), owner: "w" }]);
    await w.make().tick();
    expect(w.due()).toEqual(["2026-12-22T00:00:00.000Z"]);
  });

  test("a full queue keeps the due time, and the next tick starts it", async () => {
    const w = setup([{ doc: flow([trigger("0 6 * * *")]), owner: "w" }]);
    const ticks = w.make();
    await ticks.tick();
    w.state.now = START + 6 * HOUR;
    w.state.full = true;
    expect(await ticks.tick()).toMatchObject({ accepted: [], deferred: 1 });
    w.state.full = false;
    w.state.now += MINUTE;
    expect((await ticks.tick()).accepted).toHaveLength(1);
    expect((await ticks.tick()).accepted).toHaveLength(0);
    expect(w.due()).toEqual(["2026-12-22T06:00:00.000Z"]);
  });

  test("two schedules of one workflow at one time start two runs, each with its inputs", async () => {
    const doc = flow([trigger("0 6 * * *", { id: "short", inputs: { kind: "short" } }), trigger("0 6 * * *", { id: "long", inputs: { kind: { type: "ref", value: ["event", "data", "zone"] } } })], "Report", {
      inputs: { kind: { type: "string" } },
    });
    const w = setup([{ doc, owner: "w", document: "report", since: START }]);
    w.state.now = START + 7 * HOUR;
    await w.make().tick();
    expect([...w.runs.values()].map((run) => [run.trigger.id, run.inputs, run.document])).toEqual([
      ["short@2026-12-22T06:00:00.000Z", { kind: "short" }, "report"],
      ["long@2026-12-22T06:00:00.000Z", { kind: "UTC" }, "report"],
    ]);
  });
});

describe("the due times that passed with no process", () => {
  const down = [{ doc: flow([trigger("0 6 * * *")]), owner: "w", document: "report", since: START }];

  test("the rule newest starts one run and gives the count of the others", async () => {
    const w = setup(down);
    w.state.now = START + 3 * DAY;
    await w.make().tick();
    expect([...w.runs.values()].map((run) => run.trigger.data)).toEqual([{ due: "2026-12-24T06:00:00.000Z", cron: "0 6 * * *", zone: "UTC", missed: 2 }]);
  });

  test("the rule all starts each of them, the oldest first", async () => {
    const w = setup(down, { missed: "all" });
    w.state.now = START + 3 * DAY;
    await w.make().tick();
    expect(w.due()).toEqual(["2026-12-22T06:00:00.000Z", "2026-12-23T06:00:00.000Z", "2026-12-24T06:00:00.000Z"]);
  });

  test("the lookback bounds the time back", async () => {
    const w = setup(down, { missed: "all", lookback: DAY });
    w.state.now = START + 3 * DAY;
    await w.make().tick();
    expect(w.due()).toEqual(["2026-12-24T06:00:00.000Z"]);
  });

  test("a stop after the offer and a second scheduler on the store start no second run", async () => {
    const w = setup(down);
    w.state.now = START + 6 * HOUR;
    await w.make().tick();
    // The host stopped before it wrote the field `since` again.
    const report = await w.make().tick();
    expect(report).toMatchObject({ accepted: [], duplicate: [...w.runs.keys()] });
    expect(w.runs.size).toBe(1);
  });
});

test("the loop of the service starts the runs through the queue, and each due time gives one call", async () => {
  const clock = fakeClock(START);
  const calls: string[] = [];
  const runner = workflowRunner({
    store: memoryStore(),
    clock,
    wall: () => clock.now(),
    procedures: { "work.do": { idempotent: true } },
    access: () => ({ ok: true, why: "open" }),
    redact: (value) => value,
    call: (request) => {
      calls.push(new Date(clock.now()).toISOString());
      return Promise.resolve({ made: request.key });
    },
  });
  const queue = runQueue(runner, 10);
  const ticks = scheduler({ cron, workflows: () => [{ doc: flow([trigger("0 * * * *")]), owner: "w", since: START }], offer: queue.offer, wall: () => clock.now() });
  const minute = { value: 1, unit: "min" };
  const every: Schedule = { from: "start", period: minute, jitter: 0, first: minute, timeout: minute, backoff: null, overlap: "skip", lanes: 1, budget: null, hold: false, stable: null };
  const rounds = loop(every, ticks.round, { name: "schedule", clock });
  rounds.start();
  for (let step = 0; step < 185; step += 1) {
    await clock.advance(MINUTE);
    await rounds.settle();
    while (queue.size() > 0) expect((await queue.next()).status).toBe("succeeded");
  }
  await rounds.stop();
  expect(calls).toEqual(["2026-12-22T01:00:00.000Z", "2026-12-22T02:00:00.000Z", "2026-12-22T03:00:00.000Z"]);
});

describe("the cron functions of the home, with no port of the host", () => {
  /** This function starts the service loop on a clock from `from` to `until`, and gives the instant of each call. */
  async function callsOf(line: string, zone: string, from: number, until: number): Promise<number[]> {
    const clock = fakeClock(from);
    const calls: number[] = [];
    const runner = workflowRunner({
      store: memoryStore(),
      clock,
      wall: () => clock.now(),
      procedures: { "work.do": { idempotent: true } },
      access: () => ({ ok: true, why: "open" }),
      redact: (value) => value,
      call: (request) => {
        calls.push(clock.now());
        return Promise.resolve({ made: request.key });
      },
    });
    const queue = runQueue(runner, 10);
    const ticks = scheduler({ workflows: () => [{ doc: flow([trigger(line, { zone })]), owner: "w", since: from - 1 }], offer: queue.offer, wall: () => clock.now() });
    const period = { value: 15, unit: "min" };
    const every: Schedule = { from: "start", period, jitter: 0, first: period, timeout: period, backoff: null, overlap: "skip", lanes: 1, budget: null, hold: false, stable: null };
    const rounds = loop(every, ticks.round, { name: "schedule", clock });
    rounds.start();
    while (clock.now() + 15 * MINUTE < until) {
      await clock.advance(15 * MINUTE);
      await rounds.settle();
      while (queue.size() > 0) expect((await queue.next()).status).toBe("succeeded");
    }
    await rounds.stop();
    return calls;
  }

  test.each([
    ["each weekday at 6:30", "30 6 * * MON-FRI", "UTC", START, 5],
    ["a fixed time in the hour that Zurich skips in spring", "30 2 * * *", "Europe/Zurich", Date.UTC(2027, 2, 27), 3],
    ["a fixed time in the hour that Zurich shows two times in autumn", "30 2 * * *", "Europe/Zurich", Date.UTC(2027, 9, 30), 3],
    ["the names of the months, at midnight in New York", "0 0 * JAN,DEC *", "America/New_York", START, 3],
  ])("the loop starts one run at each fire time: %s", async (_name, line, zone, from, days) => {
    const until = from + days * DAY;
    const read = parseCron(line);
    if (!read.ok) throw new Error(read.why);
    const fires = fireTimes(read.cron, from, until, { zone });
    expect(fires).toHaveLength(line.includes("MON-FRI") ? 4 : days);
    expect(await callsOf(line, zone, from, until)).toEqual(fires);
  });

  test("a line that the home refuses starts no run, and the report has the reason of the home", async () => {
    const report = await scheduler({ workflows: () => [{ doc: flow([trigger("0 0 6 * * *")]), owner: "w" }], offer: () => ({ accepted: true, run: "r" }), wall: () => START }).tick();
    const read = parseCron("0 0 6 * * *");
    expect(report).toMatchObject({ accepted: [], problems: [{ owner: "w", trigger: "0", why: read.ok ? "" : read.why }] });
  });
});

describe("a schedule with an error", () => {
  const capture = captureTelemetry();
  let unregister: () => void;
  beforeAll(() => {
    unregister = capture.register();
  });
  beforeEach(() => capture.reset());
  afterAll(async () => {
    unregister();
    await capture.shutdown();
  });

  test("a bad line, a bad zone and bad inputs stop no other schedule, and each error is one record", async () => {
    const docs = [
      { doc: flow([trigger("each day")], "Bad line"), owner: "w" },
      { doc: flow([trigger("0 6 * * *", { zone: "Mars/Base" })], "Bad zone"), owner: "w" },
      { doc: flow([trigger("0 6 * * *", { id: "map", inputs: { kind: { type: "ref", value: ["names", "absent"] } } })], "Bad map"), owner: "w", since: START },
      { doc: flow([trigger("0 6 * * *")], "Good"), owner: "w", since: START },
    ];
    const w = setup(docs);
    const ticks = w.make();
    w.state.now = START + 6 * HOUR + 30_000;
    const report = await ticks.tick();
    expect(report.accepted).toHaveLength(1);
    expect(report.problems.map((problem) => problem.trigger)).toEqual(["0", "0", "map"]);
    await ticks.tick();

    const records = (await capture.logRecords()).filter((record) => record.eventName === SCHEDULE_FAILURE_EVENT);
    expect(records).toHaveLength(3);
    const spans = (await capture.spans()).filter((span) => span.name === SCHEDULE_SPAN);
    expect(spans.map((span) => span.attributes[SCHEDULE_ATTRIBUTES.outcome])).toEqual(["error", "accepted"]);
    expect(spans[1]?.attributes).toMatchObject({ [SCHEDULE_ATTRIBUTES.due]: "2026-12-22T06:00:00.000Z", [SCHEDULE_ATTRIBUTES.run]: report.accepted[0] });
    // The record of the bad inputs is in the trace of its due time.
    expect(records[2]?.spanContext?.traceId).toBe(spans[0]?.spanContext().traceId);
    const points = (await capture.metricPoints()).filter((point) => point.name === SCHEDULE_METRICS.lateness);
    expect(points.map((point) => point.attributes)).toEqual([{ [SCHEDULE_ATTRIBUTES.outcome]: "error" }, { [SCHEDULE_ATTRIBUTES.outcome]: "accepted" }]);
  });

  test("a tick with no due time gives no signal, and a throw of a port keeps the due time", async () => {
    const w = setup([{ doc: flow([trigger("0 6 * * *")]), owner: "w", since: START }]);
    let broken = true;
    const ticks = scheduler({ cron, workflows: () => (broken ? Promise.reject(new Error("no store")) : w.state.workflows), offer: () => ({ accepted: true, run: "r" }), wall: () => w.state.now });
    w.state.now = START + 6 * HOUR;
    await expect(ticks.round()).rejects.toThrow("no store");
    expect(await capture.spans()).toHaveLength(0);
    broken = false;
    expect((await ticks.tick()).accepted).toEqual(["r"]);
  });
});
