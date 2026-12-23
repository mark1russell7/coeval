---
"@mark1russell7/coeval": patch
---

The entry `/query` has live queries (D362). `liveQuery` starts a query over the rows of its tables, and `apply` takes changed rows. It gives the rows of the result that leave a place and those that get one, with their keys. The result is always that of `evaluateQuery`. `applyLivePatch` applies a change to a list, and `crossingsOf` gives the rows that enter and leave.

Each total has a derivative, thus one changed row does not read its group again. Only a sum or a mean of numbers with a fraction does.

PATCH: new exports only.
