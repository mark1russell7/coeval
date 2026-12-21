// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { checkCatalog, checkRecord, checkRecordTests, validate, type ComponentRecord, type Fixture } from "@mark1russell7/splay/catalog";
import * as builderEntry from "../builder/index.tsx";
import * as catalogEntry from "./index.tsx";
import type { CatalogLogger, Mounted } from "./index.tsx";
import { WORKFLOW_RECORDS } from "./records.ts";
import { CATALOG_ATTRIBUTES, CATALOG_METRICS, CATALOG_RENDER_SPAN } from "./telemetry.ts";

// The contract test of the records of the package. It goes over each record, and it fails when a visual part of the package
// has no record. The parts are the mount functions of the entry /builder: a new mount function there needs a record here.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The assignment is a check of the types: each record has each field of a component record.
const RECORDS: readonly ComponentRecord[] = WORKFLOW_RECORDS;

/** The visual parts of the package: the mount functions of the entry /builder, each with the id of the record that covers it. */
const PARTS: Readonly<Record<string, string>> = { mountBuilder: "workflow.builder", mountRunGraph: "workflow.run" };

/** The names of the mount functions of an entry. */
const mountsOf = (entry: object): string[] => Object.keys(entry).filter((name) => /^mount[A-Z]/.test(name)).sort();

/** This function gives the parts that have no record in `records`: the part and the id that it needs. */
function partsWithoutRecord(records: readonly ComponentRecord[], parts: Readonly<Record<string, string>>, entry: object): string[] {
  const ids = new Set(records.map((record) => record.id));
  const missing = mountsOf(entry).filter((name) => parts[name] === undefined || !ids.has(parts[name]));
  return missing.map((name) => `${name} needs the record ${parts[name] ?? "that nobody named"}`);
}

type Mount = (element: HTMLElement, input: { props?: unknown; rows?: unknown; emit?: (event: string, payload: unknown) => void; theme?: "light" | "dark"; telemetry?: unknown; logger?: CatalogLogger }) => Mounted<unknown, unknown>;

/** This function gives the mount function that a record names. */
function mountOf(record: ComponentRecord): Mount {
  const found = (catalogEntry as unknown as Record<string, unknown>)[record.module.export];
  if (typeof found !== "function") throw new Error(`The entry has no function ${record.module.export}.`);
  return found as Mount;
}

/** The count of the listeners that a mount adds and does not remove, by target and type. React keeps one `selectionchange` listener on the document for all roots, so the count leaves it out. */
function watchListeners(): { readonly open: () => string[]; readonly restore: () => void } {
  const counts = new Map<string, number>();
  const patches: (() => void)[] = [];
  const patch = (target: { addEventListener: unknown; removeEventListener: unknown }, name: string): void => {
    const add = target.addEventListener as (...args: unknown[]) => void;
    const remove = target.removeEventListener as (...args: unknown[]) => void;
    const bump = (type: unknown, by: number): void => {
      if (type === "selectionchange") return;
      const key = `${name}:${String(type)}`;
      counts.set(key, (counts.get(key) ?? 0) + by);
    };
    target.addEventListener = function (this: unknown, ...args: unknown[]) {
      bump(args[0], 1);
      return add.apply(this, args);
    };
    target.removeEventListener = function (this: unknown, ...args: unknown[]) {
      bump(args[0], -1);
      return remove.apply(this, args);
    };
    patches.push(() => {
      target.addEventListener = add;
      target.removeEventListener = remove;
    });
  };
  patch(window, "window");
  patch(document, "document");
  return { open: () => [...counts].filter(([, count]) => count > 0).map(([key]) => key), restore: () => patches.forEach((undo) => undo()) };
}

/** A media query that the test controls, with the count of its listeners. */
function fakeMedia(dark: boolean): { readonly set: (dark: boolean) => void; readonly listeners: () => number; readonly restore: () => void } {
  const listeners = new Set<() => void>();
  const query = {
    matches: dark,
    media: "(prefers-color-scheme: dark)",
    addEventListener: (_type: string, listener: () => void) => void listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => void listeners.delete(listener),
  };
  const was = window.matchMedia;
  window.matchMedia = (() => query) as unknown as typeof window.matchMedia;
  return {
    set(next) {
      query.matches = next;
      for (const listener of [...listeners]) listener();
    },
    listeners: () => listeners.size,
    restore: () => void (window.matchMedia = was),
  };
}

/**
 * This function makes `getComputedStyle` of happy-dom inherit custom properties as a browser does: a property that an element
 * does not set comes from its nearest ancestor. The answer puts the first function back.
 */
function inheritCustomProperties(): () => void {
  const first = window.getComputedStyle;
  window.getComputedStyle = ((element: Element) => ({
    getPropertyValue: (name: string): string => {
      for (let at: Element | null = element; at !== null; at = at.parentElement) {
        const value = first.call(window, at).getPropertyValue(name);
        if (value !== "") return value;
      }
      return "";
    },
  })) as unknown as typeof window.getComputedStyle;
  return () => void (window.getComputedStyle = first);
}

/** A logger that keeps each record. */
function keepingLogger(): CatalogLogger & { readonly records: { readonly message: string; readonly attributes: Readonly<Record<string, string>> }[] } {
  const records: { message: string; attributes: Readonly<Record<string, string>> }[] = [];
  return { records, warn: (message, attributes) => void records.push({ message, attributes }) };
}

const STYLE = "style[data-workflow-catalog]";

/** The mounts of a test, which the test did not destroy itself. */
const open: Mounted<unknown, unknown>[] = [];

afterEach(async () => {
  await act(async () => open.splice(0).forEach((mounted) => mounted.destroy()));
  document.body.replaceChildren();
  expect(document.head.querySelectorAll(STYLE), "Each mount of a test is destroyed, so no style element stays.").toHaveLength(0);
});

/** This function mounts a record in a new element of the body, in act, so React renders before the next line. */
async function mountIn(record: ComponentRecord, input: Parameters<Mount>[1], host: HTMLElement = document.body.appendChild(document.createElement("div"))): Promise<{ readonly host: HTMLElement; readonly mounted: Mounted<unknown, unknown> }> {
  let mounted: Mounted<unknown, unknown> | undefined;
  await act(async () => {
    mounted = mountOf(record)(host, input);
  });
  if (mounted === undefined) throw new Error("The mount gave no answer.");
  open.push(mounted);
  return { host, mounted };
}

describe("the records of the package", () => {
  it("are correct component records, and a correct catalog together", () => {
    for (const record of RECORDS) expect(checkRecord(record), record.id).toMatchObject({ tag: "ok" });
    expect(checkCatalog(RECORDS)).toMatchObject({ tag: "ok" });
    expect(new Set(RECORDS.map((record) => record.id)).size).toBe(RECORDS.length);
    expect(RECORDS.map((record) => record.order)).toEqual([...RECORDS.map((record) => record.order)].sort((a, b) => a - b));
  });

  it("hold only data: a copy through JSON is equal", () => {
    for (const record of RECORDS) expect(JSON.parse(JSON.stringify(record)), record.id).toEqual(record);
  });

  for (const record of RECORDS) {
    describe(record.id, () => {
      it("passes validate of splay with its preview, and with each fit fixture", () => {
        expect(validate(RECORDS, record.id, record.preview.props, record.preview.rows)).toEqual([]);
        record.tests.fit.forEach((fixture: Fixture, index) => expect(validate(RECORDS, record.id, fixture.props, fixture.rows), `fit ${String(index)}`).toEqual([]));
        expect(record.tests.fit.length).toBeGreaterThanOrEqual(2);
      });

      it("gives each misfit fixture a problem at the field that the fixture names", () => {
        expect(record.tests.misfit.length).toBeGreaterThanOrEqual(3);
        record.tests.misfit.forEach((misfit, index) => {
          expect(validate(RECORDS, record.id, misfit.props, misfit.rows).map((problem) => problem.pointer), `misfit ${String(index)}`).toContain(misfit.field);
        });
        expect(checkRecordTests(record)).toEqual([]);
      });

      it("names a mount function that the entry exports, at an address under /shared/", () => {
        expect(typeof (catalogEntry as unknown as Record<string, unknown>)[record.module.export]).toBe("function");
        expect(record.module.href).toMatch(/^\/shared\/workflow-github\/catalog\.js$/);
      });

      it("mounts with the preview, gives a span and the metrics for each render, and logs a wrong input", async () => {
        const capture = captureTelemetry();
        try {
          const tracer = capture.tracerProvider.getTracer("test");
          const meter = capture.meterProvider.getMeter("test");
          const logger = keepingLogger();
          const { host, mounted } = await mountIn(record, { props: record.preview.props, rows: record.preview.rows, telemetry: { tracer, meter }, logger });
          expect(host.querySelector(".wfc")).not.toBeNull();
          expect(logger.records).toEqual([]);
          await act(async () => mounted.update(record.preview.rows, { ...(record.preview.props as object) }));
          const spans = (await capture.spans()).filter((span) => span.name === CATALOG_RENDER_SPAN);
          expect(spans.map((span) => span.attributes[CATALOG_ATTRIBUTES.cause])).toEqual(["create", "props"]);
          for (const span of spans) {
            expect(span.attributes[CATALOG_ATTRIBUTES.component]).toBe(record.id);
            expect(["ready", "empty"]).toContain(span.attributes[CATALOG_ATTRIBUTES.state]);
          }
          const points = await capture.metricPoints();
          expect(new Set(points.map((point) => point.name))).toEqual(new Set([CATALOG_METRICS.renders, CATALOG_METRICS.duration]));
          // Each wrong input of the tests gives a log record, and the page goes on.
          for (const misfit of record.tests.misfit) {
            const bad = keepingLogger();
            const one = await mountIn(record, { props: misfit.props, rows: misfit.rows, logger: bad });
            expect(bad.records.length, misfit.field).toBeGreaterThan(0);
            expect(bad.records[0]?.attributes[CATALOG_ATTRIBUTES.component]).toBe(record.id);
            await act(async () => one.mounted.destroy());
          }
        } finally {
          await capture.shutdown();
        }
      });

      it("shows the data as text, with controls that a keyboard reaches", async () => {
        const { host } = await mountIn(record, { props: record.preview.props, rows: record.preview.rows });
        expect(host.querySelector("details.wfc-text > summary")).not.toBeNull();
        expect(host.querySelector("[role='group'][aria-label]")).not.toBeNull();
        expect(host.querySelectorAll("button, input, select, textarea, summary").length).toBeGreaterThan(0);
        expect(host.querySelector("[tabindex='-1']")).toBeNull();
      });

      it("removes each node, the style element and each listener on destroy, and follows the color scheme until then", async () => {
        const media = fakeMedia(false);
        const watch = watchListeners();
        try {
          const heads = document.head.childElementCount;
          const { host, mounted } = await mountIn(record, { props: record.preview.props, rows: record.preview.rows });
          const wrapper = host.querySelector<HTMLElement>(".wfc");
          expect(wrapper?.getAttribute("data-theme")).toBe("light");
          expect(wrapper?.style.getPropertyValue("--color-surface")).not.toBe("");
          expect(media.listeners()).toBe(1);
          act(() => media.set(true));
          expect(wrapper?.getAttribute("data-theme")).toBe("dark");
          expect(wrapper?.style.colorScheme).toBe("dark");
          expect(document.head.querySelectorAll(STYLE)).toHaveLength(1);
          await act(async () => mounted.destroy());
          expect(host.childNodes).toHaveLength(0);
          expect(document.head.querySelectorAll(STYLE)).toHaveLength(0);
          expect(document.head.childElementCount).toBe(heads);
          expect(media.listeners()).toBe(0);
          expect(watch.open()).toEqual([]);
          // A call after the destroy changes nothing.
          await act(async () => mounted.update(record.preview.rows, record.preview.props));
          expect(host.childNodes).toHaveLength(0);
        } finally {
          watch.restore();
          media.restore();
        }
      });

      it("keeps a color that the host gives, and follows a theme that the host names", async () => {
        const restore = inheritCustomProperties();
        try {
          const host = document.body.appendChild(document.createElement("div"));
          host.style.setProperty("--color-surface", "rgb(1, 2, 3)");
          const media = fakeMedia(false);
          try {
            await mountIn(record, { props: record.preview.props, rows: record.preview.rows, theme: "dark" }, host);
            // A given theme needs no listener of the system.
            expect(media.listeners()).toBe(0);
          } finally {
            media.restore();
          }
          const wrapper = host.querySelector<HTMLElement>(".wfc");
          expect(wrapper?.getAttribute("data-theme")).toBe("dark");
          expect(wrapper?.style.getPropertyValue("--color-surface")).toBe("");
          expect(wrapper?.style.getPropertyValue("--color-ink")).not.toBe("");
        } finally {
          restore();
        }
      });
    });
  }
});

describe("the parts of the package", () => {
  it("each mount function of the entry /builder has a record, and each mount function of this entry is named by one record", () => {
    expect(partsWithoutRecord(RECORDS, PARTS, builderEntry)).toEqual([]);
    for (const name of mountsOf(catalogEntry)) expect(RECORDS.filter((record) => record.module.export === name), name).toHaveLength(1);
    for (const record of RECORDS) expect(mountsOf(catalogEntry), record.id).toContain(record.module.export);
  });

  it("the gate finds a part that has no record: a catalog without the builder or without the run view fails", () => {
    expect(partsWithoutRecord(RECORDS.slice(1), PARTS, builderEntry)).toEqual(["mountBuilder needs the record workflow.builder"]);
    expect(partsWithoutRecord(RECORDS.slice(0, 1), PARTS, builderEntry)).toEqual(["mountRunGraph needs the record workflow.run"]);
    expect(partsWithoutRecord(RECORDS, { mountBuilder: "workflow.builder" }, builderEntry)).toEqual(["mountRunGraph needs the record that nobody named"]);
  });
});

