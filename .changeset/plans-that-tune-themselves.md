---
"@mark1russell7/coeval": patch
---

The new entry `@mark1russell7/coeval/tune` has `prepareTuned`: a plan that counts its parts at its first evaluations. It then changes to a faster plan, in which each name that kept one value is a fixed name. The results stay those of `prepare`. `hotParts` gives the places where hot code starts, with the kinds of the values there. PATCH: a new entry.
