/**
 * The reader of GitHub expressions, as an entry with no dependencies (D321).
 *
 * The source is the GitHub add-on (`packages/workflow-github/src/expression.ts`), and the build puts it into this
 * package. A linter reads with it and installs neither the kernel nor the add-on.
 */
export { GITHUB_FUNCTIONS, GITHUB_SYNTAX, parseExpression, printExpression, splitText } from "@mark1russell7/workflow-github";
export type { ExpressionIssue, ExpressionResult, TextPart } from "@mark1russell7/workflow-github";
