# @mark1russell7/workflow-github

The GitHub Actions add-on of the workflow language. It reads the YAML of a GitHub workflow into a workflow document, and it writes the document back as YAML.

```ts
import { checkGitHub, fromGitHub, toGitHub } from "@mark1russell7/workflow-github";

const { doc, issues } = fromGitHub(text, { file: "ci.yml", workspace: "main" });
const problems = checkGitHub(doc); // the checks of the workflow language, with the contexts of GitHub
const yaml = toGitHub(doc); // the same text when the document did not change
```

- Each GitHub expression `${{ ... }}` becomes a document of the formula kit. A text with expressions becomes a `template`. An `if:` without `${{ }}` is an expression too.
- `secrets.NAME` becomes a secret document. It is a reference, not a value.
- A `uses:` step, a `run:` step and a call of a reusable workflow are kinds of the namespace `github`. Only GitHub runs them.
- Each key that the core does not model stays in the layer `github` of its node, thus the round trip keeps it.
- The export changes only the edited values of the source tree. The comments and the forms of the other values stay.
- `parseExpression` and `printExpression` read and write one expression. `printExpression` gives a canonical text.

The design is in [`docs/WORKFLOW.md`](https://github.com/mark1russell7/coeval/blob/main/docs/WORKFLOW.md).
