// Two hosts of one store: the two schedule, start and recover runs. A host that stops at any append leaves its run to the other one.
import { fakeClock } from "@mark1russell7/algebra/clock";
import type { CronHome } from "@mark1russell7/workflow";
import { describe, expect, test } from "vitest";
import { RunHeld, memoryStore, workflowRunner, type RunStore } from "./index.ts";
import { runQueue, scheduler } from "./service.ts";

const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 22);
const LEASE = 60_000;

/** A cron home that fires at each full hour. */
const hourly: CronHome<number> = { parseCron: () => ({ ok: true, cron: 60 * MINUTE }), nextFire: (every, after) => (Math.floor(after / every) + 1) * every };

const step = (id: string) => ({ type: "step", value: { id, do: { type: ["procedure", "work", id], value: {} } } });
const DOC = {
  type: "workflow",
  value: {
    name: "Report",
    workspace: "w",
    triggers: [{ type: ["trigger", "schedule"], value: { cron: "0 * * * *" } }],
    jobs: { make: { type: "job", value: { steps: [step("read"), step("write")] } }, tell: { type: "job", value: { needs: ["make"], steps: [step("send")] } } },
  },
};

/** What the two hosts share: the store, the clock and the calls that arrived. */
function shared() {
  return { store: memoryStore(), clock: fakeClock(START), calls: [] as string[] };
}

/** One host: a runner, a queue, a scheduler and a recovery. After `limit` appends, nothing of it does a thing, as after a kill. */
function hostOf(world: ReturnType<typeof shared>, holder: string, limit = Infinity) {
  const state = { appends: 0, dead: limit <= 0 };
  const never = (): Promise<never> => new Promise<never>(() => undefined);
  const store: RunStore = {
    append: async (run, seq, entry) => {
      if (state.dead) return never();
      await world.store.append(run, seq, entry);
      state.appends += 1;
      if (state.appends >= limit) {
        state.dead = true;
        return never();
      }
    },
    read: async (run) => (state.dead ? never() : world.store.read(run)),
    open: async () => (state.dead ? never() : (world.store.open?.() ?? [])),
    starts: async (owner, since) => (state.dead ? never() : (world.store.starts?.(owner, since) ?? [])),
  };
  const runner = workflowRunner({
    store,
    holder,
    clock: {
      ...world.clock,
      now: () => world.clock.now(),
      after: (ms, fire) =>
        world.clock.after(ms, () => {
          if (!state.dead) fire();
        }),
    },
    wall: () => world.clock.now(),
    limits: { lease: LEASE },
    procedures: { "work.read": { idempotent: true }, "work.write": { idempotent: true }, "work.send": { idempotent: true } },
    access: () => ({ ok: true, why: "open" }),
    redact: (value) => value,
    call: async (request) => {
      if (state.dead) return never();
      world.calls.push(request.key);
      return { done: true };
    },
  });
  const queue = runQueue(runner, 10);
  const schedules = scheduler({ cron: hourly, workflows: () => [{ doc: DOC, owner: "w", since: START }], offer: queue.offer, wall: () => world.clock.now() });
  /** One round of the host: the due times, the queue and the open runs of the other host. A stopped host does nothing. */
  const round = async (): Promise<void> => {
    if (state.dead) return;
    await schedules.tick();
    while (queue.size() > 0) {
      await queue.next().catch((error: unknown) => {
        // The other host has the run. Its lease ends or its run ends, thus this host leaves it.
        if (!(error instanceof RunHeld)) throw error;
      });
    }
    await runner.recover();
  };
  return { round, state };
}

/** This function lets the two hosts work for some minutes. A round of a host that stops never ends, thus nothing waits for it. */
async function work(world: ReturnType<typeof shared>, hosts: readonly ReturnType<typeof hostOf>[], minutes: number): Promise<void> {
  for (let minute = 0; minute < minutes; minute += 1) {
    await world.clock.advance(MINUTE);
    for (const host of hosts) {
      const round = host.round();
      let ended = false;
      const done = round.finally(() => {
        ended = true;
      });
      // The round of a live host ends with no timer, because each call answers at once.
      for (let turn = 0; turn < 2000 && !ended && !host.state.dead; turn += 1) await Promise.resolve();
      if (!host.state.dead) await done;
    }
  }
}

describe("two hosts of one store", () => {
  test("two live hosts start one run for each due time, and each call arrives one time", async () => {
    const world = shared();
    await work(world, [hostOf(world, "one"), hostOf(world, "two")], 125);
    expect(world.store.runs()).toHaveLength(2);
    expect(world.calls).toHaveLength(6);
    expect(new Set(world.calls).size).toBe(6);
  });

  test("a host that stops at each append of its run leaves it to the other host, and the run ends one time", async () => {
    const whole = shared();
    const only = hostOf(whole, "one");
    await work(whole, [only], 61);
    const appends = only.state.appends;
    expect(appends).toBeGreaterThan(5);
    for (let limit = 1; limit <= appends; limit += 1) {
      const world = shared();
      await work(world, [hostOf(world, "one", limit), hostOf(world, "two")], 65);
      const runs = world.store.runs();
      expect(runs, `limit ${String(limit)}`).toHaveLength(1);
      const entries = await world.store.read(runs[0] ?? "");
      expect(entries.filter((entry) => entry.type === "end"), `limit ${String(limit)}`).toMatchObject([{ status: "succeeded" }]);
      // An effect with no recorded end goes again with its key, thus the procedure sees at most one repeat.
      expect(new Set(world.calls).size, `limit ${String(limit)}`).toBe(3);
      expect(world.calls.length, `limit ${String(limit)}`).toBeLessThanOrEqual(4);
    }
  });
});
