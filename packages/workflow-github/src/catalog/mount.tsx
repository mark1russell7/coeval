import { Component, useLayoutEffect, useMemo, useState, type JSX, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { isRecord } from "@mark1russell7/coeval";
import builderCss from "../builder/builder.css?inline";
import RunGraphView from "../builder/RunGraphView.tsx";
import WorkflowBuilder from "../builder/WorkflowBuilder.tsx";
import type { BuilderEdit, BuilderTracer } from "../builder/store.ts";
import { PALETTE, type Theme } from "./palette.ts";
import { PROCEDURE_KEY } from "./records.ts";
import { CATALOG_FAULT_MESSAGE, CATALOG_ROW_MESSAGE, logWarning, renderTelemetry, type CatalogLogger, type CatalogTelemetry, type CatalogTracer, type Render, type RenderCause, type RenderState } from "./telemetry.ts";
import { type ProcedureItem, type RunRow, isRunEntry, isWorkflowDoc, manifestOfProcedures, outlineOfWorkflow, runRows, stepCount } from "./text.ts";
import type { RunEntry } from "@mark1russell7/workflow-runner";

/** The input of a mount. It has the props and the rows of a block, the function that gets the events, and the ports of the page. */
export interface MountInput<Props, Rows> {
  /** The props of the block. `CATALOG` records have their JSON Schema. A wrong prop gives a log record and the default. */
  readonly props?: Props | null | undefined;
  /** The rows: data of the shape `table` after its check. A wrong row gives a log record and a message in place of the view. */
  readonly rows?: Rows | null | undefined;
  /** This function gets each event of the component. */
  readonly emit?: ((event: string, payload: unknown) => void) | undefined;
  /** The theme. Without it, the component follows the property `color-scheme` of the system and changes with it. */
  readonly theme?: Theme | undefined;
  /** The tracer and the meter of the page, for the span and the metrics of each render. Without them, a render records nothing. */
  readonly telemetry?: CatalogTelemetry | undefined;
  /** The logger of the page for the warnings about a row that the component cannot draw. Without it, the warnings go nowhere. */
  readonly logger?: CatalogLogger | undefined;
}

/** A component that a host put in its page. */
export interface Mounted<Props, Rows> {
  /** This function shows new rows and new props. A prop that the new props do not have gets its default again. */
  update(rows: Rows | null | undefined, props?: Props | null): void;
  /** This function removes the component: its nodes, its style sheet and each listener. */
  destroy(): void;
}

/** The rows of the builder: the table shape with one workflow document. */
export interface BuilderRows {
  readonly rows: readonly unknown[];
}

/** The props of the builder. `WORKFLOW_BUILDER_RECORD` has their JSON Schema. */
export interface BuilderProps {
  readonly label?: string | undefined;
  /** The procedures that a step can call. */
  readonly procedures?: readonly ProcedureItem[] | undefined;
  readonly workspace?: string | undefined;
  readonly view?: "simple" | "full" | undefined;
}

/** The rows of the run view: the table shape with the entries of one run record. */
export interface RunRows {
  readonly rows: readonly unknown[];
}

/** The props of the run view. `WORKFLOW_RUN_RECORD` has their JSON Schema. */
export interface RunProps {
  readonly label?: string | undefined;
}

/** The payload of the event `edit`: the typed change and the new document. */
export type EditPayload = BuilderEdit;

/** The css of the parts that this entry adds: the text of the data and the message of a fault. It has no color value. */
export const CATALOG_CSS = `
.wfc { max-width: 100%; min-width: 0; color: var(--color-ink); }
.wfc-text { margin-block: 0.5rem; padding: 0.5rem 0.75rem; border: 1px solid var(--color-rule); border-radius: 6px; background: var(--color-surface); color: var(--color-ink); font-size: 0.9375rem; }
.wfc-text > summary { cursor: pointer; padding-block: 0.25rem; }
.wfc-text > summary:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.wfc-text ul { margin: 0.5rem 0 0; padding-left: 1.25rem; }
.wfc-text li { white-space: pre-wrap; overflow-wrap: anywhere; }
.wfc-table { display: block; max-width: 100%; margin-top: 0.5rem; overflow-x: auto; border-collapse: collapse; }
.wfc-table caption { text-align: left; color: var(--color-ink-secondary); padding-bottom: 0.25rem; }
.wfc-table th, .wfc-table td { padding: 0.25rem 0.75rem 0.25rem 0; border-bottom: 1px solid var(--color-rule); text-align: left; white-space: nowrap; }
.wfc-fault { margin: 0.5rem 0; padding: 0.5rem 0.75rem; border: 1px solid var(--color-ink-muted); border-radius: 6px; background: var(--color-ink-muted); color: var(--color-surface); }
`;

/** The attribute that marks the style element of this entry. */
const STYLE_MARK = "data-workflow-catalog";

/** The style elements of the roots of the pages, each with the count of the mounts that use it. */
const sheets = new WeakMap<Node, { readonly style: HTMLStyleElement; count: number }>();

/**
 * This function adds the style sheet to the root of the element: the head of the document, or a shadow root. Two mounts in
 * one root share one element. The answer removes the element when its last mount goes.
 */
function addStyles(element: Element): () => void {
  const root = element.getRootNode();
  const parent: Node = root instanceof ShadowRoot ? root : element.ownerDocument.head;
  let sheet = sheets.get(parent);
  // A style element that a page removed by hand is added again.
  if (sheet !== undefined && !sheet.style.isConnected) {
    sheets.delete(parent);
    sheet = undefined;
  }
  if (sheet === undefined) {
    const style = element.ownerDocument.createElement("style");
    style.setAttribute(STYLE_MARK, "");
    style.textContent = builderCss + CATALOG_CSS;
    (parent as ParentNode).prepend(style);
    sheet = { style, count: 0 };
    sheets.set(parent, sheet);
  }
  sheet.count += 1;
  const mine = sheet;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    mine.count -= 1;
    if (mine.count === 0) {
      mine.style.remove();
      sheets.delete(parent);
    }
  };
}

/** The media query of the dark theme of the system. */
const DARK = "(prefers-color-scheme: dark)";

/**
 * This function sets the theme of the wrapper. It sets `color-scheme` and, for each color that the host gives no value, the
 * default of the theme. Without a given theme, the wrapper follows the system. The answer removes the listener and the values.
 */
function followTheme(wrapper: HTMLElement, given: Theme | undefined): () => void {
  const win = wrapper.ownerDocument.defaultView;
  const query = win !== null && given === undefined && typeof win.matchMedia === "function" ? win.matchMedia(DARK) : undefined;
  const set = new Set<string>();
  const apply = (): void => {
    const theme: Theme = given ?? (query?.matches === true ? "dark" : "light");
    for (const name of set) wrapper.style.removeProperty(name);
    set.clear();
    wrapper.setAttribute("data-theme", theme);
    wrapper.style.colorScheme = theme;
    for (const [name, value] of Object.entries(PALETTE[theme])) {
      if (win === null || win.getComputedStyle(wrapper).getPropertyValue(name).trim() === "") {
        wrapper.style.setProperty(name, value);
        set.add(name);
      }
    }
  };
  apply();
  query?.addEventListener("change", apply);
  return () => {
    query?.removeEventListener("change", apply);
    for (const name of set) wrapper.style.removeProperty(name);
    set.clear();
    wrapper.style.removeProperty("color-scheme");
    wrapper.removeAttribute("data-theme");
  };
}

/** The error boundary of a component: a view that throws gives a message, and the page goes on. */
class Boundary extends Component<{ readonly onFault: (error: unknown) => void; readonly children?: ReactNode }, { readonly fault: boolean }> {
  override state = { fault: false };
  static getDerivedStateFromError(): { readonly fault: boolean } {
    return { fault: true };
  }
  override componentDidCatch(error: unknown): void {
    this.props.onFault(error);
  }
  override render(): ReactNode {
    return this.state.fault ? <p className="wfc-fault" role="alert">This view could not draw its data. The page goes on, and the error is in the log.</p> : this.props.children;
  }
}

/** This component starts `onCommit` after each commit of its parent. This is the end of the render that the span measures. */
function Committed({ onCommit }: { readonly onCommit: () => void }): null {
  useLayoutEffect(() => {
    onCommit();
  });
  return null;
}

/** The text of the data of a workflow, for a person who does not see the builder. */
function Outline({ doc }: { readonly doc: unknown }): JSX.Element {
  const lines = useMemo(() => (doc === undefined ? ["A new workflow. It has no change yet."] : outlineOfWorkflow(doc)), [doc]);
  return (
    <details className="wfc-text">
      <summary>The workflow as text</summary>
      <ul>
        {lines.map((line, index) => (
          <li key={index}>{line}</li>
        ))}
      </ul>
    </details>
  );
}

/** The table of a run, for a person who does not see the graph. */
function RunTable({ entries }: { readonly entries: readonly RunEntry[] }): JSX.Element {
  const rows = useMemo<readonly RunRow[]>(() => runRows(entries), [entries]);
  return (
    <details className="wfc-text">
      <summary>The run as a table</summary>
      {rows.length === 0 ? (
        <p>The record has no job yet.</p>
      ) : (
        <table className="wfc-table">
          <caption>{`${String(rows.length)} rows: each job, then its steps`}</caption>
          <thead>
            <tr>
              <th scope="col">Part</th>
              <th scope="col">Name</th>
              <th scope="col">State</th>
              <th scope="col">Status</th>
              <th scope="col">From</th>
              <th scope="col">Time</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                <td>{row.kind === "job" ? "Job" : `Step of ${row.job}`}</td>
                <th scope="row">{row.name}</th>
                <td>{row.state}</td>
                <td>{row.status}</td>
                <td>{row.started}</td>
                <td>{row.duration}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </details>
  );
}

/** The parts of the builder: the builder with the first document, and the text of the document after each edit. */
function BuilderPart({ first, props, manifest, tracer, onEdit }: { readonly first: unknown; readonly props: BuilderProps; readonly manifest: unknown; readonly tracer: BuilderTracer | undefined; readonly onEdit: (edit: BuilderEdit) => void }): JSX.Element {
  const [doc, setDoc] = useState(first);
  return (
    <>
      <WorkflowBuilder
        doc={first}
        manifest={manifest}
        {...(props.workspace === undefined ? {} : { workspace: props.workspace })}
        {...(props.view === undefined ? {} : { view: props.view })}
        {...(tracer === undefined ? {} : { tracer })}
        onEdit={(edit) => {
          setDoc(edit.doc);
          onEdit(edit);
        }}
      />
      <Outline doc={doc} />
    </>
  );
}

/** What one draw gives: the view, and the facts for the span. */
interface Draw {
  readonly view: ReactNode;
  readonly state: RenderState;
  readonly marks: number;
}

/** The tools that the code of a component gets from `mountView`. */
interface Tools {
  /** This function gives a log record about a part of the input. The same record in a row gives no second record. */
  readonly report: (part: string, reason: string) => void;
  /** This function gives an event to the host. A host that throws does not stop the component. */
  readonly emit: (event: string, payload: unknown) => void;
  /** This function ends the list of the reports of one draw, so a part that is right again can report again later. */
  readonly settle: () => void;
  readonly tracer: CatalogTracer | undefined;
}

/** This function adapts the tracer of the page to the tracer port of the builder, so each edit has a span. */
function builderTracer(tracer: CatalogTracer | undefined): BuilderTracer | undefined {
  if (tracer === undefined) return undefined;
  return {
    startSpan(name, options) {
      const span = tracer.startSpan(name, options?.attributes === undefined ? {} : { attributes: options.attributes });
      return {
        setAttribute: (key, value) => span.setAttributes({ [key]: value }),
        setStatus: (status) => span.setStatus(status),
        end: () => span.end(),
      };
    },
  };
}

/**
 * This function puts a component in an element. It makes the wrapper, the style sheet, the theme, the error boundary, and the
 * span and the metrics of each render. `makeDraw` gives the function that turns the rows and the props into a view.
 */
function mountView<Props, Rows>(element: HTMLElement, id: string, label: string, input: MountInput<Props, Rows>, makeDraw: (tools: Tools) => (rows: Rows | null | undefined, props: Props | null | undefined) => Draw): Mounted<Props, Rows> {
  const document = element.ownerDocument;
  const wrapper = document.createElement("div");
  wrapper.className = "wfc";
  wrapper.setAttribute("role", "group");
  wrapper.setAttribute("aria-label", label);
  element.append(wrapper);
  const release = addStyles(element);
  const stopTheme = followTheme(wrapper, input.theme);
  const root = createRoot(wrapper);
  const start = renderTelemetry(id, input.telemetry);
  const { logger } = input;
  let alive = true;
  let rows = input.rows;
  let props = input.props;
  let reported = new Set<string>();
  let seen = new Set<string>();
  let generation = 0;
  let faults = 0;
  let pending: { readonly generation: number; readonly render: Render; readonly state: RenderState; readonly marks: number } | undefined;
  const tools: Tools = {
    tracer: input.telemetry?.tracer,
    report(part, reason) {
      seen.add(`${part}\u0000${reason}`);
      if (reported.has(`${part}\u0000${reason}`)) return;
      logWarning(logger, id, CATALOG_ROW_MESSAGE, part, reason);
    },
    settle() {
      reported = seen;
      seen = new Set();
    },
    emit(event, payload) {
      try {
        input.emit?.(event, payload);
      } catch (error) {
        logWarning(logger, id, CATALOG_FAULT_MESSAGE, `emit ${event}`, error instanceof Error ? error.message : String(error));
      }
    },
  };
  const draw = makeDraw(tools);
  const ended = (at: number, how: (render: Render) => void): void => {
    if (pending?.generation !== at) return;
    const { render } = pending;
    pending = undefined;
    how(render);
  };
  const paint = (cause: RenderCause): void => {
    if (!alive) return;
    // A render that no commit reached is over: the next render replaces it.
    if (pending !== undefined) {
      const { render, marks } = pending;
      pending = undefined;
      render.end({ state: "superseded", marks });
    }
    const render = start(cause);
    const at = ++generation;
    let drawn: Draw;
    try {
      drawn = draw(rows, props);
    } catch (error) {
      logWarning(logger, id, CATALOG_FAULT_MESSAGE, "draw", error instanceof Error ? error.message : String(error));
      render.fail(error);
      faults += 1;
      root.render(<p className="wfc-fault" role="alert">This view could not read its data.</p>);
      return;
    }
    pending = { generation: at, render, state: drawn.state, marks: drawn.marks };
    root.render(
      <Boundary
        key={faults}
        onFault={(error) => {
          faults += 1;
          logWarning(logger, id, CATALOG_FAULT_MESSAGE, "render", error instanceof Error ? error.message : String(error));
          ended(at, (done) => done.fail(error));
        }}
      >
        {drawn.view}
        <Committed onCommit={() => ended(at, (done) => done.end({ state: drawn.state, marks: drawn.marks }))} />
      </Boundary>,
    );
  };
  paint("create");
  return {
    update(nextRows, nextProps): void {
      if (!alive) return;
      const cause: RenderCause = nextRows !== rows ? "rows" : "props";
      rows = nextRows;
      props = nextProps;
      paint(cause);
    },
    destroy(): void {
      if (!alive) return;
      alive = false;
      if (pending !== undefined) {
        const { render, marks } = pending;
        pending = undefined;
        render.end({ state: "superseded", marks });
      }
      root.unmount();
      stopTheme();
      wrapper.remove();
      release();
    },
  };
}

/** This function tells if two documents hold the same data. */
function sameDoc(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/** The names of the props of the builder. */
const BUILDER_PROPS: ReadonlySet<string> = new Set(["label", "procedures", "workspace", "view"]);

/** The check of the key of a procedure: the pattern of the record, so the record and the mount have one rule. */
const KEY = new RegExp(PROCEDURE_KEY);

/** This function reads the props of the builder. A wrong prop gives a report and the default. */
function readBuilderProps(props: unknown, report: Tools["report"]): { readonly label: string | undefined; readonly props: BuilderProps; readonly procedures: readonly ProcedureItem[] } {
  const source = isRecord(props) ? props : {};
  if (props !== undefined && props !== null && !isRecord(props)) report("props", "The props are not a record.");
  const text = (name: string): string | undefined => {
    const value = source[name];
    if (value === undefined) return undefined;
    if (typeof value === "string" && value.trim() !== "") return value;
    report(`props.${name}`, "Expected a text.");
    return undefined;
  };
  for (const name of Object.keys(source)) if (!BUILDER_PROPS.has(name)) report(`props.${name}`, "The prop is not known.");
  const procedures: ProcedureItem[] = [];
  const list = source["procedures"];
  if (list !== undefined && !Array.isArray(list)) report("props.procedures", "Expected a list of procedures.");
  if (Array.isArray(list)) {
    list.forEach((item: unknown, index) => {
      if (!isRecord(item) || typeof item["key"] !== "string" || item["key"] === "") {
        report(`props.procedures[${String(index)}]`, "Expected a procedure with a key.");
        return;
      }
      if (!KEY.test(item["key"])) {
        report(`props.procedures[${String(index)}].key`, "The key has a character that a procedure key does not have.");
        return;
      }
      if (procedures.some((one) => one.key === item["key"])) {
        report(`props.procedures[${String(index)}]`, `The key ${item["key"]} is in the list two times.`);
        return;
      }
      procedures.push({ key: item["key"], ...(typeof item["description"] === "string" && item["description"] !== "" ? { description: item["description"] } : {}) });
    });
  }
  const view = source["view"];
  if (view !== undefined && view !== "simple" && view !== "full") report("props.view", "Expected simple or full.");
  const workspace = text("workspace");
  const label = text("label");
  return { label, procedures, props: { ...(workspace === undefined ? {} : { workspace }), ...(view === "simple" || view === "full" ? { view } : {}) } };
}

/**
 * This function puts the workflow builder in an element of a host page. `WORKFLOW_BUILDER_RECORD` names this function as the
 * live component. The row is one workflow document. A step names its procedure from the list in the prop `procedures`.
 * Each edit gives the event `edit` with the typed change and the new document. A new document in `update` that differs from
 * the last edit loads in the builder, and a document that equals the last edit changes nothing.
 */
export function mountWorkflowBuilder(element: HTMLElement, input: MountInput<BuilderProps, BuilderRows> = {}): Mounted<BuilderProps, BuilderRows> {
  const first = readBuilderProps(input.props, () => undefined).label;
  return mountView(element, "workflow.builder", first ?? "Workflow builder", input, (tools) => {
    let current: unknown;
    let loads = 0;
    let manifest: { readonly key: string; readonly value: unknown } | undefined;
    const tracer = builderTracer(tools.tracer);
    return (rows, rawProps) => {
      const { props, procedures } = readBuilderProps(rawProps, tools.report);
      const key = JSON.stringify(procedures);
      if (manifest?.key !== key) manifest = { key, value: manifestOfProcedures(procedures) };
      let fault = false;
      if (rows !== null && rows !== undefined) {
        const list = isRecord(rows) ? rows["rows"] : undefined;
        if (!Array.isArray(list) || list.length !== 1) {
          tools.report("rows", "Expected one row: a workflow document.");
          fault = true;
        } else if (!isWorkflowDoc(list[0])) {
          tools.report("rows[0]", "The row is not a workflow document: it needs a text in type and a record in value.");
          fault = true;
        } else if (loads === 0 || !sameDoc(list[0], current)) {
          loads += 1;
          current = list[0];
        }
      } else if (loads === 0) {
        loads = 1;
      }
      tools.settle();
      if (fault) return { view: <p className="wfc-fault" role="alert">The row is not a workflow document, so the builder shows nothing. The log has the reason.</p>, state: "fault", marks: 0 };
      const steps = current === undefined ? 0 : stepCount(current);
      return {
        view: <BuilderPart key={loads} first={current} props={props} manifest={manifest.value} tracer={tracer} onEdit={(edit) => {
          current = edit.doc;
          tools.emit("edit", { change: edit.change, doc: edit.doc } satisfies EditPayload);
        }} />,
        state: steps === 0 ? "empty" : "ready",
        marks: steps,
      };
    };
  });
}

/**
 * This function puts the run view in an element of a host page. `WORKFLOW_RUN_RECORD` names this function as the live component.
 * The rows are the entries of one run record of `workflow-runner`. For a live run, the host starts `update` with the longer
 * record, and the view folds only the new entries. Under the graph, a table gives each job and each step as text.
 */
export function mountWorkflowRun(element: HTMLElement, input: MountInput<RunProps, RunRows> = {}): Mounted<RunProps, RunRows> {
  const first = isRecord(input.props) && typeof input.props["label"] === "string" && input.props["label"] !== "" ? input.props["label"] : undefined;
  return mountView(element, "workflow.run", first ?? "Workflow run", input, (tools) => {
    let last: { readonly source: readonly unknown[]; readonly entries: readonly RunEntry[] } | undefined;
    return (rows, rawProps) => {
      if (rawProps !== undefined && rawProps !== null) {
        if (!isRecord(rawProps)) tools.report("props", "The props are not a record.");
        else {
          if (rawProps["label"] !== undefined && (typeof rawProps["label"] !== "string" || rawProps["label"] === "")) tools.report("props.label", "Expected a text.");
          for (const name of Object.keys(rawProps)) if (name !== "label") tools.report(`props.${name}`, "The prop is not known.");
        }
      }
      let entries: readonly RunEntry[] = [];
      if (rows !== null && rows !== undefined) {
        const list = isRecord(rows) ? rows["rows"] : undefined;
        if (!Array.isArray(list)) tools.report("rows", "Expected a list of entries of a run record.");
        else if (last?.source === list) entries = last.entries;
        else {
          const bad: number[] = [];
          list.forEach((entry: unknown, index) => {
            if (!isRunEntry(entry)) bad.push(index);
          });
          // A list with no wrong entry goes to the view as it is, so the view folds only the new entries.
          entries = bad.length === 0 ? (list as readonly RunEntry[]) : list.filter(isRunEntry);
          for (const index of bad.slice(0, 10)) tools.report(`rows[${String(index)}]`, "The entry is not part of a run record: it needs a text in type.");
          if (bad.length > 10) tools.report("rows", `${String(bad.length - 10)} more entries are not part of a run record.`);
          last = { source: list, entries };
        }
      }
      tools.settle();
      return {
        view: (
          <>
            <RunGraphView entries={entries} />
            <RunTable entries={entries} />
          </>
        ),
        state: entries.length === 0 ? "empty" : "ready",
        marks: entries.length,
      };
    };
  });
}
