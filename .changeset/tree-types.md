---
"@mark1russell7/coeval": minor
---

A node of the tree gives its parts the types of `self`. With `types: true`, a formula in an attribute knows the types of the other parts of the node and of the `self` at `parent`. A type rule can have `attributes: true`: the check then types a part after the parts that it reads. MINOR: a check with `types: true` can give an issue in a node that it accepted before.
