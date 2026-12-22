---
"@mark1russell7/coeval": minor
---

The plan, the reference, the stepper and `conforms` share the functions for capabilities, handlers and keys.

- `intersectCaps` gives one canonical list. It is one of the two lists itself when the other list permits each of its capabilities. Each other result has no capability two times, and none that another one permits. A read of the root `caps` thus gives one list in each tier.
- A part has `handled` only when a rule `grant` of its kind covers the part. Before, the reference and `conforms` gave it to each part, and the plan gave it to each part of a kind with one such rule.
- In a run, a clause permits only the kinds that the rule `grant` reads from the document. `check` and the run thus agree.
- `lookupKind` refuses an alias with a target key that is not a key, for example `-1` or `1.5`.
- `stepOf` throws a `TypeError` for a construct with a step that the ladder does not have. Before, the document passed as a document of the lowest step.

MINOR before 1.0.0: a host can see another result for these inputs. No export changes.
