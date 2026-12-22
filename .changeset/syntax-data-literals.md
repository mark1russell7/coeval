---
"@mark1russell7/coeval": patch
---

A syntax profile has five new options. `literals.data` reads JSON lists and records, `calls.quoted` reads a call name in backticks, and `args: "pairs"` reads `record("a", 1)`. `refs.dollar` puts `$` into names, and `literals.signed: "words"` reads `-Infinity`. A step of digits keeps its zeros, for example `a.007`. PATCH: before 1.0.0, a feature and a fix are a PATCH.
