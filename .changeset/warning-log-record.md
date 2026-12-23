---
"@mark1russell7/workflow-runner": minor
---

A runner with no port `warn` gives each warning as a log record with the severity `WARN`. The record goes to the global logger provider of `@opentelemetry/api`, with the kind of the warning and the run id. Before, the default was `console.warn`.

MINOR: the default no longer writes to the console. Give the port `warn` to keep a line on the console.
