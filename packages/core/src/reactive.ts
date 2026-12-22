import { type Context, type HostThing, THING, context as contextOf } from "./deref.ts";
import { docEquals } from "./doc.ts";
import { type DurableCounts, durable } from "./durable.ts";
import { type Result, Failure, fail, overflowCount } from "./errors.ts";
import { type Machine, rootContext } from "./evaluate.ts";
import { type ReactiveStrategy, observeSchedule } from "./reactive-telemetry.ts";
import { type ReadableSignal, type SignalLibrary, type WritableSignal, versionedSignals } from "./reactive-signals.ts";
import { sameResult } from "./same.ts";
import { heights, necessary } from "./graph.ts";
import { type Schedule, type ScheduleOptions, cycleOf, factsGraph, missing, runSide } from "./schedule.ts";

/*
 * The reactive schedules (S3, S3d, S3e, D295, D296). They give the meaning of the demand schedule (D31) with other work. A change
 * pushes dirty marks to the readers. A demand of a clean node costs one lookup, and a demand of a dirty node visits only
 * dirty nodes.
 *
 * Each evaluation is a computed of a library of signals behind a small port, and each value of a node is a signal of
 * that library. Thus the library decides if an evaluation is still valid, and it also sees the signals in the values of
 * the host. The library of the kernel is the default, and an outside library fits the same port.
 *
 * An evaluation has no nested demand. A read of a dirty node stops the evaluation, the schedule finishes that node, and
 * the reader evaluates again. Thus a chain of nodes uses no stack of the host, and no computed reads a computed.
 */

export { type ReadableSignal, type SignalLibrary, type WritableSignal, versionedSignals } from "./reactive-signals.ts";
export {
  type ReactiveOperation,
  type ReactiveStrategy,
  SCHEDULE_ATTRIBUTES,
  SCHEDULE_DURATION,
  SCHEDULE_FAILURE_EVENT,
  SCHEDULE_OVERFLOW_EVENT,
} from "./reactive-telemetry.ts";

/**
 * The options of a reactive schedule. They are the options of `schedule` and the library. Two options are not here: the
 * check of changes in place, and `dataEdges`. The signals already see each reference in data that an evaluation reads.
 */
export interface ReactiveOptions extends Omit<ScheduleOptions, "inPlace" | "dataEdges"> {
  /** The library of signals. The default is `versionedSignals()`, the small library of the kernel. */
  readonly signals?: SignalLibrary;
}

/** A schedule on a library of signals. It has the functions of `Schedule`, and it accepts a change of a signal of the host. */
export interface ReactiveSchedule extends Schedule {
  /**
   * This function tells the schedule that signals of the library changed inside the values of the host (SCHED.HOST-SIGNALS).
   * The library knows which evaluations read them. Thus each other node keeps its result, and no new context is necessary.
   */
  changeSignals(): void;
}

/** What one evaluation gave. The library gives the same object again while the evaluation is valid. */
interface Trace {
  readonly result: Result;
  /** `true` for a node on the run side. */
  readonly sink: boolean;
  /** `false` when the evaluation used the whole stack of the host. Its result then depends on the depth of the caller. */
  readonly steady: boolean;
}

/** One node: its document, its value and its marks. A name that a document read before its `set` has a node that is not present. */
interface Cell {
  readonly id: string;
  doc: unknown;
  present: boolean;
  /** The signal of `present`. A reader of an absent node evaluates again when the node comes. */
  readonly here: WritableSignal<boolean>;
  /** The signal of the last result. It keeps its object after an equal result: the early cutoff. */
  readonly value: WritableSignal<Result | undefined>;
  last: Result | undefined;
  sink: boolean;
  /** The computed of the last evaluation, or `undefined` when the node must evaluate. */
  trace: ReadableSignal<Trace> | undefined;
  /** The dirty mark. Each node that read the value of a dirty node is dirty too. */
  dirty: boolean;
  /** `true` for a node whose evaluation the library cannot check: a node on a cycle, or a node after an overflow of the stack. */
  again: boolean;
  /** The nodes that the last evaluation read, in order, each with the result that it got. A test of presence has `undefined`. */
  reads: Map<Cell, Result | undefined>;
  readonly readers: Set<Cell>;
  /** The data epoch of the last evaluation when it read the data of the host, or -1. */
  data: number;
  /** The context of the node, only with `selfOf`. */
  context: Context | undefined;
  // The algorithm of Tarjan over the demands, as in `schedule`.
  order: number;
  low: number;
  from: number;
  open: boolean;
  looped: boolean;
}

/** What a strategy needs from the engine. */
interface Engine {
  readonly schedule: ReactiveSchedule;
  /** The nodes with a dirty mark. */
  readonly dirty: ReadonlySet<Cell>;
  /** This function gives a node its result, with no telemetry and with reads that the host around it does not record. */
  settle(cell: Cell): void;
  find(id: string): Cell | undefined;
  /** This function runs an operation with its telemetry, outside the active computed of the host. */
  observed<T>(operation: "read" | "flush", run: () => T): T;
  /** This function throws in an evaluation, because a change there breaks the reads of the evaluation. */
  outside(): void;
}

/** One step of the walk ahead of a demand: a node, and the nodes that its evaluation probably reads. */
interface Ahead {
  readonly cell: Cell;
  hints: readonly (readonly [Cell, Result | undefined])[];
  at: number;
}

/** This function makes the engine of the reactive schedules. */
function engineOf(strategy: ReactiveStrategy, machine: Machine, options: ReactiveOptions): Engine {
  const { context: given, selfOf, signals: library = versionedSignals(), equal, ...cacheOptions } = options;
  const cache = durable(machine, cacheOptions);
  const docs = new Map<string, unknown>();
  const { edges, graph } = factsGraph(cache, docs);
  const cells = new Map<string, Cell>();
  const dirty = new Set<Cell>();
  // The nodes that read the data of the host, the nodes that read the list of the nodes, and the nodes after an overflow.
  const dataReaders = new Set<Cell>();
  const listReaders = new Set<Cell>();
  const unsteady = new Set<Cell>();
  const counts = { evaluations: 0, verifications: 0, reuses: 0, ahead: 0 };
  let overflows = 0;
  let base: Context = given ?? contextOf();
  let shared: Context | undefined;
  let data = 0;
  const dataSignal = library.signal(0);
  let members = 0;
  const memberSignal = library.signal(0);
  let sorted: readonly string[] | undefined;

  // The node whose evaluation runs, and the dirty node that stopped it.
  let top: Cell | undefined;
  let wanted: Cell | undefined;
  let ran = false;
  // The nodes that wait for a node above them, and the nodes of the components that are still open.
  const frames: Cell[] = [];
  const component: Cell[] = [];
  let order = 0;
  const stop = new Failure(fail("#CALC!", "The schedule stopped this evaluation at a read of a dirty node.").error);

  const cellOf = (id: string): Cell => {
    let cell = cells.get(id);
    if (cell === undefined) {
      cell = {
        id,
        doc: undefined,
        present: false,
        here: library.signal(false),
        value: library.signal<Result | undefined>(undefined),
        last: undefined,
        sink: false,
        trace: undefined,
        dirty: false,
        again: false,
        reads: new Map(),
        readers: new Set(),
        data: -1,
        context: undefined,
        order: 0,
        low: 0,
        from: 0,
        open: false,
        looped: false,
      };
      cells.set(id, cell);
    }
    return cell;
  };

  /** This function pushes a dirty mark to each node that reaches the node through its reads (SCHED.PUSH-PULL). It keeps its own stack. */
  const markReaders = (cell: Cell): void => {
    const work = [...cell.readers];
    for (let next = work.pop(); next !== undefined; next = work.pop()) {
      if (next.dirty) continue;
      next.dirty = true;
      dirty.add(next);
      for (const reader of next.readers) if (!reader.dirty) work.push(reader);
    }
  };

  const mark = (cell: Cell): void => {
    // The readers of the value of a dirty node are dirty already.
    if (cell.dirty || !cell.present) return;
    cell.dirty = true;
    dirty.add(cell);
    markReaders(cell);
  };

  /** This function makes a node evaluate at its next demand, whatever the library tells. */
  const drop = (cell: Cell): void => {
    cell.trace = undefined;
    mark(cell);
  };

  /** This function removes the marks that the last evaluation of a node left at the nodes that it read. */
  const unlink = (cell: Cell): void => {
    for (const read of cell.reads.keys()) {
      read.readers.delete(cell);
      if (!read.present && read.readers.size === 0) cells.delete(read.id);
    }
    if (cell.reads.size > 0) cell.reads = new Map();
    dataReaders.delete(cell);
    listReaders.delete(cell);
    cell.data = -1;
  };

  /** This function records that the evaluation reads the data of the host. */
  const touch = (): void => {
    if (top === undefined) return;
    dataSignal.get();
    dataReaders.add(top);
    top.data = data;
  };

  const lower = (cell: Cell, to: number): void => {
    if (to < cell.low) cell.low = to;
  };

  /** This function gives the result of a present node to its reader: the evaluation that runs, or the host. */
  const take = (cell: Cell): Result => {
    const reader = top;
    if (reader === undefined) {
      demand(cell);
      return cell.last as Result;
    }
    // After the first stop, a document that catches the error reads nothing more: such a read does not happen.
    if (wanted !== undefined) throw stop;
    if (cell.open) {
      // The node waits for this evaluation, or it is in a component that is still open. Thus the read is on a cycle.
      lower(reader, cell.order);
      if (cell === reader) reader.looped = true;
      cell.readers.add(reader);
      reader.reads.set(cell, undefined);
      return cycleOf(cell.id);
    }
    if (cell.dirty) {
      wanted = cell;
      throw stop;
    }
    const result = cell.value.get() as Result;
    cell.readers.add(reader);
    reader.reads.set(cell, result);
    return result;
  };

  /** This function gives a node by its key, or `undefined` for a node that is not present. The evaluation records the test. */
  const reach = (id: string): Cell | undefined => {
    if (top === undefined) {
      const found = cells.get(id);
      return found?.present === true ? found : undefined;
    }
    if (wanted !== undefined) throw stop;
    const cell = cellOf(id);
    cell.readers.add(top);
    if (!top.reads.has(cell)) top.reads.set(cell, undefined);
    return cell.here.get() ? cell : undefined;
  };

  const names = (): readonly string[] => (sorted ??= [...docs.keys()].sort());

  const world: HostThing = {
    [THING]: true,
    label: "nodes",
    deref(key) {
      const cell = reach(String(key));
      if (cell === undefined) return undefined;
      const result = take(cell);
      // A failed node gives its own error to each reader, as in `schedule`.
      if (!result.ok) throw new Failure(result.error);
      return result.value;
    },
    has: (key) => reach(String(key)) !== undefined,
    toJson() {
      if (top !== undefined) {
        memberSignal.get();
        listReaders.add(top);
      }
      const out: Record<string, unknown> = {};
      for (const id of names()) {
        const cell = cellOf(id);
        const result = take(cell);
        if (cell.sink) continue;
        if (!result.ok) throw new Failure(result.error);
        Object.defineProperty(out, id, { value: result.value, enumerable: true, writable: true, configurable: true });
      }
      return out;
    },
  };

  /**
   * This function makes a context whose names, `self` and `event` tell the schedule that an evaluation reads them. Thus a
   * change of data reaches only the nodes that read data (SCHED.DATA-GRAIN). The object stays for each data epoch.
   */
  const makeContext = (cell: Cell | undefined): Context => {
    const made = library.untracked(() => rootContext(cache.machine, { ...base, world }));
    let seen = -1;
    let self: unknown;
    const ownSelf = (): unknown => {
      if (cell === undefined || selfOf === undefined) return base.self;
      if (seen !== data) {
        self = selfOf(cell.id, base) ?? base.self;
        seen = data;
      }
      return self;
    };
    const live = (get: () => unknown): PropertyDescriptor => ({
      enumerable: true,
      configurable: true,
      get() {
        touch();
        return get();
      },
    });
    return Object.defineProperties(made, { names: live(() => base.names), self: live(ownSelf), event: live(() => base.event) });
  };

  const contextFor = (cell: Cell): Context => (selfOf === undefined ? (shared ??= makeContext(undefined)) : (cell.context ??= makeContext(cell)));

  /** The code of the computed of a node: one evaluation of its document. */
  const evaluate = (cell: Cell): Trace => {
    ran = true;
    unlink(cell);
    const facts = cache.facts(cell.doc);
    if (facts.side === "run") return { result: runSide(cell.id), sink: true, steady: true };
    // Only a pure document is a function of its reads (FACTS.PURE).
    if (!facts.pure) touch();
    counts.evaluations += 1;
    const before = overflowCount();
    const result = cache.plan(cell.doc).evaluate(contextFor(cell));
    return { result, sink: false, steady: overflowCount() === before };
  };

  const enter = (cell: Cell): void => {
    cell.order = order;
    cell.low = order;
    order += 1;
    cell.from = component.length;
    cell.open = true;
    cell.looped = false;
    component.push(cell);
    frames.push(cell);
    if (cell.again) cell.trace = undefined;
    // A read of a dirty node has no value to check. The evaluation then finds its reads again.
    if (cell.trace !== undefined) for (const [read, seen] of cell.reads) if (seen !== undefined && read.dirty) cell.trace = undefined;
  };

  /** This function gives a node its final result, and it closes the component of the node when the component is complete. */
  const finish = (cell: Cell, trace: Trace): void => {
    let cyclic = cell.looped || cell.low < cell.order;
    if (cell.low === cell.order) {
      cyclic ||= component.length - cell.from > 1;
      for (const member of component.splice(cell.from)) {
        member.open = false;
        member.dirty = false;
        dirty.delete(member);
      }
    }
    const result = cyclic ? cycleOf(cell.id) : trace.result;
    cell.again = cyclic || !trace.steady;
    if (!trace.steady) {
      overflows += 1;
      unsteady.add(cell);
    }
    if (cell.last === undefined || cell.sink !== trace.sink || !sameResult(cell.last, result, equal)) {
      cell.last = result;
      cell.sink = trace.sink;
      cell.value.set(result);
    }
  };

  /**
   * This function gives a dirty node and each node that its evaluation reads a result. It starts with no node in
   * evaluation, thus it is a demand of the host (D31). Each evaluation enters a node or finishes a node.
   */
  const pull = (first: Cell): void => {
    enter(first);
    try {
      for (let cell = frames[frames.length - 1]; cell !== undefined; cell = frames[frames.length - 1]) {
        const kept = cell.trace;
        const own = cell;
        const trace = (cell.trace ??= library.computed(() => evaluate(own)));
        ran = false;
        top = cell;
        const made = trace.get();
        top = undefined;
        if (wanted !== undefined) {
          const next: Cell = wanted;
          wanted = undefined;
          cell.trace = undefined;
          enter(next);
          continue;
        }
        if (kept !== undefined) counts.verifications += 1;
        if (!ran) counts.reuses += 1;
        frames.pop();
        finish(cell, made);
        const reader = frames[frames.length - 1];
        if (reader !== undefined) lower(reader, cell.low);
      }
    } finally {
      // An exception of the library or of the host leaves the open nodes dirty. A later demand evaluates them again.
      top = undefined;
      wanted = undefined;
      frames.length = 0;
      for (const cell of component.splice(0)) {
        cell.open = false;
        cell.trace = undefined;
      }
    }
  };

  /**
   * This function gives the nodes that the next evaluation of a node probably reads. A valid trace gives the reads of
   * the last evaluation. Else the eager edges give them. A wrong hint costs work, and it does not change a value.
   */
  const hintsOf = (cell: Cell): Ahead["hints"] => {
    return cell.trace !== undefined && !cell.again && (cell.data === -1 || cell.data === data) ? [...cell.reads] : eagerOf(cell);
  };

  /** This function gives the nodes that the eager edges of a node reach. Each complete evaluation reads them. */
  const eagerOf = (cell: Cell): Ahead["hints"] => {
    const facts = cache.facts(cell.doc);
    if (facts.side === "run") return [];
    const hints: (readonly [Cell, Result | undefined])[] = [];
    for (const { to, lazy, read } of edges(facts)) {
      if (lazy) continue;
      if (to !== undefined) {
        const found = cells.get(to);
        if (found !== undefined) hints.push([found, undefined]);
      } else if (read.exact) {
        for (const id of names()) hints.push([cellOf(id), undefined]);
      }
    }
    return hints;
  };

  /**
   * This function gives a node its result. It first finishes the dirty nodes that the node probably reads, deepest first,
   * with its own stack (SCHED.LONG-CHAIN). Thus the reads of a node are clean before the library compares them.
   */
  const settle = (target: Cell): void => {
    if (!target.dirty) return;
    const entered = new Set<Cell>([target]);
    const walk: Ahead[] = [{ cell: target, hints: hintsOf(target), at: 0 }];
    for (let step = walk[walk.length - 1]; step !== undefined; step = walk[walk.length - 1]) {
      const { cell } = step;
      let next: Cell | undefined;
      while (cell.dirty && next === undefined) {
        const before = step.hints[step.at - 1];
        if (before?.[1] !== undefined && before[0].last !== before[1]) {
          // After a changed read, the next evaluation can read other nodes than the last one. Only the eager reads are sure.
          step.hints = eagerOf(cell);
          step.at = 0;
        }
        if (step.at >= step.hints.length) break;
        const [hint] = step.hints[step.at] as Ahead["hints"][number];
        step.at += 1;
        if (hint.dirty && !entered.has(hint)) next = hint;
      }
      if (next !== undefined) {
        entered.add(next);
        walk.push({ cell: next, hints: hintsOf(next), at: 0 });
        continue;
      }
      walk.pop();
      if (!cell.dirty) continue;
      if (cell !== target) counts.ahead += 1;
      pull(cell);
    }
  };

  const observed = <T>(operation: "read" | "flush", run: () => T): T =>
    library.untracked(() => observeSchedule(strategy, operation, () => ({ evaluations: counts.evaluations, reuses: counts.reuses, overflows }), run));

  const demand = (cell: Cell): void => {
    if (cell.dirty) observed("read", () => settle(cell));
  };

  const outside = (): void => {
    if (top !== undefined) throw new Error("An evaluation cannot change its schedule.");
  };

  /** This function ends each change. A result after an overflow depends on the stack of its demand, thus it does not stay (D15). */
  const changed = (): void => {
    for (const cell of unsteady) drop(cell);
    unsteady.clear();
  };

  const changeMembers = (): void => {
    sorted = undefined;
    members += 1;
    memberSignal.set(members);
    for (const cell of listReaders) mark(cell);
  };

  /** This function drops each evaluation and each context: a new machine, or new capabilities. */
  const dropAll = (): void => {
    shared = undefined;
    for (const cell of cells.values()) {
      cell.context = undefined;
      drop(cell);
    }
  };

  const schedule: ReactiveSchedule = {
    get epochs() {
      return cache.epochs;
    },
    get counts() {
      return { ...(cache.counts satisfies DurableCounts), ...counts };
    },
    get context() {
      return (shared ??= makeContext(undefined));
    },
    graph,
    read(id) {
      const cell = reach(id);
      return cell === undefined ? missing(id) : take(cell);
    },
    set(id, doc) {
      outside();
      cache.changeStructure();
      const cell = cellOf(id);
      docs.set(id, doc);
      if (!cell.present) {
        cell.present = true;
        cell.doc = doc;
        cell.here.set(true);
        markReaders(cell);
        drop(cell);
        changeMembers();
      } else if (!Object.is(cell.doc, doc)) {
        cell.doc = doc;
        drop(cell);
      }
      changed();
    },
    remove(id) {
      outside();
      if (!docs.delete(id)) return false;
      cache.changeStructure();
      const cell = cellOf(id);
      unlink(cell);
      markReaders(cell);
      cell.present = false;
      cell.here.set(false);
      cell.doc = undefined;
      cell.trace = undefined;
      cell.last = undefined;
      cell.dirty = false;
      cell.context = undefined;
      dirty.delete(cell);
      unsteady.delete(cell);
      if (cell.readers.size === 0) cells.delete(id);
      changeMembers();
      changed();
      return true;
    },
    changeData(next) {
      outside();
      cache.changeData();
      const before = base;
      if (next !== undefined) base = next;
      data += 1;
      dataSignal.set(data);
      // The grant of the capabilities is in the root of the context (CAP.NARROW-CODE), thus new capabilities make a new root.
      if (!sameGrant(before, base)) dropAll();
      else for (const cell of dataReaders) mark(cell);
      changed();
    },
    changeSignals() {
      outside();
      cache.changeData();
      for (const cell of cells.values()) mark(cell);
      changed();
    },
    changeMachine(next) {
      outside();
      cache.changeStructure(next);
      dropAll();
      changed();
    },
    run(id, runOptions = {}) {
      const cell = cells.get(id);
      if (cell?.present !== true) return Promise.resolve(missing(id));
      // The copy holds the data of the start of the run, and it keeps the grant.
      const ctx: Context = { ...contextFor(cell) };
      return cache.plan(cell.doc).run(runOptions.event === undefined ? ctx : { ...ctx, event: runOptions.event }, {
        ...(runOptions.perform === undefined ? {} : { perform: runOptions.perform }),
        ...(runOptions.signal === undefined ? {} : { signal: runOptions.signal }),
      });
    },
  };

  return { schedule, dirty, settle, find: (id) => cells.get(id), observed, outside };
}

/** This function tells if two contexts of the host give the same capabilities. A context of the kernel has a hidden grant. Only the same object then agrees. */
function sameGrant(a: Context, b: Context): boolean {
  if (a === b) return true;
  return docEquals(a.caps, b.caps) && Object.getOwnPropertySymbols(a).length === 0 && Object.getOwnPropertySymbols(b).length === 0;
}

/**
 * This function makes a push-pull schedule of a graph of named nodes (SCHED.PUSH-PULL, S3d, D295). It has the functions
 * and the meaning of `schedule`, thus `agreeSchedule` finds no difference between the two.
 *
 * - A change pushes a dirty mark to each node that reaches the changed node through the reads of its last evaluation.
 * - A read of a clean node gives its result at once. It verifies nothing, also after a change of another node.
 * - A read of a dirty node visits only dirty nodes, deepest first. A node evaluates only when a read of it changed.
 * - An equal result, by `sameResult`, stops there: the readers keep their results.
 * - A change of data marks only the nodes that read data (SCHED.DATA-GRAIN).
 *
 * The option `signals` puts the schedule on an outside library (SCHED.ADAPTER). Signals of that library inside the
 * values of the host are then reads of the nodes. After a change of such signals, the host uses `changeSignals`.
 *
 * A change of the schedule in an evaluation throws. The host keeps the promises of `durable`, as for `schedule`.
 *
 * @param machine - The machine of the first structure epoch.
 * @param options - The options of `schedule` and the library of signals.
 * @returns The schedule.
 */
export function pushPullSchedule(machine: Machine, options: ReactiveOptions = {}): ReactiveSchedule {
  return engineOf("push-pull", machine, options).schedule;
}

/** The function of an observer of a node. It gets the new result and the name of the node. */
export type NodeListener = (result: Result, id: string) => void;

/** A push schedule: the host observes nodes, and each flush brings them up to date. */
export interface PushSchedule extends ReactiveSchedule {
  /**
   * This function observes a node (SCHED.PUSH-OBSERVE). The next flush gives the listener the first result. A node that
   * the schedule does not have gives `#N/A`, and its result when it comes.
   *
   * @param id - The name of the node.
   * @param listener - The function that gets each changed result.
   * @returns The function that ends the observation.
   */
  observe(id: string, listener: NodeListener): () => void;
  /**
   * This function evaluates the dirty nodes that the observed nodes need, from the lowest height up (SCHED.PUSH-HEIGHT).
   * Then it gives each listener its new result. Many changes before one flush cost one evaluation of a node.
   *
   * - A listener gets a result only when `sameResult` finds a change.
   * - All the nodes are up to date before the first listener starts, thus no listener sees an old value of another node.
   * - When a listener throws, each other listener still gets its result, and the flush then throws the first error.
   *
   * @returns The names of the observed nodes whose listeners got a new result.
   */
  flush(): readonly string[];
}

/** One observer, with the last result that a flush planned for it. */
interface Observer {
  readonly id: string;
  readonly listener: NodeListener;
  due: Result | undefined;
}

/**
 * This function makes a push schedule by height of a graph of named nodes (SCHED.PUSH-HEIGHT, S3e, D296). It is the
 * push-pull schedule with observers. After changes, `flush` evaluates the dirty nodes in the order of `heights`.
 *
 * - Each node evaluates after each node that its static reads name, thus one time in a flush.
 * - An equal result, by `sameResult`, stops there: the nodes above it keep their results.
 * - A dirty node that no observed node needs does not evaluate (GRAPH.NECESSARY). A read of it still gives its value.
 * - A read of a node that no edge shows demands that node first, as in the push-pull schedule.
 *
 * The order comes from the graph of one structure epoch. Thus a flush after a change of data computes no order.
 *
 * @param machine - The machine of the first structure epoch.
 * @param options - The options of `schedule` and the library of signals.
 * @returns The schedule.
 */
export function pushSchedule(machine: Machine, options: ReactiveOptions = {}): PushSchedule {
  const { schedule, dirty, settle, find, observed, outside } = engineOf("push-height", machine, options);
  const observers = new Map<string, Set<Observer>>();
  // The place of each necessary node in the order by height, for one structure epoch and one set of observed nodes.
  let order: { readonly structure: number; readonly places: ReadonlyMap<string, number> } | undefined;
  // The data epoch of the last flush. A new observer clears it.
  let flushed = -1;

  const placesOf = (): ReadonlyMap<string, number> => {
    const { structure } = schedule.epochs;
    if (order?.structure === structure) return order.places;
    const graph = schedule.graph();
    const levels = heights(graph);
    const needed = [...necessary(graph, observers.keys(), { eager: true })];
    needed.sort((a, b) => (levels.get(a) as number) - (levels.get(b) as number));
    order = { structure, places: new Map(needed.map((id, place) => [id, place])) };
    return order.places;
  };

  /** This function brings each necessary node up to date, lowest first. */
  const evaluate = (): void => {
    const places = placesOf();
    const work: (readonly [number, Cell])[] = [];
    for (const cell of dirty) {
      const place = places.get(cell.id);
      if (place !== undefined) work.push([place, cell]);
    }
    work.sort((a, b) => a[0] - b[0]);
    for (const [, cell] of work) settle(cell);
  };

  /** This function gives the observers with a changed result, each with that result. */
  const planned = (): (readonly [Observer, Result])[] => {
    const out: (readonly [Observer, Result])[] = [];
    for (const [id, group] of observers) {
      const result = find(id)?.last ?? missing(id);
      for (const observer of group) {
        if (observer.due !== undefined && (observer.due === result || sameResult(observer.due, result, options.equal))) continue;
        observer.due = result;
        out.push([observer, result]);
      }
    }
    return out;
  };

  return {
    get epochs() {
      return schedule.epochs;
    },
    get counts() {
      return schedule.counts;
    },
    get context() {
      return schedule.context;
    },
    graph: schedule.graph,
    read: schedule.read,
    set: schedule.set,
    remove: schedule.remove,
    changeData: schedule.changeData,
    changeSignals: schedule.changeSignals,
    changeMachine: schedule.changeMachine,
    run: schedule.run,
    observe(id, listener) {
      const observer: Observer = { id, listener, due: undefined };
      const group = observers.get(id);
      if (group === undefined) {
        observers.set(id, new Set([observer]));
        order = undefined;
      } else group.add(observer);
      flushed = -1;
      return () => {
        const held = observers.get(id);
        if (held?.delete(observer) !== true || held.size > 0) return;
        observers.delete(id);
        order = undefined;
      };
    },
    flush() {
      outside();
      if (flushed === schedule.epochs.data) return [];
      const work = observed("flush", () => {
        evaluate();
        return planned();
      });
      flushed = schedule.epochs.data;
      const told = new Set<string>();
      const errors: unknown[] = [];
      for (const [observer, result] of work) {
        // A listener can flush again or end an observation. Then this result is old, or nobody waits for it.
        if (observer.due !== result || observers.get(observer.id)?.has(observer) !== true) continue;
        told.add(observer.id);
        try {
          observer.listener(result, observer.id);
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length > 0) throw errors[0];
      return [...told];
    },
  };
}
