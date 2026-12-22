---
"@mark1russell7/coeval": patch
---

A contract declares which effects commute, in the new field `commutes`. `stepsOf` gives the steps of a document, and `effectEdges`, `isAllowedOrder` and `layers` take the relation of `stepsCommute`. `effectConflicts` finds parts that run at the same time and whose effects do not commute (D298).
