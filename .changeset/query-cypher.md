---
"@mark1russell7/coeval": patch
---

The entry `/query` has a Cypher form of a query with steps along links. `parseCypher` and `printCypher` read and write a small part of openCypher.
This part has `MATCH` along the links by name, `OPTIONAL MATCH` with one step, `WHERE`, `WITH * WHERE`, `RETURN`, `ORDER BY` and `LIMIT`. Each other part is refused with its place. `checkCypher` checks the names against a catalog, with a span for each check. The problem of a link or a column that does not exist also gives the near names. `parseNamedQuery` and `nearNames` are new exports.

PATCH: new functions and types, and a new value of `QueryNameOperation`. Before 1.0.0, a feature is a PATCH.
