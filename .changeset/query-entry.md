---
"@mark1russell7/coeval": patch
---

The new entry `/query` has `query/1`, a query over tables as a JSON document. It has the checks (`checkQuery`), the reference evaluator over rows (`evaluateQuery`), the SQL form (`parseSql`, `printSql`) and the form as an aggregation of MongoDB (`parsePipeline`, `printPipeline`). The caller gives the fields of the tables and the filter language. Each evaluation makes one span with counts only. PATCH: a new entry, and before 1.0.0 a new feature is a PATCH.
