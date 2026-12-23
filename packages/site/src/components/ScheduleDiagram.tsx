import { useState } from "react";
import type { Json, Result } from "@mark1russell7/coeval";
import { SITE_MACHINE } from "../glyphs/Explorer.tsx";
import { View, SITE_WORLD, WorldContext } from "../glyphs/View.tsx";
import ValueGlyph from "../glyphs/Value.tsx";
import { fourSchedules, type FourSchedules, type ScheduleId, type ScheduleView } from "../lib/schedules.ts";
import { island } from "../glyphs/Island.tsx";

const input = (key: string): Json => ({ type: "ref", value: ["names", key] });
const cell = (key: string): Json => ({ type: "ref", value: ["world", key] });

/** The document of each cell. A cell reads an input at the root `names`, and another cell at the root `world`. */
const FORMULAS: Readonly<Record<string, Json>> = {
  c: { type: "add", value: [input("a"), input("b")] },
  d: { type: "multiply", value: [cell("c"), 2] },
  e: { type: "multiply", value: [input("a"), 10] },
};

const START = { a: 2, b: 3 };

const SCHEDULES: readonly { readonly id: ScheduleId; readonly title: string; readonly rule: string }[] = [
  { id: "push", title: "Push", rule: "A change computes each reader at once, in the order of the graph." },
  { id: "pull", title: "Pull", rule: "A change marks the readers as old. A read computes what is old." },
  { id: "demand", title: "Demand", rule: "A read compares the reads of each old cell. It computes a cell only when one of them changed." },
  { id: "once", title: "Once", rule: "Each read computes each cell again, as a page that a server renders." },
];

/** This function gives the text of a result: its value, or the code of its error. */
function answerText(result: Result | undefined): string {
  if (result === undefined) return "";
  return result.ok ? String(result.value) : result.error.code;
}

interface State {
  readonly schedules: FourSchedules;
  readonly view: ScheduleView;
  readonly action: string;
}

function start(): State {
  const schedules = fourSchedules(SITE_MACHINE, FORMULAS, START);
  return { schedules, view: schedules.view(), action: "The cells start with their values." };
}

/**
 * The schedule diagram. Three formulas read two inputs. A reader changes an input and reads a cell. Four
 * schedules compute different cells at different times, and each read gives the same value under each schedule.
 * The column Demand shows the function `schedule` of the kernel, with its own counts.
 */
function ScheduleDiagram() {
  const [state, setState] = useState<State>(start);
  const { schedules, view } = state;
  const { a = 0, b = 0 } = view.inputs;

  const change = (next: { readonly a: number; readonly b: number }): void => {
    setState({ schedules, view: schedules.change(next), action: `The inputs change to a = ${next.a} and b = ${next.b}.` });
  };
  const read = (id: string): void => {
    setState({ schedules, view: schedules.read(id), action: `A reader reads the cell ${id}.` });
  };

  const reads = SCHEDULES.map((schedule) => answerText(view.columns[schedule.id].read?.result));
  const lastRead = view.columns.push.read;
  const agree = lastRead !== undefined && reads.every((value) => value === reads[0]);

  return (
    <figure className="ce-figure not-content" aria-label="Four schedules for the same formulas">
      <div className="ce-bar">
        <div className="ce-bar-group">
          <button type="button" className="ce-btn" data-variant="primary" onClick={() => change({ a: a + 1, b })}>
            Change a
          </button>
          <button type="button" className="ce-btn" onClick={() => change({ a: a + 1, b: b - 1 })}>
            Move 1 from b to a
          </button>
          <button type="button" className="ce-btn" onClick={() => read("d")}>
            Read d
          </button>
          <button type="button" className="ce-btn" onClick={() => read("e")}>
            Read e
          </button>
          <button type="button" className="ce-btn" onClick={() => setState(start())}>
            Start again
          </button>
        </div>
        <span className="ce-bar-label">
          a = {a}, b = {b}. {state.action}
        </span>
      </div>
      <div className="ce-stage">
        <WorldContext.Provider value={SITE_WORLD}>
          <div className="cv-schedules">
            {SCHEDULES.map((schedule) => {
              const column = view.columns[schedule.id];
              return (
                <section key={schedule.id} className="cv-schedule" aria-label={schedule.title}>
                  <h3 className="cv-schedule-title">{schedule.title}</h3>
                  <p className="cv-small cv-muted">{schedule.rule}</p>
                  {[...column.cells].map(([id, state]) => (
                    <div key={id} className="cv-cell" data-old={state.old} data-lit={state.lit}>
                      <span className="cv-cell-name">{id}</span>
                      <View doc={FORMULAS[id] ?? null} />
                      <span className="cv-cell-value">
                        {state.old ? <span className="cv-muted">old</span> : state.result.ok ? <ValueGlyph value={state.result.value as Json} /> : state.result.error.code}
                      </span>
                      <span className="cv-cell-count" title="The number of computations of this cell">
                        ×{state.count}
                      </span>
                    </div>
                  ))}
                  <p className="cv-small">
                    Computations: <strong>{column.total}</strong>
                    {column.read !== undefined && (
                      <>
                        . The read of {column.read.cell} gives <strong>{answerText(column.read.result)}</strong>
                      </>
                    )}
                  </p>
                  {schedule.id === "demand" && (
                    <p className="cv-small cv-muted">
                      The counts of the kernel: {view.demand.evaluations} evaluations, {view.demand.verifications} checks of old reads, {view.demand.reuses} results kept.
                    </p>
                  )}
                </section>
              );
            })}
          </div>
        </WorldContext.Provider>
      </div>
      <figcaption className="ce-caption" aria-live="polite">
        {lastRead === undefined
          ? "Select Change a, then Read d. Then move 1 from b to a, and read d again: c keeps its value, thus Demand does not compute d."
          : agree
            ? `Each schedule reads ${lastRead.cell} = ${reads[0] ?? ""}. The work differs, and the value is the same, because the formulas are pure.`
            : "The schedules disagree. This happens only for a formula with an effect."}
      </figcaption>
    </figure>
  );
}

export default island(ScheduleDiagram);
