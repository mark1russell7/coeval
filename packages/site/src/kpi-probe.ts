/**
 * The probe of the Status page. The site check of the Pages workflow starts it in a browser at each width, before the
 * deploy. A failed check stops the deploy.
 *
 * The probe reads the file `kpi.json` of the built site, as a reader outside the site reads it. The check fails when the
 * site serves no file. It also fails on a file with no measure, or on a file or a measure with no valid time. The Status
 * page also shows the date of the data and a row for each measure.
 *
 * The site check reads this TypeScript file directly. It removes the types and the `export` line, and it starts the
 * result as the body of an async function. Thus the probe imports nothing, and it has its own small helpers.
 */

// The site check gives these helpers to the probe.
declare const check: (name: string, ok: unknown, detail?: unknown) => boolean;
declare const $: (selector: string) => Element | null;
declare const $$: (selector: string) => Element[];

/** An ISO time in UTC, as the writer of `@mark1russell7/site-pages` gives it. */
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/u;

/** The time of the check. A time of data after it is not valid. */
const checkedAt = Date.now();

/** The fields of the file and of a measure that the probe reads. Each field can have a wrong type. */
interface Fields {
  readonly format?: unknown;
  readonly at?: unknown;
  readonly measures?: unknown;
  readonly id?: unknown;
  readonly value?: unknown;
}

/** This function tells if a value is a JSON object. */
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

/** This function tells if a value is an ISO time in UTC that is not after the check. */
const isDataTime = (value: unknown): value is string => typeof value === "string" && ISO_UTC.test(value) && Date.parse(value) <= checkedAt;

// The site home is the path of this page without `status/`. The file is at the root of the site.
const home = location.pathname.replace(/status\/?$/u, "");
const response = await fetch(`${home}kpi.json`, { cache: "no-store" });
check("the site serves kpi.json", response.ok, response.status);
const file: unknown = response.ok ? await response.json().catch(() => undefined) : undefined;
const kpi: Fields = isObject(file) ? file : {};
const measures: unknown[] = Array.isArray(kpi.measures) ? kpi.measures : [];

check("kpi.json has the format kpi/1", kpi.format === "kpi/1", kpi.format);
check("kpi.json has the time of its data", isDataTime(kpi.at), kpi.at);
check("kpi.json has measures", measures.length > 0, measures.length);
check(
  "each measure has an id and a finite value",
  measures.every((measure) => isObject(measure) && typeof measure.id === "string" && measure.id !== "" && typeof measure.value === "number" && Number.isFinite(measure.value)),
  measures,
);
// A measure without its own time has the time of the file.
const untimed = measures.filter((measure) => !isObject(measure) || !(measure.at === undefined ? isDataTime(kpi.at) : isDataTime(measure.at)));
check("each measure has a time", measures.length > 0 && untimed.length === 0, untimed);

check("the Status page shows the date of the data", $("time[data-sp-data-date]")?.getAttribute("datetime") === kpi.at, $("time[data-sp-data-date]")?.getAttribute("datetime"));
const rows = $$('section[aria-labelledby="measures"] table tbody tr').length;
check("the Status page shows each measure", measures.length > 0 && rows === measures.length, rows);

export {};
