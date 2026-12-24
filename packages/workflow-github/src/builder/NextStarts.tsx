import { useMemo, type JSX } from "react";
import { dayText } from "@mark1russell7/algebra/clock";
import { nextFire, parseCron } from "@mark1russell7/algebra/cron";
import { SCHEDULE_ZONE, nextFires, type NextFires } from "@mark1russell7/workflow";

/** The count of the times that the builder shows below a cron line. */
const SHOWN = 3;

/** The port of the next fire times. `nextFires` of `@mark1russell7/workflow` with a cron home has this shape. */
export type NextFiresPort = (cron: string, zone: string | undefined, after: number, count: number) => NextFires;

/** The port with the cron home. The builder uses it when the host gives none (D390). */
export const homeNextFires: NextFiresPort = (cron, zone, after, count) => nextFires({ parseCron, nextFire }, cron, zone, after, count);

/**
 * This component shows the next times of a schedule in its own zone, or the reason that it has none. A person thus sees
 * an incorrect line during the edit, not after a start that did not occur.
 */
export function NextStarts({ cron, zone, port }: { readonly cron: string; readonly zone: string | undefined; readonly port: NextFiresPort }): JSX.Element | null {
  const place = zone === undefined || zone.trim() === "" ? SCHEDULE_ZONE : zone.trim();
  const next = useMemo((): NextFires => {
    try {
      return port(cron, place, Date.now(), SHOWN);
    } catch {
      return { ok: false, why: "The host cannot read this cron line." };
    }
  }, [cron, place, port]);
  if (cron.trim() === "") return null;
  if (!next.ok) {
    return (
      <p className="wfb-note wfb-next" data-ok="false" role="status">
        This schedule starts no run. {next.why}
      </p>
    );
  }
  return (
    <p className="wfb-note wfb-next" data-ok="true" role="status">
      The next starts in {place}:{" "}
      {next.times.map((time, index) => (
        <time key={time} dateTime={new Date(time).toISOString()}>
          {index === 0 ? "" : " · "}
          {dayText(time, { zone: place, weekday: true, year: true, clock: true })}
        </time>
      ))}
    </p>
  );
}
