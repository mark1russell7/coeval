---
"@mark1russell7/workflow-runner": minor
---

A trigger has the new optional fields `event`, `type` and `collection`, and an expression reads them as `event.event`, `event.type`, `event.from` and `event.collection`. The run id holds the name of an event or the collection of a feed, thus two events with one id start two runs. A trigger without these fields keeps its run id.

The runner gives its limit of tries to `checkWorkflow` and has no second retry check. A document with a time limit of 0 or a retry wait past the bound of the check is `invalid` in this version.

MINOR: a document that ran before can be `invalid` in this version.
