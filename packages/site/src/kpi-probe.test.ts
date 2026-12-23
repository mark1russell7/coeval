import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { describe, expect, it } from "vitest";

/** One check of the probe, as the site check records it. */
interface ProbeCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: unknown;
}

/** The Status page that the stub gives to the probe: the date of the data and the count of the rows of the measures. */
interface StatusPage {
  readonly dataDate: string | null;
  readonly rows: number;
}

/** A served file: the HTTP status and the body. */
interface Served {
  readonly status: number;
  readonly body: string;
}

const NOW = Date.parse("2026-12-19T12:00:00Z");

const GOOD = {
  format: "kpi/1",
  project: "coeval",
  at: "2026-12-18T10:00:00.000Z",
  commit: "0".repeat(40),
  measures: [
    { id: "roadmap-open", value: 23, unit: "rows" },
    { id: "lean-gaps", value: 0, unit: "places", at: "2026-12-17T09:00:00.000Z" },
  ],
};

const served = (file: unknown): Served => ({ status: 200, body: JSON.stringify(file) });
const page = (file: { at?: unknown; measures?: unknown }): StatusPage => ({
  dataDate: typeof file.at === "string" ? file.at : null,
  rows: Array.isArray(file.measures) ? file.measures.length : 0,
});

/**
 * This function starts the probe as the site check starts it. The probe loses its types and its `export` line, and it is the
 * body of an async function. The stubs give the served file, the Status page and the clock.
 */
async function runProbe(file: Served, status: StatusPage, path = "/coeval/status/"): Promise<{ checks: ProbeCheck[]; urls: string[] }> {
  const source = readFileSync(new URL("./kpi-probe.ts", import.meta.url), "utf8");
  const code = stripTypeScriptTypes(source, { mode: "strip" }).replace(/^export \{\s*\};?[ \t]*$/mu, "");
  const checks: ProbeCheck[] = [];
  const urls: string[] = [];
  const check = (name: string, ok: unknown, detail?: unknown): boolean => {
    checks.push({ name, ok: Boolean(ok), detail });
    return Boolean(ok);
  };
  const $ = (selector: string): { getAttribute: (name: string) => string | null } | null =>
    selector.includes("data-sp-data-date") && status.dataDate !== null ? { getAttribute: (name) => (name === "datetime" ? status.dataDate : null) } : null;
  const $$ = (selector: string): unknown[] => (selector.includes("measures") ? Array.from({ length: status.rows }, () => ({})) : []);
  const fetchStub = async (url: string): Promise<Response> => {
    urls.push(url);
    return new Response(file.body, { status: file.status });
  };
  const DateStub = class extends Date {
    static override now(): number {
      return NOW;
    }
  };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...values: unknown[]) => Promise<void>;
  const probe = new AsyncFunction("check", "$", "$$", "fetch", "location", "Date", code);
  await probe(check, $, $$, fetchStub, { pathname: path }, DateStub);
  return { checks, urls };
}

const failed = (checks: readonly ProbeCheck[]): string[] => checks.filter((each) => !each.ok).map((each) => each.name);

describe("the probe of kpi.json", () => {
  it("passes a served file with measures and times, and a Status page that shows them", async () => {
    const { checks, urls } = await runProbe(served(GOOD), page(GOOD));
    expect(failed(checks)).toEqual([]);
    expect(checks.length).toBeGreaterThanOrEqual(7);
    expect(urls).toEqual(["/coeval/kpi.json"]);
  });

  it("reads the file at the root of a site with no base", async () => {
    const { urls } = await runProbe(served(GOOD), page(GOOD), "/status/");
    expect(urls).toEqual(["/kpi.json"]);
  });

  it("fails when the site serves no kpi.json", async () => {
    const { checks } = await runProbe({ status: 404, body: "Not found" }, { dataDate: null, rows: 0 });
    expect(failed(checks)).toContain("the site serves kpi.json");
    expect(failed(checks)).toContain("kpi.json has measures");
  });

  it("fails when the file is not JSON or has another format", async () => {
    expect(failed((await runProbe({ status: 200, body: "<html>" }, page(GOOD))).checks)).toContain("kpi.json has the format kpi/1");
    const other = { ...GOOD, format: "kpi/0" };
    expect(failed((await runProbe(served(other), page(other))).checks)).toEqual(["kpi.json has the format kpi/1"]);
  });

  it("fails when the file has no measure", async () => {
    const empty = { ...GOOD, measures: [] };
    expect(failed((await runProbe(served(empty), page(empty))).checks)).toContain("kpi.json has measures");
    const none = { ...GOOD, measures: undefined };
    expect(failed((await runProbe(served(none), page(none))).checks)).toContain("kpi.json has measures");
  });

  it("fails when the file has no time of its data", async () => {
    const { at: _at, ...noTime } = GOOD;
    const result = failed((await runProbe(served(noTime), page(noTime))).checks);
    expect(result).toContain("kpi.json has the time of its data");
    expect(result).toContain("each measure has a time");
  });

  it("fails on a time that is not an ISO time in UTC, or a time after the check", async () => {
    for (const at of ["yesterday", "2026-12-18", "2026-12-18T10:00:00+02:00", "2026-12-20T00:00:00Z"]) {
      const file = { ...GOOD, at };
      expect(failed((await runProbe(served(file), page(file))).checks), at).toContain("kpi.json has the time of its data");
    }
  });

  it("fails on a measure with a bad time of its own, or with no finite value", async () => {
    const badTime = { ...GOOD, measures: [{ id: "a", value: 1, at: "soon" }] };
    expect(failed((await runProbe(served(badTime), page(badTime))).checks)).toEqual(["each measure has a time"]);
    const noValue = { ...GOOD, measures: [{ id: "a", value: "1" }, { id: "", value: 2 }] };
    expect(failed((await runProbe(served(noValue), page(noValue))).checks)).toEqual(["each measure has an id and a finite value"]);
  });

  it("fails when the Status page does not show the date of the data or each measure", async () => {
    expect(failed((await runProbe(served(GOOD), { dataDate: null, rows: 2 })).checks)).toEqual(["the Status page shows the date of the data"]);
    expect(failed((await runProbe(served(GOOD), { dataDate: GOOD.at, rows: 1 })).checks)).toEqual(["the Status page shows each measure"]);
  });
});
