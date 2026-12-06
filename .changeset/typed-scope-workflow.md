---
"@mark1russell7/workflow": patch
---

The catalog keeps the output type of each procedure (`CatalogEntry.output`, `typeOfSchema`, `typeAtPath`, `typeLabel`, `typeFits`, `typeOfInput`). `refChoices` takes a catalog: it offers each field of the output of an earlier step, and each choice has its type. `checkWorkflow` gives the error `ref-output` for a read of a field that the output does not have. It gives the warning `ref-type` for a value whose type does not fit its input.
