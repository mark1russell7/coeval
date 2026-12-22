/*
 * The shape of the data flow of each language on the kernel. The page "Shapes" shows these rows. The test
 * `shapes.test.ts` finds each language in the source of the repository, and fails when one has no row.
 */

/** The shapes of data flow. Two languages with one shape can share a tool that reads only the shape. */
export type FlowShape = "tree" | "chain" | "each" | "rows" | "graph" | "attributes" | "boundary";

/** What each shape means, and a small picture in text. */
export const FLOW_SHAPES: Readonly<Record<FlowShape, { readonly title: string; readonly flow: string; readonly meaning: string }>> = {
  tree: { title: "A tree of values", flow: "parts → parent", meaning: "Each part gives its value to its parent. Names go down to the parts." },
  chain: { title: "A chain of effects", flow: "step 1 → step 2 → step 3", meaning: "Each step causes an effect, and it reads the answers of the steps before it." },
  each: { title: "One formula at each record", flow: "record + its neighbors → field", meaning: "One document evaluates at each record. It reads the record and its neighbors from the root self." },
  rows: { title: "A pipe of rows", flow: "rows → clause → rows", meaning: "Each clause takes a set of rows and gives a set of rows." },
  graph: { title: "A graph of jobs", flow: "job → the jobs that need it", meaning: "A job gives its outputs to the jobs that need it. In a job, the steps are a chain of effects." },
  attributes: { title: "A tree of attributes", flow: "parent ⇄ children ⇄ siblings", meaning: "Data goes down, sizes go up, and a reference goes sideways. Each attribute evaluates one time, when something reads it." },
  boundary: { title: "One document in another", flow: "inner document → result", meaning: "The machine of the inner language evaluates the inner document. Only the result comes out." },
};

/** One row of the table: a language or a family of languages with one shape. */
export interface LanguageShape {
  /** The name for a reader. */
  readonly title: string;
  /** The ids of the languages of the row. The test compares them with the ids in the source. */
  readonly ids: readonly string[];
  readonly shape: FlowShape;
  /** What the language takes from the kernel with no change. */
  readonly shares: string;
  /** What the language gives, and the other languages do not have. */
  readonly varies: string;
  /** The file from the root of the repository, or the npm package of a language in another repository. */
  readonly source: { readonly file: string } | { readonly npm: string };
}

/** The rows, from the smallest language up. */
export const LANGUAGE_SHAPES: readonly LanguageShape[] = [
  {
    title: "Standard world",
    ids: ["std"],
    shape: "tree",
    shares: "The ladder, sealed parts, scopes, error values and the trace.",
    varies: "Its kinds: numbers, texts, choices, and a sequence of steps that log and write.",
    source: { file: "packages/core/src/stdlib.ts" },
  },
  {
    title: "Formula kit",
    ids: ["formula"],
    shape: "tree",
    shares: "The compiled plan, the scopes, the types and the work limit.",
    varies: "The table of operations of a host, and functions as values. It has no effect.",
    source: { file: "packages/core/src/formula.ts" },
  },
  {
    title: "Attribute trees: panel and box",
    ids: ["attributes"],
    shape: "attributes",
    shares: "The path steps from self, the memo of each attribute and the chain of a cycle.",
    varies: "The kinds of the nodes, and the fields that count as attributes.",
    source: { file: "packages/core/src/stdlib.ts" },
  },
  {
    title: "Languages of the composition page",
    ids: ["stats", "text", "rival"],
    shape: "tree",
    shares: "The formula kit and the merge.",
    varies: "A few kinds and operations. Two of the languages give the same names different code.",
    source: { file: "packages/site/src/lib/languages.ts" },
  },
  {
    title: "Boundary",
    ids: ["boundary"],
    shape: "boundary",
    shares: "The work limit and the depth limit of the outer evaluation, and the error values.",
    varies: "The machine of each inner language. No name and no capability goes in.",
    source: { file: "packages/core/src/language.ts" },
  },
  {
    title: "Queries: SQL, Cypher and the pipeline",
    ids: ["sql", "cypher", "pipeline"],
    shape: "rows",
    shares: "The syntax kit. The three texts give one document.",
    varies: "The document is a query and not a term. Its evaluator reads tables, or it writes SQL for SQLite.",
    source: { file: "packages/core/src/query.ts" },
  },
  {
    title: "Workflow",
    ids: ["workflow"],
    shape: "graph",
    shares: "The formula kit for conditions and inputs, the run side, and the capabilities.",
    varies: "Jobs, needs, matrices and secrets. A call of a procedure is one effect.",
    source: { file: "packages/workflow/src/language.ts" },
  },
  {
    title: "GitHub add-on of the workflow",
    ids: ["workflow-github"],
    shape: "graph",
    shares: "The workflow language, with its check and its graph.",
    varies: "The steps that only GitHub runs, the operations of its expressions, and the YAML text.",
    source: { file: "packages/workflow-github/src/language.ts" },
  },
  {
    title: "Formulas of another language in a workflow",
    ids: ["workflow-formula"],
    shape: "boundary",
    shares: "The expressions of a workflow, the error values and the check of a document.",
    varies: "The engine of the inner language, for example Vex. The program reads only the inputs of its document.",
    source: { file: "packages/workflow/src/formula.ts" },
  },
  {
    title: "Client programs",
    ids: ["client"],
    shape: "chain",
    shares: "The run side: a program gives each effect to the host and waits for the answer.",
    varies: "Each effect is a call of a procedure, in the process or on a server.",
    source: { npm: "@procedures/client" },
  },
  {
    title: "Vex",
    ids: ["vex"],
    shape: "each",
    shares: "The shape of a document, and references from a focus.",
    varies: "The domains of the numbers, and the grid, the tree or the list that holds the records.",
    source: { npm: "@mark1russell7/vex" },
  },
];
