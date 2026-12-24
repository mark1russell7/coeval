import { useMemo, useRef, useState, type JSX } from "react";
import type { RunEntry } from "@mark1russell7/workflow-runner";
import { type CalledRun, type PassRun, type RunFold, type RunGraph, type RunGraphNode, type RunState, type StepRun, foldRunRecord, runFold, runGraph, runGraphOf } from "@mark1russell7/workflow-runner/graph";
import type { CallStep } from "./diagram.ts";
import { NO_JOBS, useJobDiagram } from "./lazy-diagram.ts";

const NO_ISSUES: readonly never[] = [];

/** The facts of a called run that the host knows, for example from its list of the runs. */
export interface CalledRunFacts {
  /** The name of the called workflow. */
  readonly name?: string;
  /** The state of the run. It is newer than the state that the record of the caller gives. */
  readonly state?: RunState;
}

/** The props of the run graph. */
export interface RunGraphProps {
  /**
   * The entries of the record of one run, from its start. For a live run, the host gives the longer record after each
   * append. The view folds only the new entries.
   */
  readonly entries: readonly RunEntry[];
  /** The facts of the called runs, by the id of the run. Without them, the view shows the id and the state from the record. */
  readonly runs?: Readonly<Record<string, CalledRunFacts>>;
  /** The host opens a called run. Without this function, a call step shows its runs and opens none. */
  readonly onOpenRun?: (run: string) => void;
}

/** The word of each state. A state has a word and a line style, not only a color. */
export const RUN_STATE_WORDS: Readonly<Record<RunState, string>> = {
  waiting: "waiting",
  running: "running",
  done: "done",
  failed: "failed",
  skipped: "skipped",
};

/** The state of a called run in the view. A run of the mode `start` is `started` when no one gives its state. */
type CallState = RunState | "started";

/** The part of the props that a call step reads. In a replay, the view gives no facts, because they tell the state of today. */
type CallHost = Pick<RunGraphProps, "runs" | "onOpenRun">;

const callWords = (state: CallState): string => (state === "started" ? "started" : RUN_STATE_WORDS[state]);
const stateOfCall = (call: CalledRun, { runs }: CallHost): CallState => runs?.[call.run]?.state ?? call.state ?? "started";
const nameOfCall = (call: CalledRun, { runs }: CallHost): string => runs?.[call.run]?.name ?? `run ${call.run.slice(0, 12)}`;

/** The state of the called runs of one step as one state: a failure first, then a run that goes on. */
function stateOfCalls(calls: readonly CalledRun[], host: CallHost): CallState {
  const states = calls.map((call) => stateOfCall(call, host));
  return (["failed", "running", "waiting", "started", "skipped"] as const).find((state) => states.includes(state)) ?? "done";
}

const callsOfNode = (node: RunGraphNode): readonly CalledRun[] => node.runs.flatMap((run) => run.calls ?? []);

/** This function gives the text of a time span in milliseconds. */
export function spanText(started: number | undefined, ended: number | undefined): string {
  if (started === undefined || ended === undefined) return "";
  const ms = Math.max(0, ended - started);
  return ms < 1000 ? `${String(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** This function gives the UTC time of a wall time, as `HH:MM:SS`. */
export function clockText(time: number | undefined): string {
  return time === undefined ? "" : new Date(time).toISOString().slice(11, 19);
}

/**
 * This hook keeps one fold of a growing record. A record that is shorter, or that has another first entry, is a new
 * run, and the fold starts again.
 */
function useFold(entries: readonly RunEntry[]): RunFold {
  const ref = useRef<RunFold>(runFold());
  return useMemo(() => {
    const was = ref.current;
    const first = entries[0];
    const same = entries.length >= was.count && (was.start === undefined || (first?.type === "start" && first.run === was.start.run));
    ref.current = foldRunRecord(same ? was : runFold(), entries);
    return ref.current;
  }, [entries]);
}

function Json({ value, label }: { readonly value: unknown; readonly label: string }): JSX.Element {
  return (
    <pre className="wfb-yaml wfb-run-json" role="region" tabIndex={0} aria-label={label}>
      {JSON.stringify(value ?? null, null, 2)}
    </pre>
  );
}

function StateTag({ state }: { readonly state: CallState }): JSX.Element {
  return (
    <span className="wfb-tag wfb-run-state" data-state={state}>
      {callWords(state)}
    </span>
  );
}

/** The runs that a step called. A click opens a run, when the host can open it. */
function CalledRuns({ calls, host, label }: { readonly calls: readonly CalledRun[] | undefined; readonly host: CallHost; readonly label: string }): JSX.Element | null {
  if (calls === undefined || calls.length === 0) return null;
  const { onOpenRun } = host;
  return (
    <ul className="wfb-run-steps" aria-label={`The runs that ${label} called`}>
      {calls.map((call) => {
        const state = stateOfCall(call, host);
        const words = (
          <>
            <span>{nameOfCall(call, host)}</span> <StateTag state={state} />
          </>
        );
        return (
          <li key={call.key}>
            {onOpenRun === undefined ? (
              words
            ) : (
              <button type="button" className="wfb-btn wfb-run-step" data-state={state} onClick={() => onOpenRun(call.run)}>
                {words} <span className="wfb-run-span">Open the run</span>
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The passes of a loop (D254, D361). Each pass has its status, its time and the answer of its condition. A wait has the start of
 * the next pass.
 */
function Passes({ passes, label }: { readonly passes: readonly PassRun[] | undefined; readonly label: string }): JSX.Element | null {
  if (passes === undefined || passes.length === 0) return null;
  return (
    <ol className="wfb-run-passes" aria-label={label}>
      {passes.map((one) => (
        <li key={one.pass} data-state={one.state}>
          <span>Pass {one.pass}</span> <StateTag state={one.state} />{" "}
          <span className="wfb-run-span">
            {one.status === undefined || one.status === RUN_STATE_WORDS[one.state] ? "" : one.status}
            {one.ended === undefined || one.started === undefined ? "" : ` ${spanText(one.started, one.ended)}`}
            {one.until === undefined ? "" : one.until ? " · the condition is true" : " · the condition is false"}
            {one.due === undefined ? "" : ` · the next pass at ${clockText(one.due)}`}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** This function gives the number of the pass in the address of an effect, for example 2 for `build/poll#2@1/do`. */
function passOfEffect(at: string): number | undefined {
  const instance = at.slice(0, Math.max(0, at.indexOf("@")));
  const pass = /#(\d+)$/u.exec(instance)?.[1];
  return pass === undefined ? undefined : Number(pass);
}

/** The inputs and the output of each run of a step. */
function StepDetails({ node, host }: { readonly node: RunGraphNode; readonly host: CallHost }): JSX.Element {
  return (
    <section className="wfb-card wfb-run-details" aria-label={`The step ${node.label}`}>
      <div className="wfb-card-head">
        <h4 className="wfb-panel-title">{node.label}</h4>
        <StateTag state={node.state} />
      </div>
      {node.runs.length === 0 ? <p className="wfb-hint">The step has no run in the record yet.</p> : null}
      {node.runs.map((run: StepRun) => (
        <div key={run.instance} className="wfb-run-instance">
          <p className="wfb-note">
            {run.groupPass === undefined ? "" : `Pass ${String(run.groupPass)} of the group · `}
            {run.row === undefined ? "" : `Row ${run.row} · `}
            {run.status ?? RUN_STATE_WORDS[run.state]} · {run.tries} {run.tries === 1 ? "try" : "tries"}
            {run.started === undefined ? "" : ` · from ${clockText(run.started)}`}
            {run.ended === undefined ? "" : ` · ${spanText(run.started ?? run.ended, run.ended)}`}
            {run.due === undefined ? "" : ` · ${run.passes?.some((one) => one.due === run.due) === true ? "next pass" : "next try"} at ${clockText(run.due)}`}
          </p>
          <Passes passes={run.passes} label={`The passes of ${node.label}`} />
          <CalledRuns calls={run.calls} host={host} label={node.label} />
          {run.effects.map((effect) => (
            <div key={`${effect.at}:${String(effect.started ?? effect.ended)}`} className="wfb-run-effect">
              <h5 className="wfb-run-effect-title">
                {effect.procedure ?? "No call"}
                {passOfEffect(effect.at) === undefined ? "" : `, pass ${String(passOfEffect(effect.at))}`}
                {effect.try === undefined ? "" : `, try ${String(effect.try)}`}
              </h5>
              {effect.payload === undefined ? null : <Json value={effect.payload} label={`The inputs of ${effect.procedure ?? "the call"}`} />}
              {effect.outcome === undefined ? <p className="wfb-hint">The call has no outcome yet.</p> : <Json value={effect.outcome} label={`The outcome of ${effect.procedure ?? "the call"}`} />}
            </div>
          ))}
          {run.value === undefined ? null : (
            <>
              <h5 className="wfb-run-effect-title">Output</h5>
              <Json value={run.value} label={`The output of ${node.label}`} />
            </>
          )}
        </div>
      ))}
    </section>
  );
}

/** The steps of one job, as buttons. A click opens the inputs and the output of a step. */
function JobSteps({ graph, job, open, onOpen, host }: { readonly host: CallHost; readonly graph: RunGraph; readonly job: RunGraphNode; readonly open: string | undefined; readonly onOpen: (id: string) => void }): JSX.Element {
  const id = job.id.slice("job:".length);
  const steps = graph.nodes.filter((node) => node.kind === "step" && node.job === id);
  const opened = steps.find((node) => node.id === open);
  return (
    <section className="wfb-card" aria-label={`The steps of the job ${job.label}`}>
      <div className="wfb-card-head">
        <h3 className="wfb-panel-title">{job.label}</h3>
        <StateTag state={job.state} />
      </div>
      <p className="wfb-note">
        {job.status ?? RUN_STATE_WORDS[job.state]}
        {job.rows === undefined ? "" : ` · ${String(job.rows)} rows`}
        {job.started === undefined ? "" : ` · from ${clockText(job.started)}`}
        {job.ended === undefined ? "" : ` · ${spanText(job.started ?? job.ended, job.ended)}`}
      </p>
      <Passes passes={job.passes} label={`The passes of the job ${job.label}`} />
      {steps.length === 0 ? <p className="wfb-hint">The job has no step.</p> : null}
      <ol className="wfb-run-steps">
        {steps.map((node) => (
          <li key={node.id}>
            <button type="button" className="wfb-btn wfb-run-step" data-state={node.state} aria-pressed={node.id === open} onClick={() => onOpen(node.id)}>
              <span>{node.label}</span> <StateTag state={node.state} /> <span className="wfb-run-span">{spanText(node.started, node.ended)}</span>
            </button>
          </li>
        ))}
      </ol>
      {opened === undefined ? null : <StepDetails node={opened} host={host} />}
      {job.outputs === undefined ? null : (
        <>
          <h4 className="wfb-run-effect-title">Outputs of the job</h4>
          <Json value={job.outputs} label={`The outputs of ${job.label}`} />
        </>
      )}
    </section>
  );
}

/**
 * The graph of a run: the diagram of the jobs of the builder, with the state of each job from the record. A click on a
 * job shows its steps, and a click on a step shows the inputs and the output of each call. The slider replays the
 * record from its start. At its end, the view follows a live record.
 *
 * A step that called a workflow is a node of the diagram, with the state of the called run. A click on it opens that run.
 * A step with more than one called run opens the list of its runs.
 */
export default function RunGraphView({ entries, runs, onOpenRun }: RunGraphProps): JSX.Element {
  const fold = useFold(entries);
  // `undefined` follows the end of the record. A number shows the first entries only.
  const [at, setAt] = useState<number | undefined>(undefined);
  const [job, setJob] = useState<string | undefined>(undefined);
  const [step, setStep] = useState<string | undefined>(undefined);
  const shown = at === undefined || at >= entries.length ? undefined : at;
  const graph = useMemo(() => (shown === undefined ? runGraphOf(fold) : runGraph(entries.slice(0, shown))), [fold, entries, shown]);
  const doc = fold.start?.doc;
  const callSteps = useMemo(() => new Map(graph.nodes.filter((node) => node.kind === "step" && callsOfNode(node).length > 0).map((node) => [node.id, node])), [graph]);
  // The layout changes only when another step calls a workflow, not at each entry of the record.
  const callKey = JSON.stringify([...callSteps.values()].map(({ id, job: owner = "", label }): CallStep => ({ id, job: owner, label })));
  const callList = useMemo(() => JSON.parse(callKey) as readonly CallStep[], [callKey]);
  const drawn = useJobDiagram(doc, NO_ISSUES, "right", undefined, callList);
  const diagram = drawn.state === "ready" ? drawn.diagram : NO_JOBS;
  const byId = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph]);
  const openJob = job === undefined ? undefined : byId.get(`job:${job}`);
  const open = (id: string) => {
    setJob(id === job ? undefined : id);
    setStep(undefined);
  };
  const host: CallHost = { ...(shown !== undefined || runs === undefined ? {} : { runs }), ...(onOpenRun === undefined ? {} : { onOpenRun }) };
  const openCall = (node: RunGraphNode) => {
    const [only, more] = callsOfNode(node);
    if (only !== undefined && more === undefined && onOpenRun !== undefined) return onOpenRun(only.run);
    setJob(node.job);
    setStep(node.id);
  };
  const run = graph.run;
  return (
    <figure className="wfb wfb-run">
      <section className="wfb-card" aria-label="The run">
        <div className="wfb-card-head">
          <h3 className="wfb-panel-title">{run.id === undefined ? "No run" : `Run ${run.id.slice(0, 12)}`}</h3>
          <span role="status" aria-live="polite">
            <StateTag state={run.state} />
          </span>
        </div>
        <p className="wfb-note">
          {run.status ?? RUN_STATE_WORDS[run.state]}
          {run.trigger === undefined ? "" : ` · ${run.trigger.kind}`}
          {run.started === undefined ? "" : ` · from ${clockText(run.started)}`}
          {run.ended === undefined ? "" : ` · ${spanText(run.started, run.ended)}`}
          {run.why === undefined ? "" : ` · ${run.why}`}
        </p>
        <label className="wfb-row wfb-run-replay">
          <span>
            Entry {shown ?? entries.length} of {entries.length}
            {shown === undefined ? " (the end)" : ""}
          </span>
          <input type="range" min={0} max={entries.length} value={shown ?? entries.length} onChange={(event) => setAt(Number(event.currentTarget.value))} />
        </label>
        <div className="wfb-row">
          <button type="button" className="wfb-btn" disabled={(shown ?? entries.length) === 0} onClick={() => setAt(Math.max(0, (shown ?? entries.length) - 1))}>
            Back one entry
          </button>
          <button type="button" className="wfb-btn" disabled={shown === undefined} onClick={() => setAt(shown === undefined ? undefined : shown + 1)}>
            Forward one entry
          </button>
          <button type="button" className="wfb-btn" aria-pressed={shown === undefined} onClick={() => setAt(undefined)}>
            Follow the end
          </button>
        </div>
      </section>
      {drawn.state === "loading" ? (
        <p className="wfb-hint" role="status">The diagram loads.</p>
      ) : drawn.state === "failed" ? (
        <p className="wfb-hint" role="alert">
          The diagram did not load.{" "}
          <button type="button" className="wfb-btn" onClick={drawn.retry}>
            Try again
          </button>
        </p>
      ) : diagram.boxes.length === 0 ? (
        <p className="wfb-hint">The record has no job yet.</p>
      ) : (
        <div className="wfb-diagram">
          <svg viewBox={`0 0 ${String(diagram.width)} ${String(diagram.height)}`} width={diagram.width} height={diagram.height} role="group" aria-label={`${String(diagram.boxes.length)} jobs of the run`}>
            {diagram.routes.map((route) => (
              <g key={route.id} className="wfb-need-line">
                <path d={route.d} fill="none" />
                <path d="M -9 -5 L 0 0 L -9 5 z" transform={`translate(${String(route.head.x)} ${String(route.head.y)}) rotate(${String(route.head.angle)})`} />
              </g>
            ))}
            {(diagram.callRoutes ?? []).map((route) => (
              <g key={route.id} className="wfb-need-line wfb-call-line">
                <path d={route.d} fill="none" />
                <path d="M -9 -5 L 0 0 L -9 5 z" transform={`translate(${String(route.head.x)} ${String(route.head.y)}) rotate(${String(route.head.angle)})`} />
              </g>
            ))}
            {diagram.boxes.map((box) => {
              const node = byId.get(`job:${box.id}`);
              const state = node?.state ?? "waiting";
              const span = spanText(node?.started, node?.ended);
              return (
                <g
                  key={box.id}
                  className="wfb-box wfb-run-box"
                  data-state={state}
                  role="button"
                  tabIndex={0}
                  aria-pressed={job === box.id}
                  aria-label={`Job ${box.id}: ${RUN_STATE_WORDS[state]}${span === "" ? "" : `, ${span}`}. Show its steps.`}
                  onClick={() => open(box.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      open(box.id);
                    }
                  }}
                >
                  <rect x={box.x} y={box.y} width={box.w} height={box.h} rx="8" />
                  <text x={box.x + 14} y={box.y + 23} className="wfb-box-id">{box.id}</text>{" "}
                  <text x={box.x + 14} y={box.y + 42} className="wfb-box-meta">
                    {RUN_STATE_WORDS[state]}
                    {span === "" ? "" : `, ${span}`}
                  </text>
                </g>
              );
            })}
            {(diagram.calls ?? []).map((box) => {
              const node = callSteps.get(box.id);
              if (node === undefined) return null;
              const calls = callsOfNode(node);
              const state = stateOfCalls(calls, host);
              const only = calls.length === 1 ? calls[0] : undefined;
              const words = `${callWords(state)}${only === undefined ? `, ${String(calls.length)} runs` : ""}`;
              const action = only === undefined ? "Show its called runs." : onOpenRun === undefined ? "Show its called run." : `Open the called run: ${nameOfCall(only, host)}.`;
              return (
                <g
                  key={box.id}
                  className="wfb-box wfb-run-box wfb-run-call"
                  data-state={state}
                  role="button"
                  tabIndex={0}
                  aria-label={`${box.label}: ${words}. ${action}`}
                  onClick={() => openCall(node)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      openCall(node);
                    }
                  }}
                >
                  <rect x={box.x} y={box.y} width={box.w} height={box.h} rx="25" />
                  <text x={box.x + 20} y={box.y + 21} className="wfb-box-id">{box.label}</text>{" "}
                  <text x={box.x + 20} y={box.y + 38} className="wfb-box-meta">{words}</text>
                </g>
              );
            })}
          </svg>
        </div>
      )}
      {(graph.groups ?? []).map((group) => (
        <section key={group.id} className="wfb-card" aria-label={`The group ${group.name ?? group.id}`}>
          <div className="wfb-card-head">
            <h3 className="wfb-panel-title">{group.name ?? group.id}</h3>
            <StateTag state={group.state} />
          </div>
          <p className="wfb-note">These jobs repeat as one unit: {group.jobs.join(", ")}.</p>
          <Passes passes={group.passes} label={`The passes of the group ${group.name ?? group.id}`} />
        </section>
      ))}
      {openJob === undefined ? null : <JobSteps host={host} graph={graph} job={openJob} open={step} onOpen={(id) => setStep(id === step ? undefined : id)} />}
    </figure>
  );
}
