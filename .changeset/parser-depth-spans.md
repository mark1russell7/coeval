---
"@mark1russell7/coeval": minor
---

The parser of a syntax profile keeps the precedence of two symbols of one flat kind, for example `&&` and `and`. `maxDepth` of a profile counts the depth of the document. Thus a left chain with more than 255 steps, for example `1 - 1 - ...`, gives an issue with the default limit. Set `maxDepth` for longer chains. Each span of an issue is inside the text. `checkSyntax` also reads the second symbols of a kind.

MINOR: before 1.0.0, a change of behaviour that callers can rely on raises MINOR.
