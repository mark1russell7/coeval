import type { FilterLanguage, FilterPolicy, QueryFilter } from "./query.ts";

/**
 * The filter language of the tests of the entry `/query`: the operators of a query over records with no lists, and the three limits.
 *
 * A host gives the language of the collections (`@procedures/client/query`). That package depends on this one, so a test here cannot use it.
 * This module is only an input of the tests. Do not import it in the source.
 */

type Test = (value: unknown) => boolean;

const RANKS = ["undefined", "number", "string", "boolean"];
const LIMITS = { clauses: 64, depth: 6, list: 256 };

function compare(a: unknown, b: unknown): number {
  const [left, right] = [a ?? undefined, b ?? undefined];
  if (typeof left !== typeof right) return RANKS.indexOf(typeof left) - RANKS.indexOf(typeof right);
  return (left as number) < (right as number) ? -1 : (left as number) > (right as number) ? 1 : 0;
}

/** A missing value is equal to `null`. */
const equal = (a: unknown, b: unknown): boolean => (a ?? null) === (b ?? null);
/** An order operator compares only values of one type. */
const ordered = (operand: unknown, good: (order: number) => boolean): Test => (value) => typeof value === typeof operand && good(compare(value, operand));
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null && !Array.isArray(value);

const OPERATORS: Readonly<Record<string, (operand: never) => Test>> = {
  $eq: (operand: unknown) => (value) => equal(value, operand),
  $ne: (operand: unknown) => (value) => !equal(value, operand),
  $gt: (operand: unknown) => ordered(operand, (order) => order > 0),
  $gte: (operand: unknown) => ordered(operand, (order) => order >= 0),
  $lt: (operand: unknown) => ordered(operand, (order) => order < 0),
  $lte: (operand: unknown) => ordered(operand, (order) => order <= 0),
  $in: (operand: readonly unknown[]) => (value) => operand.some((one) => equal(value, one)),
  $nin: (operand: readonly unknown[]) => (value) => !operand.some((one) => equal(value, one)),
  $exists: (operand: boolean) => (value) => (value !== undefined) === operand,
  $not: (operand: unknown) => {
    const test = conditionTest(operand);
    return (value) => !test(value);
  },
};

function conditionTest(condition: unknown): Test {
  if (!isObject(condition)) return (value) => equal(value, condition);
  const tests = Object.entries(condition).map(([operator, operand]) => OPERATORS[operator]!(operand as never));
  return (value) => tests.every((test) => test(value));
}

function readPath(item: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => (isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined), item);
}

function compileSelector(selector: QueryFilter, policy: FilterPolicy): Test {
  const tests = Object.entries(selector).map(([key, condition]): Test => {
    if (!key.startsWith("$")) {
      const test = conditionTest(condition);
      return (item) => test(readPath(item, key));
    }
    const list = (condition as readonly QueryFilter[]).map((one) => compileSelector(one, policy));
    if (key === "$and") return (item) => list.every((test) => test(item));
    const some: Test = (item) => list.some((test) => test(item));
    return key === "$or" ? some : (item) => !some(item);
  });
  return (item) => tests.every((test) => test(item));
}

/** This function gives the problems of the limits. `checkQuery` finds the bad operators and operands before. */
function selectorProblems(selector: unknown, { operators }: FilterPolicy): string[] {
  const problems = new Set<string>();
  let clauses = 0;
  const visit = (value: unknown, depth: number): void => {
    if (depth > LIMITS.depth) problems.add(`the selector has more than ${LIMITS.depth} levels`);
    if (!isObject(value)) return;
    for (const [key, operand] of Object.entries(value)) {
      clauses += 1;
      if (key.startsWith("$") && !(operators as readonly string[]).includes(key)) problems.add(`the operator "${key}" is not permitted`);
      if ((key === "$in" || key === "$nin") && (operand as readonly unknown[]).length > LIMITS.list) problems.add(`"${key}" has more than ${LIMITS.list} values`);
      else if (key === "$and" || key === "$or" || key === "$nor") for (const one of operand as readonly unknown[]) visit(one, depth + 1);
      else visit(operand, key === "$not" ? depth + 1 : depth);
    }
  };
  visit(selector, 0);
  if (clauses > LIMITS.clauses) problems.add(`the selector has more than ${LIMITS.clauses} clauses`);
  return [...problems];
}

export const filters: FilterLanguage = { selectorProblems, compileSelector, compareStorageValues: compare };
