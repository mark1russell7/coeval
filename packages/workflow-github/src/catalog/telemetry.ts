/**
 * The telemetry of the components of the catalog. Each render has one span and two metric points. A row that a component
 * cannot draw has a log record.
 *
 * A mount imports no telemetry package. The page gives the tracer, the meter and the logger. A tracer, a meter and a logger
 * of OpenTelemetry fit these types. With none of them, a render records nothing.
 */

/** The scope of the tracer, the meter and the logger of the components. */
export const CATALOG_SCOPE = "@mark1russell7/workflow-github/catalog";

/** The name of the span of one render of a component. The id of the component is an attribute, so the name has a low cardinality. */
export const CATALOG_RENDER_SPAN = "workflow.catalog.render";

/** The names of the metrics of the render of a component. */
export const CATALOG_METRICS = {
  /** The count of the renders, by component, cause, state and type of error. */
  renders: "workflow.catalog.renders",
  /** The time of one render in seconds, by component, cause, state and type of error. */
  duration: "workflow.catalog.render.duration",
} as const;

/** The names of the attributes of the span, the metric points and the log records of a component. */
export const CATALOG_ATTRIBUTES = {
  /** The id of the record of the component, for example `workflow.builder`. */
  component: "workflow.catalog.component",
  /** The cause of the render: `create`, `rows` or `props`. */
  cause: "workflow.catalog.cause",
  /** The state after the render: `ready`, `empty`, `fault` or `superseded`. */
  state: "workflow.catalog.state",
  /** The count of the marks of the data: the steps of a workflow, or the entries of a run. Only the span has it. */
  marks: "workflow.catalog.marks",
  /** The part of the input that a log record is about, for example `rows[0]`. */
  part: "workflow.catalog.part",
  /** The reason of a log record, in plain words. */
  reason: "workflow.catalog.reason",
  /** The type of the error of a render that throws. */
  error: "error.type",
} as const;

/** The cause of a render: the first render, new rows, or new props. */
export type RenderCause = "create" | "rows" | "props";

/** The state of a component after a render. */
export type RenderState = "ready" | "empty" | "fault" | "superseded";

/** The attributes of a span or a metric point. */
export type Attributes = Readonly<Record<string, string | number | boolean>>;

/** The part of an OpenTelemetry span that a component uses. */
export interface CatalogSpan {
  setAttributes(attributes: Attributes): unknown;
  setStatus(status: { readonly code: number; readonly message?: string }): unknown;
  recordException(exception: Error | string): unknown;
  end(): void;
}

/** The part of an OpenTelemetry tracer that a component uses. The span has the active context of the page as its parent. */
export interface CatalogTracer {
  startSpan(name: string, options?: { readonly attributes?: Attributes }): CatalogSpan;
}

/** The part of an OpenTelemetry counter that a component uses. */
export interface CatalogCounter {
  add(value: number, attributes?: Attributes): void;
}

/** The part of an OpenTelemetry histogram that a component uses. */
export interface CatalogHistogram {
  record(value: number, attributes?: Attributes): void;
}

/** The description of a metric. */
export interface CatalogMetricOptions {
  readonly unit?: string;
  readonly description?: string;
  readonly advice?: { readonly explicitBucketBoundaries?: number[] };
}

/** The part of an OpenTelemetry meter that a component uses. */
export interface CatalogMeter {
  createCounter(name: string, options?: CatalogMetricOptions): CatalogCounter;
  createHistogram(name: string, options?: CatalogMetricOptions): CatalogHistogram;
}

/** The tracer and the meter of a page. */
export interface CatalogTelemetry {
  readonly tracer?: CatalogTracer | undefined;
  readonly meter?: CatalogMeter | undefined;
}

/**
 * The logger of the warnings of a component. The logger of `diagnostics` of `@mark1russell7/otel-ts/log` is such a logger.
 * A page gives its logger, so the records go to the telemetry of the page with the trace context.
 */
export interface CatalogLogger {
  /** This function records one warning with its attributes. It does not throw. */
  warn(message: string, attributes: Readonly<Record<string, string>>): void;
}

/** The body of the log record of a row that a component does not draw. The attributes have the part and the reason. */
export const CATALOG_ROW_MESSAGE = "The component does not draw a row.";

/** The body of the log record of a component that failed while it drew. The attributes have the reason. */
export const CATALOG_FAULT_MESSAGE = "The component failed while it drew its data.";

/** The code of the status of a span with an error, as `SpanStatusCode.ERROR` of OpenTelemetry. */
const STATUS_ERROR = 2;

/** The limits of the buckets of the time of a render, in seconds: from 0.1 ms to 5 s. */
const RENDER_BUCKETS = [0.0001, 0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

/** This function starts `step`, and an error of the telemetry does not stop the component. */
function safe<T>(step: () => T): T | undefined {
  try {
    return step();
  } catch {
    return undefined;
  }
}

/** The instruments of a meter. A meter gets its instruments one time. */
const made = new WeakMap<CatalogMeter, { readonly renders: CatalogCounter; readonly duration: CatalogHistogram }>();

function instrumentsOf(meter: CatalogMeter): { readonly renders: CatalogCounter; readonly duration: CatalogHistogram } {
  let instruments = made.get(meter);
  if (instruments === undefined) {
    instruments = {
      renders: meter.createCounter(CATALOG_METRICS.renders, { unit: "{render}", description: "The renders of the workflow components, by component, cause, state and type of error" }),
      duration: meter.createHistogram(CATALOG_METRICS.duration, {
        unit: "s",
        description: "The time of one render of a workflow component, by component, cause, state and type of error",
        advice: { explicitBucketBoundaries: RENDER_BUCKETS },
      }),
    };
    made.set(meter, instruments);
  }
  return instruments;
}

/** This function gives the low-cardinality type of an error: the name of an `Error`, or `_OTHER`. */
const errorType = (error: unknown): string => (error instanceof Error ? error.name : "_OTHER");

/** The facts of a render at its end: its state and the count of its marks. */
export interface RenderFacts {
  readonly state: RenderState;
  readonly marks: number;
}

/** One render in progress. `end` gives its facts, and `fail` gives its error. Each one works one time. */
export interface Render {
  end(facts: RenderFacts): void;
  fail(error: unknown): void;
}

/** This function starts the record of one render. */
export type StartRender = (cause: RenderCause) => Render;

/**
 * This function gives the function that starts the record of each render of one component. `component` is the id of its record.
 * Each render gets one span and one point of each metric. No signal has a value of the data. The duration counts from the
 * start to the end that the component gives, thus it includes the commit of the render.
 */
export function renderTelemetry(component: string, telemetry: CatalogTelemetry | undefined): StartRender {
  const { tracer, meter } = telemetry ?? {};
  const instruments = meter === undefined ? undefined : safe(() => instrumentsOf(meter));
  return (cause) => {
    const start: Attributes = { [CATALOG_ATTRIBUTES.component]: component, [CATALOG_ATTRIBUTES.cause]: cause };
    const span = safe(() => tracer?.startSpan(CATALOG_RENDER_SPAN, { attributes: start }));
    const started = performance.now();
    let done = false;
    const finish = (point: Attributes): void => {
      if (done) return;
      done = true;
      const seconds = (performance.now() - started) / 1000;
      safe(() => instruments?.renders.add(1, point));
      safe(() => instruments?.duration.record(seconds, point));
      safe(() => span?.end());
    };
    return {
      end(facts) {
        if (done) return;
        safe(() => span?.setAttributes({ [CATALOG_ATTRIBUTES.state]: facts.state, [CATALOG_ATTRIBUTES.marks]: facts.marks }));
        finish({ ...start, [CATALOG_ATTRIBUTES.state]: facts.state });
      },
      fail(error) {
        if (done) return;
        safe(() => {
          span?.recordException(error instanceof Error ? error : String(error));
          span?.setStatus({ code: STATUS_ERROR, message: error instanceof Error ? error.message : String(error) });
          span?.setAttributes({ [CATALOG_ATTRIBUTES.error]: errorType(error), [CATALOG_ATTRIBUTES.state]: "fault" });
        });
        finish({ ...start, [CATALOG_ATTRIBUTES.state]: "fault", [CATALOG_ATTRIBUTES.error]: errorType(error) });
      },
    };
  };
}

/** This function gives one log record to the logger of the page. A logger that throws does not stop the component. */
export function logWarning(logger: CatalogLogger | undefined, component: string, message: string, part: string, reason: string): void {
  safe(() => logger?.warn(message, { [CATALOG_ATTRIBUTES.component]: component, [CATALOG_ATTRIBUTES.part]: part, [CATALOG_ATTRIBUTES.reason]: reason }));
}
