---
"@mark1russell7/coeval": patch
---

The package exports the readers of a value type for the type rules of a host: `isUnknown`, `itemOf`, `fieldTypeOf` and `fnOf`. `typeFromSamples` takes linear time for wide records, and a host object at many places does not double its work. `typeFromSchema` reads a 0 of `const` and `enum` as 0 and `-0`, as JSON Schema does.

PATCH: before 1.0.0, a new export that is backward compatible raises PATCH.
