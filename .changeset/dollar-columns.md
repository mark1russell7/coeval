---
"@mark1russell7/coeval": patch
---

The text forms of `query/1` keep a column whose name starts with `$`. `printPipeline` writes `{ $getField: { $literal: "$tag" } }` for such a column in a join on two pairs or more, and `parsePipeline` reads this form. Before, the text had `"$$tag"`, which is a variable. A key of `_id` has no `$` at its start. `parseSql` gives a total of such a column a correct name, for example `sum_tag`.
