import { isEnvelope, isRecord } from "@mark1russell7/coeval";

type Rec = Readonly<Record<string, unknown>>;
const recordOr = (value: unknown): Rec => (isRecord(value) ? value : {});
const texts = (value: unknown): readonly string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/**
 * One group of jobs that repeats as one unit (D361), as `groupsOf` gives it.
 *
 * Each pass runs each job of the group one time, in the order of its needs. After a pass, the expression `until` of the
 * rule tells if the group ends. The jobs after the group read the results of the last pass.
 */
export interface WorkflowGroup {
  /** The id of the group: its key in the field `groups` of the workflow. */
  readonly id: string;
  readonly name?: string;
  /** The ids of the jobs of the group that the workflow has. */
  readonly jobs: readonly string[];
  /** The jobs outside the group that a job of the group needs. The group starts after all of them. */
  readonly needs: readonly string[];
  /** The repeat rule: `until`, `passes`, `every`, `within` and `carry`, as in the repeat of a step. */
  readonly repeat: Readonly<Record<string, unknown>>;
}

/**
 * This function gives the groups of jobs of a workflow document, in their order.
 *
 * @param doc - The workflow document.
 * @returns The groups. A job that two groups name is in the first one only, and the check tells about it.
 */
export function groupsOf(doc: unknown): readonly WorkflowGroup[] {
  const value = isEnvelope(doc) ? recordOr(doc.value) : {};
  const jobs = recordOr(value["jobs"]);
  const taken = new Set<string>();
  return Object.entries(recordOr(value["groups"])).map(([id, given]): WorkflowGroup => {
    const group = recordOr(given);
    const members = [...new Set(texts(group["jobs"]))].filter((job) => Object.hasOwn(jobs, job) && !taken.has(job));
    for (const job of members) taken.add(job);
    const needs = new Set(members.flatMap((job) => texts(recordOr(recordOr(jobs[job])["value"])["needs"])).filter((need) => !members.includes(need)));
    return { id, ...(typeof group["name"] === "string" ? { name: group["name"] } : {}), jobs: members, needs: [...needs], repeat: recordOr(group["repeat"]) };
  });
}

/** This function gives the group of each job that is in one, by the id of the job. */
export function groupOfJobs(doc: unknown): ReadonlyMap<string, WorkflowGroup> {
  return new Map(groupsOf(doc).flatMap((group) => group.jobs.map((job) => [job, group] as const)));
}
