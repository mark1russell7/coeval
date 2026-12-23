/**
 * The entry `@mark1russell7/coeval/query`: a query over tables as a document, `query/1`.
 *
 * - query-document.ts has the document, its JSON Schema and its checks.
 * - query-evaluate.ts has the reference evaluator over rows, and query-telemetry.ts has its span.
 * - query-incremental.ts keeps the result of a query, and a changed row changes only the groups that it touches.
 * - query-live.ts keeps the result of a query correct while the rows change: each change gives the changed rows of the result.
 * - query-sql.ts and query-pipeline.ts have the text forms: SQL, and the aggregation pipeline of MongoDB.
 * - query-cypher.ts has a small part of openCypher as a text form of a query with steps along links.
 * - query-names.ts has the stored form of a document, with ids in the place of names, and the steps along links.
 * - query-reads.ts gives the records that a stored query or a stored formula reads.
 * - query-sqlite.ts compiles a document to SQL text for SQLite, with parameters and the stored names of the tables.
 * - query-sqlite-plan.ts has the indexes of the tables in SQLite, and the plan of a query in plain words.
 *
 * The entry has no I/O and no store. The fields of the tables, the rows, the catalog of the names and the filter language are inputs.
 */
export {
  checkQuery,
  COMPUTE_OPERATIONS,
  FILTER_OPERATORS,
  FILTER_POLICY,
  JOIN_KINDS,
  MAX_QUERY_DEPTH,
  MAX_QUERY_PARTS,
  MAX_QUERY_ROWS,
  MAX_QUERY_SETS,
  MAX_QUERY_STEPS,
  parseQuery,
  QUERY_COLUMN_TYPES,
  QUERY_FORMAT,
  QUERY_LIST_TYPE,
  QUERY_SCHEMA,
  RECURSIVE_OPERATIONS,
  SET_OPERATIONS,
  isCellOf,
  joinOfLink,
  linksOfQuery,
  ROW_ID_COLUMN,
  tablesOfQuery,
  TOTAL_FUNCTIONS,
  WINDOW_FUNCTIONS,
} from "./query-document.ts";
export type {
  CheckedQuery,
  ComputeOperation,
  FilterLanguage,
  FilterOperator,
  FilterPolicy,
  JoinKind,
  ParsedQuery,
  QueryBody,
  QueryCell,
  QueryColumn,
  QueryColumnType,
  QueryCompute,
  QueryDocument,
  QueryExpression,
  QueryField,
  QueryFilter,
  QueryGroup,
  QueryJoin,
  QueryLink,
  QueryOperand,
  QueryOrder,
  QueryPart,
  QueryProblem,
  QueryRecursion,
  QueryResult,
  QuerySelect,
  QuerySet,
  QueryStop,
  QueryTable,
  QueryTables,
  QueryTotal,
  QueryUnwind,
  QueryWindow,
  RecursiveOperation,
  SetOperation,
  TotalFunction,
  WindowFunction,
} from "./query-document.ts";
export { checkCypher, parseCypher, printCypher, type CheckedCypher, type CypherLabel, type ParsedCypher } from "./query-cypher.ts";
export { evaluateQuery, type QueryLimits, type QueryRow, type QueryTableData } from "./query-evaluate.ts";
export { incrementalFit, rowChangesOf, startIncremental, type IncrementalFit, type IncrementalQuery, type IncrementalRowChange, type IncrementalStart } from "./query-incremental.ts";
export { applyLivePatch, crossingsOf, liveQuery, type LiveChange, type LiveFullPart, type LiveMode, type LivePatch, type LiveQuery, type LiveQueryOptions, type LiveQueryStart, type LiveRow, type QueryRowChange } from "./query-live.ts";
export { bindProgram, bindQuery, expandQuery, LINK_SIDES, NAMED_QUERY_SCHEMA, nameProgram, nameQuery, nearNames, parseNamedQuery, STORED_QUERY_SCHEMA, tablesOfCatalog } from "./query-names.ts";
export type {
  LinkSide,
  NamedQuery,
  NamedQueryBody,
  QueryCatalog,
  QueryCatalogColumn,
  QueryCatalogLink,
  QueryCatalogRecord,
  QueryCatalogSide,
  QueryCatalogTable,
  QuerySpelling,
  QueryStep,
  RespelledProgram,
  RespelledQuery,
  StoredQuery,
  StoredQueryStep,
  StoredQueryBody,
} from "./query-names.ts";
export { readsOfProgram, readsOfQuery, type QueryRead } from "./query-reads.ts";
export { parsePipeline, printPipeline } from "./query-pipeline.ts";
export { parseSql, printSql } from "./query-sql.ts";
export { compileSqlite, readSqliteRows, sqliteCellOf, sqliteListOf, sqliteStopOf, type CompiledSqlite, type SqliteLimits, type SqliteNames, type SqliteParameter, type SqliteQuery, type SqliteSource, type SqliteTableNames } from "./query-sqlite.ts";
export { explainSqlite, sqliteIndexName, sqliteIndexText, sqlitePlanText, type QueryIndex, type SqliteExplanation, type SqlitePlanFacts, type SqlitePlanRow, type SqliteStep, type SqliteStepKind } from "./query-sqlite-plan.ts";
export { QUERY_APPLY_SPAN, QUERY_ATTRIBUTES, QUERY_COMPILE_SPAN, QUERY_EXPLAIN_DURATION, QUERY_EXPLAIN_FAILURE_EVENT, QUERY_EXPLAIN_SPAN, QUERY_LIVE_DURATION, QUERY_LIVE_FAILURE_EVENT, QUERY_LIVE_SPAN, QUERY_NAMES_DURATION, QUERY_NAMES_FAILURE_EVENT, QUERY_SPAN, type QueryNameOperation, type QueryOutcome } from "./query-telemetry.ts";
export { MAX_QUERY_TEXT, problemsInText, type ParsedQueryText, type ParsedText, type QueryTextPlaces, type QueryTextProblem, type QueryTextProblemKind, type TextPlace } from "./query-text.ts";
