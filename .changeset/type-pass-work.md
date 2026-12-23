---
"@mark1russell7/coeval": minor
---

MINOR: before `1.0.0`, a breaking change increases MINOR. Past its limit of work, a check of types gives `#WORK!`, and `fits` and `join` give the top. A key past 16,000,000 characters is `undefined`. Thus some calls give other answers (D207).

- **A pass of types has a count of work (TYPE.WORK).** `typeCheck`, `check` with `types: true`, `typeFromSchema`, and `fits` or `join` outside a check count one point for each step of a walk of types. The limit is `maxWork` of the machine, or `WORK_LIMIT`. Before, a step into a shared union or a schema object at two places took a time that doubled with each level.
- **`encodeValue` writes a container at two places one time (EXT.ENCODE).** The document shares its parts, and the work grows with the count of distinct containers.
- **`typeFromSamples` gives one type for each place of a shared sample (TYPE.SHARED).** The limit of the repeated readings does not change.
- **`argsKey` and `documentKey` read each distinct part one time (TREE.KEY-ROOM).** A key with more than 16,000,000 characters is `undefined`. Thus such an argument of `tree.at` gives `#VALUE!`, and so does such a value of a higher-order attribute. The reason names the limit.
