// The schedules of a workflow with the cron functions of a host.
import { describe, expect, it } from "vitest";
import { type CronHome, nextFires, schedulesOf } from "./index.ts";

/** A home that reads `every <minutes>`. The rules of a true cron line are the subject of its home. */
const home: CronHome<number> = {
  parseCron: (text) => {
    const every = /^every (\d+)$/.exec(text)?.[1];
    return every === undefined ? { ok: false, why: `${JSON.stringify(text)} is not a line.` } : { ok: true, cron: Number(every) * 60_000 };
  },
  nextFire: (every, after) => (every === 0 ? undefined : (Math.floor(after / every) + 1) * every),
};
const schedule = (value: Record<string, unknown>) => ({ type: ["trigger", "schedule"], value });

describe("nextFires", () => {
  it("gives the next times after an instant, in order", () => {
    expect(nextFires(home, "every 10", undefined, 0, 3)).toEqual({ ok: true, times: [600_000, 1_200_000, 1_800_000] });
  });
  it("gives the reason of a bad line, a bad zone and a line with no date", () => {
    expect(nextFires(home, "each day", "", 0, 3)).toEqual({ ok: false, why: '"each day" is not a line.' });
    expect(nextFires(home, "every 10", "Mars/Base", 0, 3)).toEqual({ ok: false, why: 'The time zone "Mars/Base" is not known. Use an IANA name, for example Europe/Zurich.' });
    expect(nextFires(home, "every 0", "UTC", 0, 3)).toEqual({ ok: false, why: "No date matches this cron line." });
  });
  it("ends when a home gives no later time", () => {
    expect(nextFires({ ...home, nextFire: () => 5 }, "every 10", "UTC", 0, 100)).toEqual({ ok: true, times: [5] });
  });
});

describe("schedulesOf", () => {
  it("gives the good schedules with their zones, and the reason of each bad one", () => {
    const doc = {
      type: "workflow",
      value: { triggers: [{ type: ["trigger", "manual"], value: {} }, schedule({ id: "fast", cron: "every 5", zone: " Europe/Zurich " }), schedule({ cron: "bad" }), schedule({ cron: "every 5", zone: "Mars/Base" }), schedule({}), schedule({ cron: "every 9", zone: "" })] },
    };
    const { schedules, problems } = schedulesOf(doc, home);
    expect(schedules.map((one) => [one.trigger.id, one.text, one.zone, one.cron])).toEqual([
      ["fast", "every 5", "Europe/Zurich", 300_000],
      ["5", "every 9", "UTC", 540_000],
    ]);
    expect(problems.map((one) => [one.trigger.id, one.why])).toEqual([
      ["2", '"bad" is not a line.'],
      ["3", 'The time zone "Mars/Base" is not known.'],
      ["4", "The schedule has no cron line."],
    ]);
    expect(schedulesOf("text", home)).toEqual({ schedules: [], problems: [] });
  });
});
