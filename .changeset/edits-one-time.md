---
"@mark1russell7/coeval": patch
---

`mapRefs` and `mapDocs` build the new document one time. Many changes in one list take linear time, and a deep change does not overflow. `mapRefs` does not go into the steps of a reference that got a change. `check` gives the correct JSON path for a step of a bare path.

PATCH: this change corrects faults, and it adds no export.
