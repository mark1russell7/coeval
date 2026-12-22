---
"@mark1russell7/coeval": minor
---

`decodeValue` and `decodeLog` read a document without an evaluation, and a log has one entry for each address.

- `decodeValue` reads only the forms that `encodeValue` writes. Each other document gives `#VALUE!` with the place of the part. Before, it evaluated the document as a formula. Thus a log from another program could spend the work limit for each value, or give a closure.
- `decodeValue` needs only the domains of the machine. A document of any depth decodes. An extension of a profile with the name `domain` no longer changes the result.
- `decodeLog` gives `#VALUE!` for a second effect at an address. `replayer` and `encodeLog` throw a `TypeError`. Before, a replay used the last of the two effects.
- A recorder serves one run. It throws for the effects of a second run, and the host does not get them. Make a recorder for each run.

MINOR before 1.0.0: `decodeValue` refuses documents that it evaluated before, and a recorder refuses a second run.
