/**
 * The entry `@mark1russell7/coeval/query`: a query over tables as a document, `query/1`.
 *
 * - query-document.ts has the document, its JSON Schema and its checks.
 * - query-evaluate.ts has the reference evaluator over rows, and query-telemetry.ts has its span.
 * - query-sql.ts and query-pipeline.ts have the text forms: SQL, and the aggregation pipeline of MongoDB.
 * - query-sqlite.ts compiles a document to SQL text for SQLite, with parameters and the stored names of the tables.
 *
 * The entry has no I/O and no store. The fields of the tables, the rows and the filter language are inputs.
 */
export {
  checkQuery,
  COMPUTE_OPERATIONS,
  FILTER_OPERATORS,
  FILTER_POLICY,
  JOIN_KINDS,
  MAX_QUERY_DEPTH,
  MAX_QUERY_ROWS,
  parseQuery,
  QUERY_COLUMN_TYPES,
  QUERY_FORMAT,
  QUERY_SCHEMA,
  joinOfLink,
  linksOfQuery,
  ROW_ID_COLUMN,
  tablesOfQuery,
  TOTAL_FUNCTIONS,
} from "./query-document.ts";
export type {
  CheckedQuery,
  ComputeOperation,
  FilterLanguage,
  FilterOperator,
  FilterPolicy,
  JoinKind,
  ParsedQuery,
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
  QueryOrder,
  QueryProblem,
  QueryResult,
  QuerySelect,
  QueryStop,
  QueryTable,
  QueryTables,
  QueryTotal,
  TotalFunction,
} from "./query-document.ts";
export { evaluateQuery, type QueryLimits, type QueryRow, type QueryTableData } from "./query-evaluate.ts";
export { parsePipeline, printPipeline } from "./query-pipeline.ts";
export { parseSql, printSql } from "./query-sql.ts";
export { compileSqlite, readSqliteRows, sqliteCellOf, type CompiledSqlite, type SqliteNames, type SqliteParameter, type SqliteQuery, type SqliteTableNames } from "./query-sqlite.ts";
export { QUERY_ATTRIBUTES, QUERY_COMPILE_SPAN, QUERY_SPAN, type QueryOutcome } from "./query-telemetry.ts";
export { MAX_QUERY_TEXT, problemsInText, type ParsedQueryText, type QueryTextPlaces, type QueryTextProblem, type QueryTextProblemKind, type TextPlace } from "./query-text.ts";
