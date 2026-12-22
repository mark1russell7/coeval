---
"@mark1russell7/coeval": patch
---

The entry `/query` keeps the result of a query. `startIncremental` gives a plan for a query with groups and with inner and left joins. Its `apply` takes the changed rows and computes only the groups of those rows again. The result is equal to `evaluateQuery` over the rows in the order of their ids. PATCH: before 1.0.0 a new feature is a PATCH.
