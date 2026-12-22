---
"@mark1russell7/coeval": patch
---

The entry `/query` has the indexes and the plan of a query in SQLite (D363). `sqliteIndexText` gives the SQL of an index. `explainSqlite` reads the rows of `EXPLAIN QUERY PLAN`: each step has its table, its index, its count of rows and one plain sentence. It also proposes an index for each table that SQLite reads as a whole.

The text of `compileSqlite` changes: SQLite uses an index for `$gt`, `$gte`, `$lt`, `$lte` and `$in`. Before, it read each row of the table. The rows of the result stay the same.

PATCH: new exports, and a fix of the speed.
