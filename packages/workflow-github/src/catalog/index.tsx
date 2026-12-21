/**
 * The entry `/catalog` of the workflow package: the component records of its visual parts, and the mount function of each.
 * A host lists the records with the catalog of `@mark1russell7/splay` and draws a block with the mount function that the
 * record names in `module`.
 */
export { PROCEDURE_KEY, WORKFLOW_BUILDER_RECORD, WORKFLOW_RECORDS, WORKFLOW_RUN_RECORD } from "./records.ts";
export type { RecordAccept, RecordAction, RecordFixture, RecordKind, RecordMisfit, WorkflowComponentRecord } from "./records.ts";
export { CATALOG_CSS, mountWorkflowBuilder, mountWorkflowRun } from "./mount.tsx";
export type { BuilderProps, BuilderRows, EditPayload, MountInput, Mounted, RunProps, RunRows } from "./mount.tsx";
export type { ProcedureItem } from "./text.ts";
export type { Theme } from "./palette.ts";
export { CATALOG_ATTRIBUTES, CATALOG_METRICS, CATALOG_RENDER_SPAN, CATALOG_SCOPE } from "./telemetry.ts";
export type { CatalogLogger, CatalogMeter, CatalogSpan, CatalogTelemetry, CatalogTracer } from "./telemetry.ts";
