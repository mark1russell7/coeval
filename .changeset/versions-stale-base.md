---
"@mark1russell7/coeval": minor
---

The `decide` of the entry `/versions` no longer merges a proposal on an old base in silence. Its second parameter is the head as `{ version, doc }`, and the proposal gives its `base`.
When the head moved after the base, the result has `rebased`: the base, the head and the words of each change against the head document. The new function `rebaseOf` gives the same mark before the decide. A base that is not a version up to the head gives the new problem `base`.

To move, change `decide(algebra, doc, proposal, keep)` to `decide(algebra, { version, doc }, proposal, keep)`. A document of the type `ProposalDoc` has its `base`.

MINOR: a changed parameter and a new kind of `DecideProblem`. Before 1.0.0, a breaking change is a MINOR.
