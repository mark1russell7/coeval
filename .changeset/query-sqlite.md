---
"@mark1russell7/coeval": patch
---

The entry `/query` has `compileSqlite`: it gives SQL text for SQLite with parameters. The text has the stored names of a name map that the caller gives. `sqliteCellOf` gives the stored form of a cell, and `readSqliteRows` gives the rows of the evaluator from the rows of SQLite. Each compile makes one span, `coeval.query.compile`, with counts only. PATCH: new functions, and before 1.0.0 a new feature is a PATCH.
