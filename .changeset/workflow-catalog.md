---
"@mark1russell7/workflow": patch
---

The catalog of procedures: `catalogOfManifest` reads a manifest of the client (`procedures.manifest/1`) into entries with typed fields. `proceduresOfCatalog` gives the facts of the check, and `procedureStep` gives a step that calls a procedure. The function does not throw: a bad entry becomes a problem.
