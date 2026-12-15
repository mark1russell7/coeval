---
"@mark1russell7/coeval": patch
---

A query of the entry `/query` follows a `ref` column. A `QueryField` of the type `ref` names its table in the new optional field `table`. A join of the `ref` column with the `_id` of that table reads the columns of the linked row. The checks refuse a join to another table.

`linksOfQuery` and `joinOfLink` give the links of a query and their joins for a form.

PATCH: a new optional field and two new functions. A document that the checks took before has the same result. Before 1.0.0, a feature is a PATCH.
