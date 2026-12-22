---
"@mark1russell7/coeval": patch
---

`fits` without `gradual` is reflexive for a function type whose parameter is a union with `unknown`. Thus `join` of such a type with itself gives the type, not a union of two equal types. This is a PATCH: a correction of a result.
