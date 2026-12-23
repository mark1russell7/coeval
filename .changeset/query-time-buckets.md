---
"@mark1russell7/coeval": patch
---

A computed column of `query/1` can have the operation `bucket`: a number and a fixed width above 0. It gives the largest multiple of the width that is not above the number, for example the hour or the day of a time. The evaluator, `compileSqlite`, the SQL form and the pipeline form have it. PATCH: before 1.0.0, a feature is a PATCH.
