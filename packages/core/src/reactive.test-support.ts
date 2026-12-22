import { expect } from "vitest";
import {
  type AgreeScheduleOptions,
  type HostThing,
  type Json,
  type Key,
  type ScheduleEngineFactory,
  type ScheduleEngineStart,
  THING,
  agreeSchedule,
} from "./index.ts";
import { scaled, seedAt } from "./corpus.test-support.ts";
import type { ReactiveOptions, WritableSignal } from "./reactive.ts";

/** This function gives the options of a reactive schedule from the start of the harness. */
export const optionsOf = (start: ScheduleEngineStart): ReactiveOptions => ({
  context: start.context,
  ...(start.declaredType === undefined ? {} : { declaredType: start.declaredType }),
  ...(start.selfOf === undefined ? {} : { selfOf: start.selfOf }),
});

export const ref = (...path: readonly Json[]): Json => ({ type: "ref", value: [...path] });
export const add = (...value: readonly Json[]): Json => ({ type: "add", value: [...value] });
export const num = (value: number): Json => ({ type: "number", value });
export const ifDoc = (test: Json, then: Json, otherwise: Json): Json => ({ type: "if", value: { test, then, else: otherwise } });

/** This function gives a document that logs its evaluation through the `self` of its node, and then adds the other parts. */
export const probe = (...parts: readonly Json[]): Json => add(ref("self", "zero"), ...parts);

/** The log of the evaluations of the documents of `probe`, in order, and the option `selfOf` that fills it. */
export function evaluationLog(): { readonly log: string[]; readonly selfOf: (id: string) => HostThing } {
  const log: string[] = [];
  return {
    log,
    selfOf: (id) => ({
      [THING]: true,
      label: "probe",
      deref: () => {
        log.push(id);
        return 0;
      },
      toJson: () => 0,
    }),
  };
}

/** The count of the parts of the agreement of one engine. */
export const AGREE_PARTS = 8;
/** The runs of each part, with their own seeds. A part takes approximately 0.5 s or less, as D96 asks. */
const PART_RUNS = scaled(125);

const SELVES: NonNullable<AgreeScheduleOptions["selves"]> = [{ a: 1, b: 2 }, { a: 1, b: 3 }, { a: 2 }];

/** This function examines one part of the agreement. The odd parts give each node its own `self`. */
export function agreePart(engine: ScheduleEngineFactory, part: number, seed: number): { readonly compared: number; readonly cycles: number; readonly runs: number } {
  const outcome = agreeSchedule(engine, { count: PART_RUNS, steps: 30, seed: seedAt(seed, part * PART_RUNS), ...(part % 2 === 1 ? { selves: SELVES } : {}) });
  expect(outcome).toMatchObject({ ok: true });
  if (!outcome.ok) throw new Error("not reached");
  return outcome.counts;
}

/** This function gives a host value whose fields are signals of the library. */
export function store(fields: Readonly<Record<string, WritableSignal<unknown>>>): HostThing {
  return {
    [THING]: true,
    label: "store",
    deref: (key: Key) => fields[String(key)]?.get(),
    toJson: () => Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.get()])),
  };
}
