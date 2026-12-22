---
"@mark1russell7/coeval": patch
---

The entry `@mark1russell7/coeval/query` has two new functions. `readsOfQuery` gives each table, link and column that a stored query reads, also in the queries of `sets`. `readsOfProgram` gives each column that a stored formula reads. Each read has the kind of the record, its id and its place in the document. A store uses them to check each id and to find the readers of a record. PATCH: a new feature before 1.0.0.
