# @mark1russell7/coeval-syntax

The syntax kit of coeval with no dependencies. It has a parser and a printer that read their grammar from a syntax profile, and a reader of GitHub expressions.

```ts
import { STD_SYNTAX, parse, print } from "@mark1russell7/coeval-syntax";

const read = parse(STD_SYNTAX, "1 + 2 * 3"); // { ok: true, doc } or { ok: false, issues }
if (read.ok) print(STD_SYNTAX, read.doc); // { ok: true, value: "1 + 2 * 3" }
```

```ts
import { parseExpression, splitText } from "@mark1russell7/coeval-syntax/github";

splitText("deploy ${{ inputs.version }}"); // the text parts and the expression parts, with their offsets
parseExpression("github.ref == 'refs/heads/main'"); // the document, or the first problem with its offset
```

- Use this package in a tool that only reads or prints expressions, for example a linter.
- Use [`@mark1russell7/coeval`](../core) when you also evaluate the documents. The documents of the two packages are the same JSON.
- `syntaxFormat` is only in the kernel, because it makes a part of a machine.

## Where the source is

This package has no source of its own. The build takes the code from the kernel (`packages/core/src/syntax.ts`) and from the GitHub add-on (`packages/workflow-github/src/expression.ts`). A change of one of these two files also names this package in its changeset.
