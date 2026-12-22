import { type WorkflowGroup, groupsOf } from "@mark1russell7/workflow";
import type { RunEntry, StepStatus } from "./record.ts";

/** The end of a job for the jobs after it: its status and its outputs. */
export interface JobEnd {
  readonly status: StepStatus;
  readonly outputs: unknown;
}

/** One job that the runner starts: a job, or a job in one pass of its group. */
export interface JobUnit {
  /** The instance in the record: `draft`, or `draft#2` for the pass 2 of the group of the job. */
  readonly key: string;
  readonly job: string;
  readonly group?: GroupRun;
  readonly pass?: number;
}

/** This function gives the instance of a job in a pass of its group: `draft#2`. A job id has no `#`. */
export function passKey(job: string, pass: number): string {
  return `${job}#${String(pass)}`;
}

const PASS_KEY = /^([^/[\]@#]+)#(\d+)(?=[[/]|$)/;

/** This function gives the job and the pass of an instance in a group. The instances `draft#2`, `draft#2[a1b2]` and `draft#2/step` give the job `draft` and the pass 2. */
export function passOfKey(key: string): { readonly job: string; readonly pass: number } | undefined {
  const match = PASS_KEY.exec(key);
  return match === null ? undefined : { job: match[1] ?? "", pass: Number(match[2]) };
}

/** This function gives the instance of a job or a step that an entry names, or `undefined` for an entry of the run. */
function instanceOf(entry: RunEntry): string | undefined {
  if (entry.type === "rows") return entry.job;
  if (entry.type === "job-end" || entry.type === "step-end") return entry.instance;
  return entry.type === "transition" && entry.machine === "workflow.step" ? entry.instance : undefined;
}

/**
 * The state of one group of jobs in a run (D361). The group runs as one unit: it starts after all of its needs, and each pass runs
 * each of its jobs one time. The record holds the pass of a job in its instance, for example `draft#2`.
 */
export class GroupRun {
  readonly group: WorkflowGroup;
  /** The number of the current pass, from 1. The value 0 is before the first pass. */
  pass = 0;
  carry: unknown = null;
  /** The ends of the jobs of the current pass. */
  ends: Map<string, JobEnd> = new Map();
  /** The wall time of the first entry of the group. The time limit `within` counts from it. */
  begun: number | undefined;
  /** The last pass that the record of before this resume has. */
  readonly recorded: number;
  private readonly paused: (since: number) => number;

  /**
   * @param group - The group of the document.
   * @param entries - The entries of the record before this resume.
   * @param paused - The time in doubt after a time, in milliseconds. It does not count for the time limit `within`.
   */
  constructor(group: WorkflowGroup, entries: readonly RunEntry[], paused: (since: number) => number) {
    this.group = group;
    this.paused = paused;
    let recorded = 0;
    for (const entry of entries) {
      const at = passOfKey(instanceOf(entry) ?? "");
      if (at === undefined || !group.jobs.includes(at.job)) continue;
      recorded = Math.max(recorded, at.pass);
      if (this.begun === undefined && "time" in entry) this.begun = entry.time;
    }
    this.recorded = recorded;
  }

  /** This function gives a time of the rule in milliseconds, or `undefined` when the rule does not have the field. */
  time(field: "every" | "within"): number | undefined {
    const value = this.group.repeat[field];
    return typeof value === "number" ? value * 1000 : undefined;
  }

  /** The most passes of the group. */
  get passes(): number {
    const value = this.group.repeat["passes"];
    return typeof value === "number" ? value : Infinity;
  }

  /** The wall time at the end of the time limit `within`. */
  end(now: number): number | undefined {
    const within = this.time("within");
    if (within === undefined) return undefined;
    const from = this.begun ?? now;
    return from + this.paused(from) + within;
  }

  /** The jobs of the current pass that did not succeed and were not skipped. */
  get broken(): readonly string[] {
    return [...this.ends].filter(([, end]) => end.status !== "succeeded" && end.status !== "skipped").map(([job]) => job);
  }
}

/** This function gives the state of each group of a document, by the id of each of its jobs. */
export function groupRuns(doc: unknown, entries: readonly RunEntry[], paused: (since: number) => number = () => 0): ReadonlyMap<string, GroupRun> {
  return new Map(groupsOf(doc).flatMap((group) => {
    const state = new GroupRun(group, entries, paused);
    return group.jobs.map((job) => [job, state] as const);
  }));
}
