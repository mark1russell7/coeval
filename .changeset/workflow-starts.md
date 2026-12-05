---
"@mark1russell7/workflow": minor
---

The catalog of starts (D228). `startsOf` reads a catalog of the format `workflow.starts/1`. The catalog holds the events of a host, with their types and the schema of their data. It also holds the feeds of a workspace. `startKeyOf` gives the key of a trigger. With the option `starts`, `checkWorkflow` finds a trigger that the catalog does not have, and `unknownStart: "error"` makes it an error.

The check holds the retry rule: `tries` is a whole number of 1 or more, and each amount is finite. The option `maxTries` gives the limit of a runner. These values are errors: a time limit of 0, and a wait or a time limit past 2,147,483 seconds. A retry with no cap whose last wait passes that bound is also an error. An axis of a matrix with no value gives a warning.

MINOR: a document with such a value passed the check before, and it gets an error in this version.
