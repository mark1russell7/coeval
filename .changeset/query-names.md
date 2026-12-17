---
"@mark1russell7/coeval": patch
---

The entry `/query` has a stored form of a query. `bindQuery` changes each name of a table, a column and a link to the id of its record. `nameQuery` gives the query back with the current names. Thus a rename does not change a stored query.

An item of `joins` can be a step along a link: `{ "of": "p", "via": "beds", "as": "b" }`. `expandQuery` changes each step to the joins of `query/1`. The evaluator, the text forms and `compileSqlite` do not change. `tablesOfCatalog` gives the fields of the tables of a catalog. `bindProgram` and `nameProgram` do the same change for a formula.

The entry also exports `isCellOf`, the check of a value against a column type.

PATCH: new functions and types. A document that the checks took before has the same result. Before 1.0.0, a feature is a PATCH.
