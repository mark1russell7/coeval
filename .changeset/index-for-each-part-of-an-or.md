---
"@mark1russell7/coeval": patch
---

`explainSqlite` proposes one index for each part of an `$or`. Before, a filter with only an `$or` got no proposal, and SQLite read each row. The sources of `compileSqlite` have the new optional field `either`. PATCH: a feature before 1.0.0.
