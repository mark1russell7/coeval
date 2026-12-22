---
"@mark1russell7/coeval": minor
---

A kind of effects keeps its keys in `conforms`, `effectsOf` and `factsOf`.

- `effectsOf` and the field `effects` of `DocFacts` give a list of `Cap`. A kind stays a text with dots. When a key holds a dot, the kind is the list of its keys.
- `capOf` is new. It gives the capability with the given keys, and `capKeys` gives the same keys back.
- The fields `effects` and `verbEffects` of a contract also take a list of keys for each kind of effects. The answer of the hook `facts` takes it too.
- `conforms` compares the keys of an effect with the declaration. Before, the kind `["fs", "read.json"]` passed under the declaration `fs.read`.
- A reason shows a kind with such a key as the JSON of its keys.

MINOR before 1.0.0: the type of the two results changes from texts to capabilities.
