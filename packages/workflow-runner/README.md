# @mark1russell7/workflow-runner

This package runs a workflow document of `@mark1russell7/workflow`. Each step is one call of a procedure. The runner keeps one append-only record for each run.

## Use

```ts
import { memoryStore, workflowRunner } from "@mark1russell7/workflow-runner";
import { realClock } from "@mark1russell7/algebra/clock";

const runner = workflowRunner({
  procedures: { "git.clone": { idempotent: true } },
  call: async ({ procedure, inputs, key }) => host.call(procedure, inputs, key),
  access: ({ from, access, target }) => grants.check(from, access, target),
  redact: (value) => secrets.redact(value),
  store: memoryStore(),
  clock: realClock,
});

const result = await runner.start({ doc, owner: "technical", trigger: { kind: "manual", id: "m-1" } });
```

## The ports

| Port | Task |
| --- | --- |
| `procedures` | The facts of each procedure: its workspace inputs, and `idempotent` when it removes a second call with the same key. |
| `call` | The host does one call. A secret input stays a reference, and the host reads its value. |
| `access` | The grant check. A deny, a throw and an unknown procedure each refuse the effect. |
| `redact` | The host removes each secret value from a value before the record. |
| `store` | The store of the records. An append at a wrong place gives `RecordConflict`. |
| `clock` | The clock of the time limits and the retry waits. |

## The record

The record of a run is also the log of its resume. `runner.resume(run)` answers each recorded effect from the record, then it runs live. A call with a start and no end calls again only for an idempotent procedure. Else the run ends as `in-doubt`.

The decision D225 in `docs/DECISIONS.md` gives the reasons and the case against.
