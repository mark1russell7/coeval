---
"@mark1russell7/workflow": patch
"@mark1russell7/workflow-runner": patch
"@mark1russell7/workflow-github": patch
---

A schedule trigger starts its runs (D360). The entry `/service` of the runner has `scheduler`: its `tick` offers one run for each due time, and a full queue loses no due time. A second offer of a due time gives the same run id, thus one run. The host gives the cron functions as a port, and `@mark1russell7/algebra/cron` fits it. `@mark1russell7/workflow` has `nextFires` and `schedulesOf`. The builder has the prop `nextFires`: a schedule shows its next starts, or the reason that it has none.

PATCH: new exports and one optional prop. Before 1.0.0, a feature is a PATCH.
