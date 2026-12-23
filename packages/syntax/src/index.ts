/**
 * The syntax kit of coeval, in a package with no dependencies (D321).
 *
 * The source is the kernel (`packages/core/src/syntax.ts`). The build puts the parser and the printer into this package,
 * so an install brings no other package. The entry `./github` has the reader of GitHub expressions.
 */
export { MAX_SYNTAX_ISSUES, STD_SYNTAX, checkSyntax, parse, parseSpans, print, spanAt } from "@mark1russell7/coeval";
export type {
  EvalError,
  Json,
  Key,
  ParseResult,
  Result,
  SpannedResult,
  SyntaxAssoc,
  SyntaxCalls,
  SyntaxConstructs,
  SyntaxEnvelopes,
  SyntaxFinding,
  SyntaxFindingCode,
  SyntaxFixity,
  SyntaxForm,
  SyntaxFormArgs,
  SyntaxHeader,
  SyntaxIssue,
  SyntaxLiterals,
  SyntaxOperator,
  SyntaxProfile,
  SyntaxRefPattern,
  SyntaxRefs,
  SyntaxSpan,
} from "@mark1russell7/coeval";
