import { context, evaluate, heights, ok, schedule, type Context, type Json, type Machine, type NodeInfo, type Result, type ScheduleCounts } from "@mark1russell7/coeval";

/** The names of the four schedules. */
export type ScheduleId = "push" | "pull" | "demand" | "once";

/** The state of one cell of a schedule. */
export interface CellState {
  /** The last result of the cell in this schedule. */
  readonly result: Result;
  /** `true` when an input of the cell changed after its last result. */
  readonly old: boolean;
  /** The evaluations of the cell since the start. */
  readonly count: number;
  /** `true` when the last step evaluated the cell. */
  readonly lit: boolean;
}

/** The state of one schedule. */
export interface Column {
  readonly cells: ReadonlyMap<string, CellState>;
  /** The evaluations of the schedule since the start. */
  readonly total: number;
  /** The last read of the reader. */
  readonly read?: { readonly cell: string; readonly result: Result };
}

/** The state of the four schedules after a step. */
export interface ScheduleView {
  readonly inputs: Readonly<Record<string, number>>;
  readonly columns: Readonly<Record<ScheduleId, Column>>;
  /** The work of the demand schedule of the kernel since the start. */
  readonly demand: ScheduleCounts;
}

/** Four schedules of the same cells. */
export interface FourSchedules {
  /** The names of the cells. A cell comes after each cell that it reads. */
  readonly order: readonly string[];
  /**
   * This function changes the inputs.
   *
   * @param inputs - The new inputs.
   * @returns The new state.
   */
  change(inputs: Readonly<Record<string, number>>): ScheduleView;
  /**
   * This function reads a cell in each schedule.
   *
   * @param cell - The name of the cell.
   * @returns The new state.
   */
  read(cell: string): ScheduleView;
  /**
   * This function gives the current state.
   *
   * @returns The state.
   */
  view(): ScheduleView;
}

/** The fields of the counts, for a difference of two counts. */
const COUNTS = ["compiles", "facts", "evaluations", "verifications", "reuses", "ahead"] as const;

/**
 * This function runs four schedules of the same cells. A cell reads an input at the root `names`, and another cell at
 * the root `world`. Demand is the function `schedule` of the kernel, and its counts are the counts of the kernel. Push,
 * pull and once are small schedules of this file. They use the graph of the kernel, and the kernel evaluates each cell.
 *
 * @param machine - The machine.
 * @param formulas - The document of each cell.
 * @param inputs - The inputs at the start.
 * @returns The four schedules. Each cell has its value at the start, and each count is zero.
 */
export function fourSchedules(machine: Machine, formulas: Readonly<Record<string, Json>>, inputs: Readonly<Record<string, number>>): FourSchedules {
  const hostOf = (names: Readonly<Record<string, number>>): Context => context({ names });
  const demand = schedule(machine, { context: hostOf(inputs) });
  for (const [id, doc] of Object.entries(formulas)) demand.set(id, doc);
  const graph = demand.graph();
  const height = heights(graph);
  const order = [...graph.keys()].sort((a, b) => (height.get(a) ?? 0) - (height.get(b) ?? 0));
  const cellsOf = (node: NodeInfo | undefined): readonly string[] => (node?.edges ?? []).flatMap((edge) => (edge.to !== undefined && graph.has(edge.to) ? [edge.to] : []));

  /** This function gives the cells that a changed name reaches, in the order of the graph. */
  const readersOf = (changed: ReadonlySet<string>): readonly string[] => {
    const reached = new Set<string>();
    for (const id of order) {
      const node = graph.get(id);
      const reads = node?.facts.reads.some((read) => read.root === "names" && changed.has(String(read.keys[0])));
      if (reads === true || cellsOf(node).some((cell) => reached.has(cell))) reached.add(id);
    }
    return order.filter((id) => reached.has(id));
  };
  /** This function gives a cell and the cells that it needs, in the order of the graph. */
  const needsOf = (cell: string): readonly string[] => {
    const needed = new Set([cell]);
    for (const id of [...order].reverse()) if (needed.has(id)) for (const inner of cellsOf(graph.get(id))) needed.add(inner);
    return order.filter((id) => needed.has(id));
  };

  let names = inputs;

  /** This function evaluates cells with the kernel, one at a time, for a schedule of this file. */
  const compute = (column: Column, cells: readonly string[]): Column => {
    const next = new Map([...column.cells].map(([id, cell]) => [id, { ...cell, lit: false }]));
    for (const id of cells) {
      const world: Record<string, unknown> = {};
      for (const [key, cell] of next) world[key] = cell.result.ok ? cell.result.value : null;
      const { result } = evaluate(machine, formulas[id], context({ names, world }));
      next.set(id, { result, old: false, count: (next.get(id)?.count ?? 0) + 1, lit: true });
    }
    return { ...column, cells: next, total: column.total + cells.length };
  };
  const mark = (column: Column, old: readonly string[]): Column => {
    const now = new Set(old);
    return { ...column, cells: new Map([...column.cells].map(([id, cell]) => [id, { ...cell, old: cell.old || now.has(id), lit: false }])) };
  };
  const reading = (column: Column, cell: string): Column => ({ ...column, read: { cell, result: column.cells.get(cell)?.result ?? ok(null) } });

  /** This function reads a cell of the schedule of the kernel. It reads the needed cells one by one, thus each count has its cell. */
  const demandRead = (column: Column, cell: string): Column => {
    const next = new Map([...column.cells].map(([id, state]) => [id, { ...state, lit: false }]));
    let total = column.total;
    for (const id of needsOf(cell)) {
      const before = demand.counts.evaluations;
      const result = demand.read(id);
      const work = demand.counts.evaluations - before;
      next.set(id, { result, old: false, count: (next.get(id)?.count ?? 0) + work, lit: work > 0 });
      total += work;
    }
    return { cells: next, total, read: { cell, result: demand.read(cell) } };
  };

  const empty: Column = { cells: new Map(order.map((id) => [id, { result: ok(null), old: false, count: 0, lit: false }])), total: 0 };
  const zeroed = (column: Column): Column => ({ cells: new Map([...column.cells].map(([id, cell]) => [id, { ...cell, count: 0, lit: false }])), total: 0 });
  const ready = zeroed(compute(empty, order));
  let demandColumn = empty;
  for (const id of order) demandColumn = demandRead(demandColumn, id);
  let columns: Readonly<Record<ScheduleId, Column>> = { push: ready, pull: ready, once: ready, demand: zeroed(demandColumn) };
  const first = { ...demand.counts };

  const view = (): ScheduleView => {
    const now = demand.counts;
    const counts = Object.fromEntries(COUNTS.map((name) => [name, now[name] - first[name]])) as unknown as ScheduleCounts;
    return { inputs: names, columns, demand: counts };
  };
  return {
    order,
    view,
    change: (inputsNow) => {
      const changed = new Set(Object.keys({ ...names, ...inputsNow }).filter((name) => names[name] !== inputsNow[name]));
      names = inputsNow;
      const readers = readersOf(changed);
      demand.changeData(hostOf(names));
      const { push, pull, once } = columns;
      columns = { push: compute(push, readers), pull: mark(pull, readers), once: mark(once, readers), demand: mark(columns.demand, readers) };
      return view();
    },
    read: (cell) => {
      const { push, pull, once } = columns;
      const old = needsOf(cell).filter((id) => pull.cells.get(id)?.old === true);
      columns = {
        push: reading(compute(push, []), cell),
        pull: reading(compute(pull, old), cell),
        once: reading(compute(once, order), cell),
        demand: demandRead(columns.demand, cell),
      };
      return view();
    },
  };
}
