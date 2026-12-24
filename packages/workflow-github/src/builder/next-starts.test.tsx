// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newGeneralWorkflow } from "@mark1russell7/workflow";
import { type WorkflowBuilderProps, mountBuilder } from "./index.tsx";
import { SAMPLE_CATALOG } from "./catalog.ts";

// A schedule shows its next starts below the cron line, or the reason that it starts no run.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.replaceChildren();
});

/** A workflow with one schedule of this cron line and zone. */
const withSchedule = (cron: string, zone?: string): unknown => {
  const doc = structuredClone(newGeneralWorkflow(SAMPLE_CATALOG)) as { value: { triggers: unknown[] } };
  doc.value.triggers = [{ type: ["trigger", "schedule"], value: { cron, ...(zone === undefined ? {} : { zone }) } }];
  return doc;
};

/** This function mounts the builder and gives the text of the next starts, or `undefined`. */
async function shown(props: WorkflowBuilderProps): Promise<string | undefined> {
  const element = document.createElement("div");
  document.body.append(element);
  await act(async () => {
    mountBuilder(element, props, { styles: false });
  });
  return element.querySelector(".wfb-next")?.textContent ?? undefined;
}

describe("the next starts of a schedule", () => {
  it("shows the times in the zone of the schedule", async () => {
    const nextFires = vi.fn(() => ({ ok: true as const, times: [Date.UTC(2026, 11, 28, 5), Date.UTC(2027, 0, 4, 5)] }));
    const text = await shown({ doc: withSchedule("0 6 * * 1", "Europe/Zurich"), nextFires });
    expect(text).toBe("The next starts in Europe/Zurich: Mon, Dec 28, 2026, 6:00 AM · Mon, Jan 4, 2027, 6:00 AM");
    expect(nextFires).toHaveBeenCalledWith("0 6 * * 1", "Europe/Zurich", expect.any(Number), 3);
  });
  it("shows the reason of a line that the home refuses, and of a port that throws", async () => {
    expect(await shown({ doc: withSchedule("0 25 * * *"), nextFires: () => ({ ok: false, why: "The hour 25 is not in the range 0 to 23." }) })).toBe(
      "This schedule starts no run. The hour 25 is not in the range 0 to 23.",
    );
    document.body.replaceChildren();
    const broken = (): never => {
      throw new Error("no home");
    };
    expect(await shown({ doc: withSchedule("0 6 * * *"), nextFires: broken })).toBe("This schedule starts no run. The host cannot read this cron line.");
  });
  it("reads the line with the cron home when the host gives no port", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 9, 24, 12));
    try {
      // Zurich shows the hour from 2 to 3 two times on October 25. The schedule starts one time on that day.
      expect(await shown({ doc: withSchedule("30 2 * * *", "Europe/Zurich") })).toBe(
        "The next starts in Europe/Zurich: Sun, Oct 25, 2026, 2:30 AM · Mon, Oct 26, 2026, 2:30 AM · Tue, Oct 27, 2026, 2:30 AM",
      );
      document.body.replaceChildren();
      expect(await shown({ doc: withSchedule("0 25 * * *") })).toMatch(/^This schedule starts no run\. .+/);
    } finally {
      vi.restoreAllMocks();
    }
  });
  it("shows nothing for an empty line", async () => {
    expect(await shown({ doc: withSchedule(""), nextFires: () => ({ ok: true, times: [0] }) })).toBeUndefined();
  });
});
