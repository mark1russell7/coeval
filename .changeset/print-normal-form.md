---
"@mark1russell7/coeval": patch
---

`print` gives a text that `parse` reads back. A record construct in a field of data gets parentheses, thus it comes back as a construct. A kind with the one key `ext.number` or `ext.undefined` has no text of a literal. A step with a literal key in `lit` after a reference has no text, because `parse` reads the key as a step of the reference.

The new function `normalForm` gives the one document that `parse` gives for a text. `parse(profile, print(profile, doc))` is equal to `normalForm(profile, doc)`. `checkSyntax` also writes a list, a record and a record construct in each field of data.

PATCH: before 1.0.0, a new export and a correction raise PATCH.
