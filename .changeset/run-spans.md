---
"@mark1russell7/workflow-runner": patch
---

Each run gives a tree of OpenTelemetry spans: the run, its jobs and its steps. A pass of a repeated step has its own span. Each error of a step is an event on its span, with the text after the port `redact`.

A workflow that a step starts is in the trace of its parent. The `start` entry of a record has the optional field `traceparent`, so a resume continues the trace of the run.

The package exports the names `WORKFLOW_SPANS` and `WORKFLOW_ATTRIBUTES`. It uses the global tracer of `@opentelemetry/api`. With no provider, the spans do nothing.

PATCH: new spans, new exports and an optional field. Before 1.0.0, a feature is a PATCH.
