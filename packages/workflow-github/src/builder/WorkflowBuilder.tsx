import { Fragment, createContext, useContext, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type DragEvent, type JSX, type KeyboardEvent, type ReactNode } from "react";
import {
  BASE_STARTS,
  type Catalog,
  type CatalogChange,
  type CatalogHashes,
  catalogDiff,
  catalogHash,
  catalogOfManifest,
  type CatalogEntry,
  type StartEntry,
  type Starts,
  applyOperation,
  callableEntries,
  checkWorkflow,
  emptyValueOf,
  getIn,
  grantsUnknown,
  jobOutputs,
  outputOfStep,
  type Operation,
  type OperationResult,
  procedureKeysOf,
  workflowChanges,
  proceduresOfCatalog,
  withCatalogs,
  startsHash,
  startsOf,
  typeLabel,
  type RefChoice,
  type ValueType,
  type WorkflowIssue,
} from "@mark1russell7/workflow";
import { canRedo, canUndo, type EditHistory, historyOf, isDirty, mapHistory, markSaved, recordEdit, redo, undo } from "@mark1russell7/coeval/versions";
import { GITHUB_OPERATIONS, checkGitHub, fromGitHub, readText, toGitHub } from "../index.ts";
import {
  GITHUB_STARTS,
  NEW_REPEAT,
  NEW_RETRY,
  PALETTE,
  TIME_UNITS,
  actionStep,
  axisValueOf,
  blockOf,
  matrixAxes,
  matrixRuns,
  jobGroups,
  repeatText,
  retryText,
  withGroupJobs,
  timeText,
  unitOf,
  type AxisValue,
  type TimeUnit,
  expressionText,
  githubJob,
  issuesUnder,
  newGeneralWorkflow,
  newWorkflow,
  pathKey,
  runStep,
  newTrigger,
  startEntryOf,
  startGroups,
  stepPlaces,
  stepProcedure,
  timeZones,
  workflowStepTitle,
  triggerText,
  type Path,
  choicesAt,
  farSources,
  type FarPick,
  type FarSource,
  lastRowLabels,
  modeOfDoc,
  type BuilderMode,
} from "./model.ts";
import { EMPTY_CATALOG, SAMPLE_CATALOG, SAMPLE_STARTS, filterCatalog, groupCatalog, groupOf, loadCatalog, loadHostCatalog, WORKFLOW_GROUP, type CatalogGroup } from "./catalog.ts";
import { NO_JOBS, useJobDiagram } from "./lazy-diagram.ts";
import { NextStarts, homeNextFires, type NextFiresPort } from "./NextStarts.tsx";
import { WORKFLOW_SAMPLES } from "./samples.ts";
import { blankPlaces, STARTERS, startersByTask } from "../starters.ts";
import { type OpenStarter, starterDoc, starterMode } from "./starters.ts";
import { ProposalCard, decideOn } from "./ProposalCard.tsx";
import { StarterFormCard, WorkspaceStarterGroup, useWorkspaceStarters } from "./WorkspaceStarters.tsx";
import { type StarterForm, starterOf } from "./workspace-starters.ts";
import { BLOCK_WORDS, type BlockKind, type BlockOutput, NEW_BLOCK_KINDS, type SimpleBlock, blockOutputs, hiddenParts, jobIds, newBlockStep, outputText, simpleBlocks } from "./simple.ts";
import {
  BUILDER_SPANS,
  LOAD_CHANGE,
  type BuilderEdit,
  type BuilderRunRequest,
  type BuilderRunResult,
  type BuilderTracer,
  type BuilderView,
  type SavedWorkflow,
  type WorkflowBuilderProps,
  type WorkflowStore,
  nameOf,
  savedId as newSavedId,
  secretValuesIn,
} from "./store.ts";
import type { RunEntry } from "@mark1russell7/workflow-runner";

export type { WorkflowBuilderProps } from "./store.ts";

/** The mode of the builder: a general workflow calls procedures of a catalog, and a GitHub workflow is for Actions. */
type Mode = BuilderMode;

/** The type of the data of a drag: the JSON of the expression document that the drop puts in its place. */
const DRAG = "application/x-coeval-block";

/** A selected place: its path and its words. */
/** The tone of a message: a done action, or a problem. The text also tells it, so the color is not the only sign. */
type MessageTone = "done" | "problem";

interface Selection {
  readonly at: Path;
  readonly label: string;
}

interface Builder {
  readonly doc: unknown;
  readonly issues: readonly WorkflowIssue[];
  readonly selected: Selection | undefined;
  readonly select: (selection: Selection | undefined) => void;
  /** This function writes a value at a path, with the operation `set`. */
  readonly put: (at: Path, value: unknown) => void;
  /** This function applies one operation of `GITHUB_OPERATIONS`. It tells the reason of a refusal. */
  readonly apply: (operation: Operation) => OperationResult;
  readonly say: (text: string, tone?: MessageTone) => void;
  readonly mode: Mode;
  readonly catalog: Catalog;
  /** The id of the open workflow in the store or from the prop `workflowId`, or undefined before its first save. The pickers leave out this workflow. */
  readonly self: string | undefined;
  /** The hosts of the workspace, from the props. Undefined: the builder does not compare hosts. */
  readonly hosts: readonly string[] | undefined;
  /** The keys of the procedures that change data in workspaces that the catalog does not name. The check cannot check their grants. */
  readonly unchecked: ReadonlySet<string>;
  /** The port of the next fire times of a cron line: the one of the props, or the cron home. */
  readonly nextFires: NextFiresPort;
}

const BuilderContext = createContext<Builder | undefined>(undefined);

function useBuilder(): Builder {
  const builder = useContext(BuilderContext);
  if (builder === undefined) throw new Error("A part of the builder is outside the builder.");
  return builder;
}

const isRec = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null && !Array.isArray(value);
const keysOf = (value: unknown): string[] => (isRec(value) ? Object.keys(value) : []);
const same = (a: Path | undefined, b: Path): boolean => a !== undefined && pathKey(a) === pathKey(b);
const reducedMotion = (): boolean => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** This function reads the document of a drop, or `undefined` for a drag of something else. */
function dropped(event: DragEvent): unknown {
  const data = event.dataTransfer.getData(DRAG);
  if (data === "") return undefined;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return undefined;
  }
}

/** This function starts a drag of an expression document. */
function dragOf(doc: unknown) {
  return (event: DragEvent) => {
    event.dataTransfer.setData(DRAG, JSON.stringify(doc));
    event.dataTransfer.effectAllowed = "copy";
  };
}

/** The problems of a place, as a short list. */
function Problems({ at, exact = false }: { readonly at: Path; readonly exact?: boolean }) {
  const { issues, apply, say } = useBuilder();
  const found = issuesUnder(issues, at).filter((issue) => !exact || issue.at.length === at.length);
  if (found.length === 0) return null;
  return (
    <ul className="wfb-problems">
      {found.map((issue, index) => (
        <li key={index} data-level={issue.level}>
          <span className="wfb-problem-mark" aria-hidden="true">{issue.level === "error" ? "!" : "?"}</span>
          {issue.message}
          {issue.code === "script-injection" ? (
            <button
              type="button"
              className="wfb-btn"
              data-variant="primary"
              onClick={() => {
                if (apply({ op: "moveToEnv", at: issue.at }).ok) say("The values are in env now. The script reads the variables.", "done");
              }}
            >
              Move the values to env
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * One block of an expression, and the blocks in it. Each block has a handle: select it, then pick a block or a value
 * of the tray. A drop of a block or a value on the block replaces it.
 */
function BlockView({ at, label }: { readonly at: Path; readonly label: string }) {
  const { doc, selected, select, put } = useBuilder();
  const value = getIn(doc, at);
  const block = blockOf(value);
  const chosen = same(selected?.at, at);
  const text = expressionText(value);
  const child = (slot: { readonly at: Path; readonly label: string }) => <BlockView key={pathKey(slot.at)} at={[...at, ...slot.at]} label={`${label}, ${slot.label}`} />;
  let body: ReactNode;
  switch (block.shape) {
    case "text":
      body = <input className="wfb-lit" value={block.value} aria-label={label} size={Math.min(40, Math.max(4, block.value.length + 1))} onChange={(event) => put([...at, ...block.valueAt], event.target.value)} />;
      break;
    case "number":
      body = <input className="wfb-lit" type="number" value={block.value} aria-label={label} onChange={(event) => put([...at, ...block.valueAt], Number(event.target.value))} />;
      break;
    case "bool":
      body = (
        <button type="button" className="wfb-bool" aria-pressed={block.value} aria-label={`${label}: ${block.value ? "yes" : "no"}`} onClick={() => put([...at, ...block.valueAt], !block.value)}>
          {block.value ? "yes" : "no"}
        </button>
      );
      break;
    case "empty":
      body = <span className="wfb-empty">empty</span>;
      break;
    case "ref":
      body = <span className="wfb-ref">{block.label}</span>;
      break;
    case "secret":
      body = (
        <>
          <span className="wfb-secret-mark">secret</span>
          <input className="wfb-lit" value={block.name} aria-label={`${label}: the name of the secret`} size={Math.max(4, block.name.length + 1)} onChange={(event) => put([...at, "value"], event.target.value.toUpperCase().replaceAll(/[^A-Z0-9_]/g, "_"))} />
        </>
      );
      break;
    case "op": {
      const list = block.op === "and" || block.op === "or";
      const add = list ? (
        <button type="button" className="wfb-mini" aria-label={`Add a part to ${label}`} onClick={() => put([...at, "value", block.slots.length], true)}>
          +
        </button>
      ) : null;
      if (block.infix) {
        body = (
          <>
            {block.slots.map((slot, index) => (
              <span key={index} className="wfb-infix-part">
                {index > 0 ? <span className="wfb-op">{block.label}</span> : null}
                {child(slot)}
              </span>
            ))}
            {add}
          </>
        );
      } else {
        body = (
          <>
            <span className="wfb-op">{block.label}</span>
            {block.slots.map(child)}
          </>
        );
      }
      break;
    }
    case "template":
      body = (
        <>
          <span className="wfb-op">text</span>
          {block.slots.map(child)}
          <button type="button" className="wfb-mini" aria-label={`Add a piece to ${label}`} onClick={() => put([...at, "value", block.slots.length], "")}>
            +
          </button>
        </>
      );
      break;
    case "code":
      body = <code className="wfb-code">{block.text}</code>;
      break;
  }
  return (
    <span
      className="wfb-block"
      data-shape={block.shape}
      data-op={block.shape === "op" ? block.op : undefined}
      data-selected={chosen ? "" : undefined}
      data-path={pathKey(at)}
      title={text}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes(DRAG)) event.preventDefault();
      }}
      onDrop={(event) => {
        const next = dropped(event);
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        put(at, next);
      }}
    >
      <button type="button" className="wfb-handle" aria-pressed={chosen} aria-label={`Change ${label}${text === undefined ? "" : `: ${text}`}`} onClick={() => select(chosen ? undefined : { at, label })}>
        <svg viewBox="0 0 6 12" width="6" height="12" aria-hidden="true">
          <circle cx="1.5" cy="2" r="1.1" /><circle cx="4.5" cy="2" r="1.1" /><circle cx="1.5" cy="6" r="1.1" /><circle cx="4.5" cy="6" r="1.1" /><circle cx="1.5" cy="10" r="1.1" /><circle cx="4.5" cy="10" r="1.1" />
        </svg>
      </button>
      {body}
    </span>
  );
}

/** This function tells if a path is a place or a part in it. */
const isUnder = (place: Path, at: Path): boolean => at.length >= place.length && same(at.slice(0, place.length), place);

/** A place of an expression: its label, its blocks, the tray while a value of the place is selected, and its problems. */
function Place({ at, label, onRemove }: { readonly at: Path; readonly label: string; readonly onRemove?: () => void }) {
  const { selected } = useBuilder();
  return (
    <div className="wfb-place">
      <div className="wfb-place-row">
        <span className="wfb-place-label">{label}</span>
        <BlockView at={at} label={label} />
        {onRemove === undefined ? null : (
          <button type="button" className="wfb-mini" aria-label={`Remove ${label}`} onClick={onRemove}>
            ×
          </button>
        )}
      </div>
      {selected !== undefined && isUnder(at, selected.at) ? <Tray selected={selected} /> : null}
      <Problems at={at} />
    </div>
  );
}

/** The values of one other job or workflow: a fold with its picks. Each pick tells the edits that it makes. */
function FarValues({ source, onPick }: { readonly source: FarSource; readonly onPick: (pick: FarPick) => void }) {
  return (
    <details className="wfb-far">
      <summary>
        {source.title}
        <span className="wfb-tag">
          {source.picks.length} {source.picks.length === 1 ? "value" : "values"}
        </span>
      </summary>
      <ul className="wfb-far-list" aria-label={`The values of ${source.title.charAt(0).toLowerCase()}${source.title.slice(1)}`}>
        {source.picks.map((pick) => (
          <li key={pick.label}>
            <button type="button" className="wfb-chip" data-kind="ref" onClick={() => onPick(pick)}>
              {pick.label}
              {pick.type === undefined ? null : <span className="wfb-chip-type">{typeLabel(pick.type)}</span>}
            </button>
            <span className="wfb-far-edits">Also: {pick.edits.join(", ")}.</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * The tray of blocks and values. It puts a block in the selected value, or a person drags a block to a place. It shows
 * only while a value is selected, in the place of that value. It has its own space in the form, thus it covers no row.
 */
function Tray({ selected }: { readonly selected: Selection }) {
  const { doc, select, put, apply, say, mode, catalog, self } = useBuilder();
  const tray = useRef<HTMLElement>(null);
  // A value at the bottom of the screen opens its tray below the edge. The smallest scroll that shows the tray follows.
  useEffect(() => tray.current?.scrollIntoView({ block: "nearest" }), []);
  // In the general mode, the catalog gives the output of each earlier step and the type of each value.
  const choices: readonly RefChoice[] = choicesAt(doc, selected.at, mode, mode === "general" ? catalog : undefined);
  const groups = [...new Set(PALETTE.map((item) => item.group))];
  const valueGroups = [...new Set(choices.map((choice) => choice.group))];
  const far = useMemo(() => farSources(doc, selected.at, mode, catalog, self), [doc, selected.at, mode, catalog, self]);
  const pick = (value: unknown) => put(selected.at, value);
  const lastRow = useMemo(() => lastRowLabels(doc, selected.at, mode, catalog), [doc, selected.at, mode, catalog]);
  /** This function takes a value of another job or workflow. The operation makes its edits and writes the reference. */
  const take = (from: FarPick): void => {
    if (!apply(from.operation).ok) return;
    if (from.moved !== undefined) select({ at: from.moved, label: selected.label });
    say(`Took ${from.label}: ${from.edits.join(", ")}.`, "done");
  };
  return (
    <section ref={tray} className="wfb-tray" data-open="" aria-label="Blocks and values">
      <div className="wfb-tray-head">
        <p className="wfb-tray-title" aria-live="polite">
          Put a block in <strong>{selected.label}</strong>
        </p>
        <button type="button" className="wfb-btn" aria-label="Close the blocks" onClick={() => select(undefined)}>
          ✕ Close
        </button>
      </div>
      <div className="wfb-tray-body">
        <div className="wfb-tray-group">
          <span className="wfb-bar-label">This value</span>
          <button type="button" className="wfb-chip" onClick={() => pick({ type: ["ops", "not"], value: [getIn(doc, selected.at) ?? true] })}>
            put it in not
          </button>
          <button type="button" className="wfb-chip" onClick={() => pick("")}>
            empty it
          </button>
        </div>
        {valueGroups.map((group) => (
          <div key={`v-${group}`} className="wfb-tray-group">
            <span className="wfb-bar-label">{group}</span>
            {choices
              .filter((choice) => choice.group === group)
              .map((choice) => (
                <button key={choice.label} type="button" className="wfb-chip" data-kind="ref" draggable onDragStart={dragOf(choice.doc)} onClick={() => pick(choice.doc)}>
                  {choice.label}
                  {choice.type === undefined ? null : <span className="wfb-chip-type">{typeLabel(choice.type)}</span>}
                  {lastRow.has(choice.label) ? <LastRow /> : null}
                </button>
              ))}
          </div>
        ))}
        {far.length === 0 ? null : (
          <div className="wfb-tray-group">
            <span className="wfb-bar-label">From another job or workflow</span>
            <div className="wfb-far-sources">
              {far.map((source) => (
                <FarValues key={source.key} source={source} onPick={take} />
              ))}
            </div>
          </div>
        )}
        {groups.map((group) => (
          <div key={group} className="wfb-tray-group">
            <span className="wfb-bar-label">{group}</span>
            {PALETTE.filter((item) => item.group === group).map((item) => (
              <button
                key={item.id}
                type="button"
                className="wfb-chip"
                data-kind={item.id === "secret" ? "secret" : item.group === "Status" ? "status" : "block"}
                draggable
                onDragStart={dragOf(item.make())}
                onClick={() => pick(item.make())}
              >
                {item.label}
              </button>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

/** The mark of a value of a job with a matrix. The runner keeps one value for the job, from the last row. */
function LastRow() {
  return (
    <span className="wfb-chip-row" title="The job has a matrix. The value comes from its last row only.">
      last row
    </span>
  );
}

/** A condition: a place, or a button that adds one. */
function Condition({ at, label }: { readonly at: Path; readonly label: string }) {
  const { doc, put, select } = useBuilder();
  if (getIn(doc, at) === undefined) {
    return (
      <button
        type="button"
        className="wfb-add"
        onClick={() => {
          put(at, true);
          select({ at, label });
        }}
      >
        + Add a condition
      </button>
    );
  }
  return <Place at={at} label={label} onRemove={() => put(at, undefined)} />;
}

/** A field that adds a named place, for example a new input of an action. */
/** The named values of a scope: the env or the outputs of the workflow or of a job. Each name has a value place. */
function NamedValues({ at, what, title }: { readonly at: Path; readonly what: string; readonly title: string }) {
  const { doc, put } = useBuilder();
  const names = keysOf(getIn(doc, at));
  return (
    <div className="wfb-values" role="group" aria-label={title}>
      <span className="wfb-place-label">{title}</span>
      {names.map((name) => (
        <Place key={name} at={[...at, name]} label={`${what} ${name}`} onRemove={() => put([...at, name], undefined)} />
      ))}
      <AddNamed what={what} onAdd={(name) => put([...at, name], "")} />
      <Problems at={at} />
    </div>
  );
}

/** The types of an input of a workflow, and their words. */
const INPUT_TYPES: readonly { readonly id: string; readonly label: string }[] = [
  { id: "string", label: "text" },
  { id: "number", label: "number" },
  { id: "boolean", label: "yes or no" },
  { id: "choice", label: "one of a list" },
];

/** The inputs of the workflow: the type, the options and the description of each. A step reads one as `inputs.<name>`. */
function WorkflowInputs() {
  const { doc, put } = useBuilder();
  const at: Path = ["value", "inputs"];
  const names = keysOf(getIn(doc, at));
  return (
    <div className="wfb-values" role="group" aria-label="The inputs of the workflow">
      <span className="wfb-place-label">Inputs</span>
      {names.map((name) => {
        const type = String(getIn(doc, [...at, name, "type"]) ?? "string");
        const options = getIn(doc, [...at, name, "options"]);
        const description = getIn(doc, [...at, name, "description"]);
        return (
          <div key={name} className="wfb-input-row" data-path={pathKey([...at, name])}>
            <code>inputs.{name}</code>
            <label className="wfb-field">
              <span>Type</span>
              <select value={type} aria-label={`The type of the input ${name}`} onChange={(event) => put([...at, name, "type"], event.target.value)}>
                {INPUT_TYPES.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            {type === "choice" ? (
              <label className="wfb-field">
                <span>Options</span>
                <input
                  className="wfb-lit"
                  value={Array.isArray(options) ? options.join(", ") : ""}
                  placeholder="latest, next"
                  aria-label={`The options of the input ${name}, with commas`}
                  onChange={(event) => put([...at, name, "options"], event.target.value.split(",").map((item) => item.trim()).filter((item) => item !== ""))}
                />
              </label>
            ) : null}
            <label className="wfb-field">
              <span>Description</span>
              <input
                className="wfb-lit"
                value={typeof description === "string" ? description : ""}
                aria-label={`The description of the input ${name}`}
                onChange={(event) => put([...at, name, "description"], event.target.value === "" ? undefined : event.target.value)}
              />
            </label>
            <button type="button" className="wfb-btn" aria-label={`Remove the input ${name}`} onClick={() => put([...at, name], undefined)}>
              Remove
            </button>
          </div>
        );
      })}
      <AddNamed what="input" onAdd={(name) => put([...at, name], { type: "string" })} />
    </div>
  );
}

/** The fields of the output of a step, from the catalog: a step after it reads each one as `steps.<id>.<field>`. */
function StepOutput({ id, output }: { readonly id: string; readonly output: ValueType }) {
  const fields = output.kind === "record" ? Object.entries(output.fields) : [];
  return (
    <p className="wfb-note wfb-output">
      A later step reads the output as <code>steps.{id}</code>
      {fields.length === 0 ? (
        <>
          : {typeLabel(output)}.
        </>
      ) : (
        <>
          . Its fields:{" "}
          {fields.map(([name, field], index) => (
            <span key={name}>
              {index === 0 ? "" : ", "}
              <code>{name}</code> ({typeLabel(field.type)})
            </span>
          ))}
          .
        </>
      )}
    </p>
  );
}

function AddNamed({ what, onAdd }: { readonly what: string; readonly onAdd: (name: string) => void }) {
  const [name, setName] = useState("");
  return (
    <form
      className="wfb-add-named"
      onSubmit={(event) => {
        event.preventDefault();
        const clean = name.trim();
        if (clean !== "") onAdd(clean);
        setName("");
      }}
    >
      <input className="wfb-lit" value={name} placeholder={`new ${what}`} aria-label={`The name of a new ${what}`} onChange={(event) => setName(event.target.value)} />
      <button type="submit" className="wfb-add">
        + Add
      </button>
    </form>
  );
}

/**
 * A time limit in seconds, shown in a unit. An empty amount removes the limit. The unit stays as the person chose it,
 * thus 60 minutes does not jump to 1 hour while the person types.
 */
function TimeLimit({ at, label, units = TIME_UNITS }: { readonly at: Path; readonly label: string; readonly units?: readonly TimeUnit[] }) {
  const { doc, put } = useBuilder();
  const value = getIn(doc, at);
  const seconds = typeof value === "number" ? value : undefined;
  const first = units.find((unit) => unit.id === "min") ?? units[0] ?? TIME_UNITS[0];
  const [unitId, setUnitId] = useState(() => (seconds === undefined ? first?.id : units.find((unit) => unit.id === unitOf(seconds).id)?.id) ?? first?.id);
  const unit = units.find((one) => one.id === unitId) ?? first;
  const shown = seconds === undefined || unit === undefined ? "" : String(seconds / unit.seconds);
  const [draft, setDraft] = useState(shown);
  // An undo or a redo changes the value under the field. The field then shows the new value, unless the text already gives it.
  const [seen, setSeen] = useState(seconds);
  if (!Object.is(seen, seconds)) {
    setSeen(seconds);
    const typed = draft.trim() === "" ? undefined : Number(draft) * (unit?.seconds ?? 1);
    if (typed === undefined ? seconds !== undefined : seconds === undefined || Math.abs(typed - seconds) > 0.001) setDraft(shown);
  }
  const read = (text: string, per: number) => {
    setDraft(text);
    if (text.trim() === "") return put(at, undefined);
    const amount = Number(text);
    if (Number.isFinite(amount) && amount >= 0) put(at, Math.round(amount * per * 1000) / 1000);
  };
  return (
    <div className="wfb-time" role="group" aria-label={label}>
      <span className="wfb-place-label">{label}</span>
      <input
        className="wfb-lit wfb-amount"
        type="number"
        min={0}
        step="any"
        inputMode="decimal"
        placeholder="none"
        aria-label={`${label}: the amount`}
        value={draft}
        onChange={(event) => read(event.target.value, unit?.seconds ?? 1)}
        onBlur={() => setDraft(shown)}
      />
      {units.length > 1 ? (
        <select
          className="wfb-select"
          aria-label={`${label}: the unit`}
          value={unit?.id}
          onChange={(event) => {
            const next = units.find((one) => one.id === event.target.value);
            if (next === undefined) return;
            setUnitId(next.id);
            if (draft.trim() !== "") read(draft, next.seconds);
          }}
        >
          {units.map((one) => (
            <option key={one.id} value={one.id}>
              {one.many}
            </option>
          ))}
        </select>
      ) : (
        <span className="wfb-unit">{unit?.many}</span>
      )}
      <Problems at={at} />
    </div>
  );
}

/** The values of one axis of a matrix, as chips. A field adds values: a comma between values adds each one. */
function AxisValues({ at, name, values }: { readonly at: Path; readonly name: string; readonly values: readonly AxisValue[] }) {
  const { put } = useBuilder();
  const [text, setText] = useState("");
  const add = () => {
    const added = text
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "")
      .map(axisValueOf);
    if (added.length > 0) put(at, [...values, ...added.filter((value) => !values.includes(value))]);
    setText("");
  };
  return (
    <div className="wfb-axis" role="group" aria-label={`The values of the axis ${name}`}>
      <span className="wfb-axis-name">{name}</span>
      {values.map((value, index) => (
        <span key={index} className="wfb-trigger">
          {typeof value === "string" ? value : <code>{String(value)}</code>}
          <button type="button" className="wfb-mini" aria-label={`Remove the value ${String(value)} of the axis ${name}`} onClick={() => put(at, values.filter((_, other) => other !== index))}>
            ×
          </button>
        </span>
      ))}
      <input
        className="wfb-lit wfb-axis-input"
        value={text}
        placeholder={values.length === 0 ? "values, with commas" : "+ value"}
        aria-label={`A new value of the axis ${name}`}
        onChange={(event) => setText(event.target.value)}
        onBlur={add}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            add();
          }
        }}
      />
      <button type="button" className="wfb-mini" aria-label={`Remove the axis ${name}`} onClick={() => put(at, undefined)}>
        ×
      </button>
    </div>
  );
}

/**
 * The matrix of a job: the job runs one time for each combination of the values of its axes. An axis that is an
 * expression, `include` and `exclude` show as blocks.
 */
function MatrixEditor({ job }: { readonly job: string }) {
  const { doc, put } = useBuilder();
  const at: Path = ["value", "jobs", job, "value", "matrix"];
  const matrix = getIn(doc, at);
  const jobDoc = getIn(doc, ["value", "jobs", job]);
  if (matrix === undefined) {
    return (
      <button type="button" className="wfb-add" onClick={() => put(at, { type: "matrix", value: { axes: {} } })}>
        + Run it for each value of a list
      </button>
    );
  }
  if (getIn(matrix, ["type"]) !== "matrix") return <Place at={at} label="Matrix" onRemove={() => put(at, undefined)} />;
  const axes = matrixAxes(jobDoc);
  const runs = matrixRuns(jobDoc);
  const parallel = getIn(matrix, ["value", "parallel"]);
  return (
    <div className="wfb-matrix" role="group" aria-label={`The matrix of the job ${job}`}>
      <div className="wfb-row">
        <span className="wfb-place-label">For each value</span>
        {runs === undefined ? null : (
          <span className="wfb-tag">
            {runs} {runs === 1 ? "run" : "runs"}
          </span>
        )}
        <button type="button" className="wfb-mini" aria-label={`Remove the matrix of the job ${job}`} onClick={() => put(at, undefined)}>
          ×
        </button>
      </div>
      {axes.map((axis) =>
        axis.values === undefined ? (
          <Place key={axis.name} at={[...at, "value", "axes", axis.name]} label={`axis ${axis.name}`} onRemove={() => put([...at, "value", "axes", axis.name], undefined)} />
        ) : (
          <AxisValues key={axis.name} at={[...at, "value", "axes", axis.name]} name={axis.name} values={axis.values} />
        ),
      )}
      {(["include", "exclude"] as const).map((part) =>
        getIn(matrix, ["value", part]) === undefined ? null : <Place key={part} at={[...at, "value", part]} label={part} onRemove={() => put([...at, "value", part], undefined)} />,
      )}
      <AddNamed what="axis" onAdd={(name) => put([...at, "value", "axes", name], [])} />
      <label className="wfb-time">
        <span className="wfb-place-label">At most at the same time</span>
        <input
          className="wfb-lit wfb-amount"
          type="number"
          min={1}
          step={1}
          placeholder="all"
          value={typeof parallel === "number" ? parallel : ""}
          onChange={(event) => {
            const count = Number(event.target.value);
            put([...at, "value", "parallel"], event.target.value === "" || !Number.isInteger(count) || count < 1 ? undefined : count);
          }}
        />
      </label>
      <Problems at={at} exact />
    </div>
  );
}

/** The retry rule of a step: the tries, the first wait, the factor of each next wait, and the longest wait. */
function RetryEditor({ at }: { readonly at: Path }) {
  const { doc, put } = useBuilder();
  const retry = getIn(doc, at);
  if (retry === undefined) {
    return (
      <button type="button" className="wfb-add" onClick={() => put(at, { ...NEW_RETRY })}>
        + Try again after a failure
      </button>
    );
  }
  const number = (key: string, label: string, min: number, max?: number, whole = false) => {
    const value = getIn(retry, [key]);
    return (
      <label className="wfb-time">
        <span className="wfb-place-label">{label}</span>
        <input
          className="wfb-lit wfb-amount"
          type="number"
          min={min}
          max={max}
          step={whole ? 1 : "any"}
          value={typeof value === "number" ? value : ""}
          placeholder={key === "cap" ? "none" : undefined}
          onChange={(event) => {
            const read = Number(event.target.value);
            put([...at, key], event.target.value === "" && key !== "tries" ? undefined : Number.isFinite(read) ? read : undefined);
          }}
        />
      </label>
    );
  };
  return (
    <div className="wfb-retry" role="group" aria-label="Try again after a failure">
      <div className="wfb-row">
        <span className="wfb-place-label">Try again</span>
        {number("tries", "Tries", 1, undefined, true)}
        {number("delay", "First wait (s)", 0)}
        {number("factor", "Factor", 0)}
        {number("cap", "Longest wait (s)", 0)}
        <button type="button" className="wfb-mini" aria-label="Do not try again" onClick={() => put(at, undefined)}>
          ×
        </button>
      </div>
      <p className="wfb-note">{retryText(retry)}</p>
      <Problems at={at} />
    </div>
  );
}

/**
 * The repeat rule of a step (D254) or of a group of jobs (D361). It has the condition, the limits, the wait between two
 * passes and the value for the next pass. A workflow of GitHub Actions cannot repeat. The part tells it before and during the edit.
 */
function RepeatEditor({ at, what, name }: { readonly at: Path; readonly what: string; readonly name: string }) {
  const { doc, put, select, mode } = useBuilder();
  const repeat = getIn(doc, at);
  const until = `End the loop of ${name} when`;
  if (repeat === undefined) {
    return (
      <button
        type="button"
        className="wfb-add"
        onClick={() => {
          put(at, { ...NEW_REPEAT });
          select({ at: [...at, "until"], label: until });
        }}
      >
        + Repeat until a condition
      </button>
    );
  }
  const passes = getIn(repeat, ["passes"]);
  const carry = [...at, "carry"];
  const carryLabel = `The value of ${name} for the next pass`;
  return (
    <div className="wfb-retry wfb-repeat" role="group" aria-label={`Repeat ${name}`}>
      <div className="wfb-row">
        <span className="wfb-place-label">Repeat</span>
        <label className="wfb-time">
          <span className="wfb-place-label">Most passes</span>
          <input
            className="wfb-lit wfb-amount"
            type="number"
            min={1}
            step={1}
            placeholder="none"
            value={typeof passes === "number" ? passes : ""}
            onChange={(event) => put([...at, "passes"], event.target.value === "" ? undefined : Number(event.target.value))}
          />
        </label>
        <button type="button" className="wfb-mini" aria-label={`Do not repeat ${name}`} onClick={() => put(at, undefined)}>
          ×
        </button>
      </div>
      <Place at={[...at, "until"]} label={until} />
      <TimeLimit at={[...at, "every"]} label="Time between two passes" />
      <TimeLimit at={[...at, "within"]} label="Time limit of all the passes" />
      {getIn(repeat, ["carry"]) === undefined ? (
        <button
          type="button"
          className="wfb-add"
          onClick={() => {
            put(carry, { type: "ref", value: ["names", "pass", "number"] });
            select({ at: carry, label: carryLabel });
          }}
        >
          + Give a value to the next pass
        </button>
      ) : (
        <Place at={carry} label={carryLabel} onRemove={() => put(carry, undefined)} />
      )}
      <p className="wfb-note">{repeatText(repeat, what)}</p>
      {mode === "general" ? <p className="wfb-note">A workflow of GitHub Actions cannot have this rule, because GitHub Actions has no loop.</p> : null}
      <Problems at={at} exact />
      <Problems at={[...at, "passes"]} />
    </div>
  );
}

/** The groups of jobs that repeat as one unit (D361). Each group has its jobs as buttons, and its repeat rule. */
function JobGroups({ jobs }: { readonly jobs: readonly string[] }) {
  const { doc, put, select } = useBuilder();
  const groups = jobGroups(doc);
  const at: Path = ["value", "groups"];
  const grouped = new Map(groups.flatMap((group) => group.jobs.map((job) => [job, group.id] as const)));
  const add = (): void => {
    let count = 1;
    while (groups.some((group) => group.id === `loop${String(count)}`)) count += 1;
    const id = `loop${String(count)}`;
    const free = jobs.find((job) => !grouped.has(job));
    if (free === undefined) return;
    put(at, withGroupJobs(doc, id, [free]));
    select({ at: [...at, id, "repeat", "until"], label: `End the loop of the group ${id} when` });
  };
  return (
    <>
      {groups.map((group) => (
        <div key={group.id} className="wfb-values wfb-group" role="group" aria-label={`The group ${group.id}`}>
          <div className="wfb-row wfb-needs">
            <span className="wfb-place-label">The group {group.id} repeats</span>
            {jobs.map((job) => {
              const on = group.jobs.includes(job);
              const other = grouped.get(job);
              return (
                <button
                  key={job}
                  type="button"
                  className="wfb-need"
                  aria-pressed={on}
                  disabled={!on && other !== undefined}
                  title={!on && other !== undefined ? `The job ${job} is in the group ${other}.` : undefined}
                  onClick={() => put(at, withGroupJobs(doc, group.id, on ? group.jobs.filter((one) => one !== job) : [...group.jobs, job]))}
                >
                  {job}
                </button>
              );
            })}
            <button type="button" className="wfb-mini" aria-label={`Remove the group ${group.id}`} onClick={() => put(at, withGroupJobs(doc, group.id, undefined))}>
              ×
            </button>
          </div>
          <Problems at={[...at, group.id, "jobs"]} />
          <Problems at={[...at, group.id]} exact />
          <RepeatEditor at={[...at, group.id, "repeat"]} what="The group" name={`the group ${group.id}`} />
        </div>
      ))}
      <button type="button" className="wfb-add" disabled={jobs.every((job) => grouped.has(job))} onClick={add}>
        + Repeat a group of jobs
      </button>
    </>
  );
}

/** The words of the run rules of a job or a step that are set, for the summary of their part. */
function rulesText(rules: readonly (string | undefined)[]): string {
  const set = rules.filter((rule): rule is string => rule !== undefined);
  return set.length === 0 ? "none" : set.join(" · ");
}

/** GitHub keeps a time limit in minutes. */
const MINUTES_ONLY: readonly TimeUnit[] = TIME_UNITS.filter((unit) => unit.id === "min");

/** The run rules of a step: its time limit, its retry rule (only in the general mode) and the continue of the job after a failure. */
function StepRules({ at, step, mode }: { readonly at: Path; readonly step: unknown; readonly mode: Mode }) {
  const { put, issues } = useBuilder();
  const timeout = getIn(step, ["value", "timeout"]);
  const retry = getIn(step, ["value", "retry"]);
  const repeat = getIn(step, ["value", "repeat"]);
  const passes = getIn(repeat, ["passes"]);
  const goOn = getIn(step, ["value", "continue"]) === true;
  const tries = getIn(retry, ["tries"]);
  const summary = rulesText([
    typeof timeout === "number" ? `time limit ${timeText(timeout)}` : undefined,
    retry === undefined ? undefined : `${typeof tries === "number" ? String(tries) : "?"} tries`,
    repeat === undefined ? undefined : typeof passes === "number" ? `repeats, at most ${String(passes)} ${passes === 1 ? "pass" : "passes"}` : "repeats",
    goOn ? "the job continues after a failure" : undefined,
  ]);
  const problem = (["timeout", "retry", "repeat", "continue"] as const).some((key) => issuesUnder(issues, [...at, "value", key]).length > 0);
  return (
    <details className="wfb-rules" open={problem || undefined}>
      <summary>
        <span className="wfb-place-label">Run rules</span> <span className="wfb-rules-set">{summary}</span>
      </summary>
      <TimeLimit at={[...at, "value", "timeout"]} label="Time limit" units={mode === "github" ? MINUTES_ONLY : TIME_UNITS} />
      {mode === "general" || retry !== undefined ? <RetryEditor at={[...at, "value", "retry"]} /> : null}
      {mode === "general" || repeat !== undefined ? <RepeatEditor at={[...at, "value", "repeat"]} what="The step" name={`the step ${workflowStepTitle(step)}`} /> : null}
      <label className="wfb-check">
        <input type="checkbox" checked={goOn} onChange={(event) => put([...at, "value", "continue"], event.target.checked ? true : undefined)} />
        The job continues after a failure of this step
      </label>
    </details>
  );
}

/** The run rules of a job: its time limit and its matrix. A general job runs with the grants of its workspace and needs no runner label. */
function JobRules({ id, job, mode }: { readonly id: string; readonly job: unknown; readonly mode: Mode }) {
  const { doc, issues } = useBuilder();
  const at: Path = ["value", "jobs", id];
  const timeout = getIn(job, ["value", "timeout"]);
  const runs = matrixRuns(job);
  const summary = rulesText([
    typeof timeout === "number" ? `time limit ${timeText(timeout)}` : undefined,
    getIn(job, ["value", "matrix"]) === undefined ? undefined : runs === undefined ? "a matrix" : `${String(runs)} ${runs === 1 ? "run" : "runs"}`,
  ]);
  const problem = (["timeout", "matrix"] as const).some((key) => issuesUnder(issues, [...at, "value", key]).length > 0);
  const workspace = getIn(doc, ["value", "workspace"]);
  return (
    <details className="wfb-rules" open={problem || undefined}>
      <summary>
        <span className="wfb-place-label">Run rules</span> <span className="wfb-rules-set">{summary}</span>
      </summary>
      <TimeLimit at={[...at, "value", "timeout"]} label="Time limit of the job" units={mode === "github" ? MINUTES_ONLY : TIME_UNITS} />
      <MatrixEditor job={id} />
      {mode === "general" ? <p className="wfb-note">The job runs with the grants of the workspace {typeof workspace === "string" ? workspace : "of the workflow"}. It needs no runner label.</p> : null}
    </details>
  );
}

/** One step of a job. */
function StepCard({ job, index, count, open }: { readonly job: string; readonly index: number; readonly count: number; readonly open: boolean }) {
  const { doc, issues, put, apply, say, catalog, mode, unchecked } = useBuilder();
  const at: Path = ["value", "jobs", job, "value", "steps", index];
  const step = getIn(doc, at);
  const procedure = stepProcedure(step);
  const kind = procedure === undefined ? getIn(step, ["value", "do", "type", 1]) : "procedure";
  const entry = procedure === undefined ? undefined : catalog.entries.find((item) => item.key === procedure);
  const output = outputOfStep(step, entry?.output);
  const errors = issuesUnder(issues, at).length;
  const title = workflowStepTitle(step);
  const script = getIn(step, ["value", "do", "value", "script"]);
  return (
    <li className="wfb-step" data-path={pathKey(at)}>
      <details open={open}>
        <summary>
          <span className="wfb-step-kind" data-kind={kind === "action" || kind === "procedure" ? kind : "script"}>{kind === "run" ? "script" : String(kind)}</span>
          <span className="wfb-step-title">{title}</span>
          {procedure !== undefined && unchecked.has(procedure) ? <GrantsMark /> : null}
          {errors > 0 ? <span className="wfb-count">{errors} {errors === 1 ? "problem" : "problems"}</span> : null}
        </summary>
        <div className="wfb-step-body">
          <div className="wfb-row">
            <button type="button" className="wfb-btn" disabled={index === 0} aria-label={`Move the step ${title} up`} onClick={() => apply({ op: "moveStep", job, from: index, to: index - 1 })}>
              ↑ Up
            </button>
            <button type="button" className="wfb-btn" disabled={index === count - 1} aria-label={`Move the step ${title} down`} onClick={() => apply({ op: "moveStep", job, from: index, to: index + 1 })}>
              ↓ Down
            </button>
            <button type="button" className="wfb-btn" aria-label={`Remove the step ${title}`} onClick={() => apply({ op: "removeStep", job, index })}>
              Remove
            </button>
          </div>
          <label className="wfb-field">
            <span>Name</span>
            <input className="wfb-lit" value={String(getIn(step, ["value", "name"]) ?? "")} onChange={(event) => put([...at, "value", "name"], event.target.value === "" ? undefined : event.target.value)} />
          </label>
          {kind === "action" ? (
            <label className="wfb-field">
              <span>Action</span>
              <input className="wfb-lit" value={String(getIn(step, ["value", "do", "value", "uses"]) ?? "")} onChange={(event) => put([...at, "value", "do", "value", "uses"], event.target.value)} />
            </label>
          ) : null}
          {kind === "run" && typeof script === "string" ? (
            <label className="wfb-field">
              <span>Script</span>
              <textarea
                className="wfb-script"
                value={script}
                rows={Math.min(8, script.split("\n").length + 1)}
                onChange={(event) => put([...at, "value", "do", "value", "script"], event.target.value)}
                onBlur={(event) => {
                  const read = readText(event.target.value);
                  if (read.value !== event.target.value) put([...at, "value", "do", "value", "script"], read.value);
                  if (read.problems.length > 0) say(read.problems.join(" "));
                }}
              />
            </label>
          ) : null}
          {kind === "run" && typeof script !== "string" ? <Place at={[...at, "value", "do", "value", "script"]} label="Script" /> : null}
          {kind === "run" && typeof script === "string" ? <Problems at={[...at, "value", "do", "value", "script"]} /> : null}
          <Condition at={[...at, "value", "if"]} label={`Run the step ${title} only when`} />
          <StepRules at={at} step={step} mode={mode} />
          {stepPlaces(step).map((place) => (
            <Place key={pathKey(place.at)} at={[...at, ...place.at]} label={place.label} onRemove={() => put([...at, ...place.at], undefined)} />
          ))}
          {kind === "action" ? <AddNamed what="input" onAdd={(name) => put([...at, "value", "do", "value", "with", name], "")} /> : null}
          {procedure !== undefined ? <ProcedureInputs at={[...at, "value", "do", "value"]} procedure={procedure} entry={entry} /> : null}
          {output !== undefined && typeof getIn(step, ["value", "id"]) === "string" ? <StepOutput id={String(getIn(step, ["value", "id"]))} output={output} /> : null}
          <AddNamed what="env value" onAdd={(name) => put([...at, "value", "env", name], "")} />
          <Problems at={at} exact />
        </div>
      </details>
    </li>
  );
}

/**
 * A folded part of the form, with its title. The part opens at the start when it holds a value or a problem. Thus an
 * empty workflow shows its steps first, and no empty field.
 */
function Fold({ title, count, start, children }: { readonly title: string; readonly count?: number; readonly start: boolean; readonly children: ReactNode }) {
  const [open, setOpen] = useState(start);
  return (
    <details className="wfb-fold" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="wfb-fold-head">{count === undefined ? title : `${title} (${String(count)})`}</summary>
      <div className="wfb-fold-body">{children}</div>
    </details>
  );
}

/** This function gives the number of named values in a record of the document: inputs, env values or outputs. */
function countAt(doc: unknown, at: Path): number {
  const value = getIn(doc, at);
  return value !== null && typeof value === "object" && !Array.isArray(value) ? Object.keys(value).length : 0;
}

/** The mark of a step that calls a procedure with no workspaces in the catalog. The check cannot check its grants. */
function GrantsMark() {
  return (
    <span className="wfb-grants" title="The catalog does not tell the workspaces that this procedure changes. Thus the check cannot check its grants.">
      grants not checked
    </span>
  );
}

/** One job: its steps first, with one button that adds a step. Its needs, its condition and its rules are in a fold. */
function JobCard({ id, opened }: { readonly id: string; readonly opened: string | undefined }) {
  const { doc, issues, apply, mode } = useBuilder();
  const at: Path = ["value", "jobs", id];
  const job = getIn(doc, at);
  const [draft, setDraft] = useState(id);
  const others = keysOf(getIn(doc, ["value", "jobs"])).filter((other) => other !== id);
  const needs = getIn(job, ["value", "needs"]);
  const steps = getIn(job, ["value", "steps"]);
  const list = Array.isArray(steps) ? steps : [];
  const errors = issuesUnder(issues, at).filter((issue) => issue.level === "error").length;
  // The fold of the settings opens at the start when the job has a field other than its steps, or a problem outside its steps.
  const value = getIn(job, ["value"]);
  const fields = value !== null && typeof value === "object" ? Object.keys(value).filter((key) => key !== "steps" && key !== "name" && getIn(value, [key]) !== undefined).length : 0;
  const settings = fields + issuesUnder(issues, at).filter((issue) => issue.at[4] !== "steps").length;
  const rename = () => {
    if (draft === id) return;
    if (!apply({ op: "renameJob", from: id, to: draft.trim() }).ok) setDraft(id);
  };
  return (
    <article className="wfb-job" id={`wfb-job-${id}`} data-path={pathKey(at)}>
      <header className="wfb-job-head">
        <input
          className="wfb-job-id"
          value={draft}
          aria-label={`The id of the job ${id}`}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={rename}
          onKeyDown={(event) => {
            if (event.key === "Enter") rename();
            if (event.key === "Escape") setDraft(id);
          }}
        />
        <span className="wfb-job-meta">
          {list.length} {list.length === 1 ? "step" : "steps"}
          {errors > 0 ? <span className="wfb-count">{errors} {errors === 1 ? "problem" : "problems"}</span> : null}
        </span>
        <button type="button" className="wfb-btn" aria-label={`Remove the job ${id}`} onClick={() => apply({ op: "removeJob", job: id })}>
          Remove
        </button>
      </header>
      <ol className="wfb-steps">
        {list.map((_, index) => (
          <StepCard key={index} job={id} index={index} count={list.length} open={opened === pathKey([...at, "value", "steps", index])} />
        ))}
      </ol>
      {mode === "general" ? (
        <ProcedurePicker job={id} large onPick={(entry) => apply({ op: "addProcedureStep", job: id, procedure: entry.key })} />
      ) : (
        <div className="wfb-row">
          <button type="button" className="wfb-add" onClick={() => apply({ op: "addStep", job: id, step: actionStep("actions/checkout@v4") })}>
            + Use an action
          </button>
          <button type="button" className="wfb-add" onClick={() => apply({ op: "addStep", job: id, step: runStep("echo done") })}>
            + Run a script
          </button>
        </div>
      )}
      <Fold title="Job settings" start={settings > 0}>
        {others.length > 0 ? (
          <div className="wfb-needs" role="group" aria-label={`The jobs that run before ${id}`}>
            <span className="wfb-place-label">Waits for</span>
            {others.map((other) => {
              const on = Array.isArray(needs) && needs.includes(other);
              return (
                <button
                  key={other}
                  type="button"
                  className="wfb-need"
                  aria-pressed={on}
                  onClick={() => apply({ op: "setNeed", job: id, need: other, on: !on })}
                >
                  {other}
                </button>
              );
            })}
          </div>
        ) : null}
        <Condition at={[...at, "value", "if"]} label={`Run the job ${id} only when`} />
        <JobRules id={id} job={job} mode={mode} />
        <Problems at={[...at, "value", "needs"]} />
        {mode === "general" ? (
          <>
            <NamedValues at={[...at, "value", "env"]} what="env value" title={`Env of the job ${id}`} />
            <NamedValues at={[...at, "value", "outputs"]} what="output" title={`Outputs of the job ${id}`} />
          </>
        ) : null}
      </Fold>
    </article>
  );
}

/**
 * The inputs of a call that the call does not set yet. A needed input has a mark. A click adds the input with its
 * first value. A procedure that the catalog does not hold gets a note.
 */
function ProcedureInputs({ at, procedure, entry }: { readonly at: Path; readonly procedure: string; readonly entry: CatalogEntry | undefined }) {
  const { doc, put } = useBuilder();
  if (entry === undefined) return <p className="wfb-note">The catalog has no procedure {procedure}. The check marks it.</p>;
  const set = new Set(keysOf(getIn(doc, at)));
  const missing = entry.fields.filter((field) => !set.has(field.name));
  return (
    <div className="wfb-inputs">
      {entry.description === undefined ? null : <p className="wfb-note">{entry.description}</p>}
      {missing.length === 0 ? null : (
        <div className="wfb-row" role="group" aria-label={`The inputs of ${procedure} that are not set`}>
          <span className="wfb-place-label">Add an input</span>
          {missing.map((field) => (
            <button key={field.name} type="button" className="wfb-chip" title={field.description} onClick={() => put([...at, field.name], emptyValueOf(field))}>
              + {field.name}
              {field.required ? <span className="wfb-need-mark"> (needed)</span> : null}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The most matches of a search that the picker shows. */
const PICKER_MATCHES = 8;

/** One procedure of the picker: its key, its marks and its description. A click picks it. */
function PickerItem({ entry, withPackage, onPick }: { readonly entry: CatalogEntry; readonly withPackage: boolean; readonly onPick: (entry: CatalogEntry) => void }) {
  const { hosts, unchecked } = useBuilder();
  const away = hosts !== undefined && entry.host !== undefined && !hosts.includes(entry.host);
  return (
    <button type="button" className="wfb-picker-item" onClick={() => onPick(entry)}>
      <code>{entry.key}</code>
      {withPackage ? <span className="wfb-tag">{groupOf(entry)}</span> : null}
      {entry.readOnly ? <span className="wfb-tag">reads only</span> : null}
      {unchecked.has(entry.key) ? <GrantsMark /> : null}
      {entry.destructive ? <span className="wfb-tag">removes data</span> : null}
      {away ? (
        <span className="wfb-tag" data-level="warning">
          runs on {entry.host}
        </span>
      ) : null}
      {entry.description === undefined ? null : <span className="wfb-picker-words">{entry.description}</span>}
    </button>
  );
}

/** One package of the picker: a button that opens the list of its procedures. */
function PickerGroup({ group, onPick }: { readonly group: CatalogGroup; readonly onPick: (entry: CatalogEntry) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="wfb-picker-group" aria-expanded={open} onClick={() => setOpen(!open)}>
        <code>{group.name}</code>
        <span className="wfb-tag">
          {group.entries.length} {group.name === WORKFLOW_GROUP ? (group.entries.length === 1 ? "workflow" : "workflows") : group.entries.length === 1 ? "procedure" : "procedures"}
        </span>
      </button>
      {open ? (
        <ul className="wfb-picker-list" aria-label={`The procedures of ${group.name}`}>
          {group.entries.map((entry) => (
            <li key={entry.key}>
              <PickerItem entry={entry} withPackage={false} onPick={onPick} />
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/**
 * The picker of a procedure of the catalog. With no search, it shows the packages, and each package opens its
 * procedures. A search reads all the entries and shows the first matches. A click adds a step that calls the procedure.
 */
function ProcedurePicker({ job, onPick, startOpen = false, large = false }: { readonly job: string; readonly onPick: (entry: CatalogEntry) => void; readonly startOpen?: boolean; readonly large?: boolean }) {
  const { doc, catalog: all, self } = useBuilder();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(startOpen);
  // The open workflow and the workflows of another workspace are not in the picker. A call of the first one is a cycle, and the host refuses the others.
  const workspace = getIn(doc, ["value", "workspace"]);
  const catalog = useMemo((): Catalog => ({ ...all, entries: callableEntries({ value: { workspace } }, all, self === undefined ? {} : { self }) }), [all, workspace, self]);
  const groups = useMemo(() => groupCatalog(catalog.entries), [catalog]);
  const workflows = groups.find((group) => group.name === WORKFLOW_GROUP)?.entries.length ?? 0;
  const packages = groups.length - (workflows > 0 ? 1 : 0);
  const searching = search.trim() !== "";
  const matches = searching ? filterCatalog(catalog, search) : catalog.entries;
  const shown = matches.slice(0, PICKER_MATCHES);
  const pick = (entry: CatalogEntry): void => {
    onPick(entry);
    setOpen(false);
    setSearch("");
  };
  const count = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;
  return (
    <div className="wfb-picker">
      <button type="button" className={large ? "wfb-add wfb-add-step" : "wfb-add"} aria-expanded={open} onClick={() => setOpen(!open)}>
        + Add a step
      </button>
      {open ? (
        <div className="wfb-picker-body" role="group" aria-label={`Pick a procedure for the job ${job}`}>
          <input className="wfb-lit" type="search" placeholder="Search the catalog" aria-label="Search the catalog" value={search} onChange={(event) => setSearch(event.target.value)} />
          {searching ? (
            <ul className="wfb-picker-list" aria-label="The matches of the search">
              {shown.map((entry) => (
                <li key={entry.key}>
                  <PickerItem entry={entry} withPackage onPick={pick} />
                </li>
              ))}
            </ul>
          ) : (
            <ul className="wfb-picker-list" aria-label="The packages of the catalog">
              {groups.map((group) => (
                <li key={group.name}>
                  <PickerGroup group={group} onPick={pick} />
                </li>
              ))}
            </ul>
          )}
          <p className="wfb-note" aria-live="polite">
            {!searching
              ? `${count(catalog.entries.length - workflows, "procedure", "procedures")} in ${count(packages, "package", "packages")}${workflows > 0 ? ` and ${count(workflows, "workflow", "workflows")}` : ""}. Open a package, or search all of them.`
              : matches.length === 0
                ? "No procedure matches."
                : matches.length > shown.length
                  ? `${String(shown.length)} of ${String(matches.length)} matches. Type more words.`
                  : `${count(matches.length, "match", "matches")}.`}
          </p>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The catalogs of the builder: the procedures and the starts, their sources and sizes, and a form that loads a catalog
 * of a host. The form reads the field `format` of the document, thus one address field loads each kind.
 */
function CatalogPanel(props: {
  readonly source: string;
  readonly starts: Starts;
  readonly startsSource: string;
  readonly onLoad: (catalog: Catalog, source: string) => void;
  readonly onStarts: (starts: Starts, source: string) => void;
  readonly onSample: () => void;
  /** The text of the button that gives the first catalog again: the samples, or the catalog of the host. */
  readonly resetLabel: string;
}) {
  const { source, starts, startsSource, onLoad, onStarts, onSample, resetLabel } = props;
  const { catalog, unchecked } = useBuilder();
  const [address, setAddress] = useState("");
  const [state, setState] = useState("");
  const added = starts.entries.length - BASE_STARTS.length;
  return (
    <section className="wfb-card" aria-label="The catalogs of procedures and starts">
      <div className="wfb-card-head">
        <h3 className="wfb-panel-title">The catalogs</h3>
        <span className="wfb-tag">
          {catalog.entries.length} {catalog.entries.length === 1 ? "procedure" : "procedures"}
        </span>
        <span className="wfb-tag">
          {added} {added === 1 ? "event or feed" : "events and feeds"}
        </span>
      </div>
      {starts.problems.length === 0 ? null : (
        <p className="wfb-note" data-level="warning">
          The catalog of starts has {starts.problems.length} {starts.problems.length === 1 ? "problem" : "problems"}: {starts.problems.slice(0, 2).join(" ")}
          {starts.problems.length > 2 ? " And more." : ""}
        </p>
      )}
      {unchecked.size === 0 ? null : (
        <p className="wfb-note">
          <GrantsMark /> {unchecked.size} {unchecked.size === 1 ? "procedure changes" : "procedures change"} data in workspaces that the catalog does not tell. A step that calls one has the mark.
        </p>
      )}
      <Fold title="Settings" start={false}>
        <p className="wfb-note">{source}</p>
        <p className="wfb-note">{startsSource}</p>
        <form
          className="wfb-row"
          onSubmit={(event) => {
            event.preventDefault();
            setState("Loading…");
            loadHostCatalog(address)
              .then((loaded) => {
                if (loaded.kind === "problem") return setState(loaded.problem);
                if (loaded.kind === "starts") {
                  onStarts(loaded.starts, `The live starts of ${address}.`);
                  return setState(`Loaded ${String(loaded.starts.entries.length - BASE_STARTS.length)} events and feeds.`);
                }
                onLoad(loaded.catalog, `The live catalog of ${address}.`);
                setState(loaded.catalog.problems.length === 0 ? "" : loaded.catalog.problems.join(" "));
              })
              .catch((error: unknown) => setState(`The load failed: ${error instanceof Error ? error.message : String(error)}`));
          }}
        >
          <input className="wfb-lit" type="url" required placeholder="The address of a catalog" aria-label="The address of a catalog of a host: procedures or starts" value={address} onChange={(event) => setAddress(event.target.value)} />
          <button type="submit" className="wfb-btn">
            Load
          </button>
          <button type="button" className="wfb-btn" onClick={onSample}>
            {resetLabel}
          </button>
        </form>
        {state === "" ? null : (
          <p className="wfb-note" role="status">
            {state}
          </p>
        )}
      </Fold>
    </section>
  );
}

const SAMPLE_SOURCE = "A sample catalog. Its names come from the client packages. Load the manifest of your host for the live list.";
const SAMPLE_STARTS_SOURCE = "Sample starts: two events and two feeds. Load the starts of your host for its live events and feeds.";
const HOST_STARTS_SOURCE = "The starts of the workspace, from the host.";
const HOST_SOURCE = "The catalog of the host: each procedure that it describes.";
const LOADING_SOURCE = "The catalog of the host loads.";

/** This function gives the first catalog and its source: the manifest of the host, an empty catalog while its address loads, or the sample. */
function firstCatalog(manifest: unknown, manifestUrl: string | undefined): { readonly catalog: Catalog; readonly source: string } {
  if (manifest !== undefined) {
    const catalog = catalogOfManifest(manifest);
    return { catalog, source: catalog.problems.length === 0 ? HOST_SOURCE : `${HOST_SOURCE} It has problems: ${catalog.problems.slice(0, 2).join(" ")}` };
  }
  if (manifestUrl !== undefined) return { catalog: EMPTY_CATALOG, source: LOADING_SOURCE };
  return { catalog: SAMPLE_CATALOG, source: SAMPLE_SOURCE };
}

/** The document of the workflow as JSON: the main view of a general workflow. */
function DocumentView({ doc }: { readonly doc: unknown }) {
  const text = useMemo(() => JSON.stringify(doc, null, 2), [doc]);
  return (
    <pre className="wfb-yaml" role="region" tabIndex={0} aria-label="The document as JSON">
      {text}
    </pre>
  );
}

/** The views of the workflow: the document and the YAML for GitHub. The mode picks the first view. */
function Views({ doc }: { readonly doc: unknown }) {
  const { mode } = useBuilder();
  const [view, setView] = useState<"document" | "yaml" | undefined>(undefined);
  const shown = view ?? (mode === "general" ? "document" : "yaml");
  return (
    <div className="wfb-views">
      <div className="wfb-row" role="group" aria-label="The views of the workflow">
        <button type="button" className="wfb-need" aria-pressed={shown === "document"} onClick={() => setView("document")}>
          Document
        </button>
        <button type="button" className="wfb-need" aria-pressed={shown === "yaml"} onClick={() => setView("yaml")}>
          YAML for GitHub
        </button>
      </div>
      {shown === "document" ? (
        <section className="wfb-card" aria-label="The document of the workflow">
          <div className="wfb-card-head">
            <h3 className="wfb-panel-title">The document</h3>
          </div>
          <DocumentView doc={doc} />
        </section>
      ) : (
        <Yaml doc={doc} />
      )}
    </div>
  );
}

/** The diagram of the jobs. A click on a job goes to its card. */
function Diagram({ doc, issues }: { readonly doc: unknown; readonly issues: readonly WorkflowIssue[] }) {
  const [side, setSide] = useState<"right" | "bottom">("right");
  const [values, setValues] = useState(true);
  const { catalog } = useBuilder();
  const shown = useJobDiagram(doc, issues, side, values ? catalog : undefined);
  const hasOutputs = useMemo(() => jobOutputs(doc).length > 0 || countAt(doc, ["value", "outputs"]) > 0, [doc]);
  const diagram = shown.state === "ready" ? shown.diagram : NO_JOBS;
  const outputs = diagram.outputs ?? [];
  const module = shown.state === "ready" ? shown.module : undefined;
  const go = (id: string) => {
    const card = document.getElementById(`wfb-job-${id}`);
    card?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
    card?.querySelector<HTMLInputElement>(".wfb-job-id")?.focus({ preventScroll: true });
  };
  const download = () => {
    if (module === undefined) return;
    // The board has the jobs and their needs, with no box for an output.
    const text = JSON.stringify(module.jobsBoard(String(getIn(doc, ["value", "name"]) ?? "Workflow"), module.jobDiagram(doc, issues, side)), null, 2);
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "jobs.board.json";
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <section className="wfb-card" aria-label="The jobs in the order of their needs">
      <div className="wfb-card-head">
        <h3 className="wfb-panel-title">The jobs</h3>
        <div className="wfb-bar-group" role="group" aria-label="The direction of the diagram">
          <button type="button" className="wfb-btn" aria-pressed={side === "right"} onClick={() => setSide("right")}>
            Across
          </button>
          <button type="button" className="wfb-btn" aria-pressed={side === "bottom"} onClick={() => setSide("bottom")}>
            Down
          </button>
          {hasOutputs ? (
            <button type="button" className="wfb-btn" aria-pressed={values} onClick={() => setValues(!values)}>
              Values
            </button>
          ) : null}
        </div>
      </div>
      {shown.state === "loading" ? (
        <p className="wfb-hint" role="status">The diagram loads.</p>
      ) : shown.state === "failed" ? (
        <p className="wfb-hint" role="alert">
          The diagram did not load.{" "}
          <button type="button" className="wfb-btn" onClick={shown.retry}>
            Try again
          </button>
        </p>
      ) : diagram.boxes.length === 0 ? (
        <p className="wfb-hint">The workflow has no job.</p>
      ) : (
        <div className="wfb-diagram">
          <svg viewBox={`0 0 ${String(diagram.width)} ${String(diagram.height)}`} width={diagram.width} height={diagram.height} role="group" aria-label={`${String(diagram.boxes.length)} jobs and ${String(diagram.routes.length)} needs${outputs.length === 0 ? "" : `, ${String(outputs.length)} outputs`}`}>
            {diagram.routes.map((route) => (
              <g key={route.id} className="wfb-need-line">
                <path d={route.d} fill="none" />
                <path d="M -9 -5 L 0 0 L -9 5 z" transform={`translate(${String(route.head.x)} ${String(route.head.y)}) rotate(${String(route.head.angle)})`} />
              </g>
            ))}
            {(diagram.flows ?? []).map((route) => (
              <g key={route.id} className="wfb-value-line" data-from={route.from} data-to={route.to}>
                <path d={route.d} fill="none" />
                <path d="M -9 -5 L 0 0 L -9 5 z" transform={`translate(${String(route.head.x)} ${String(route.head.y)}) rotate(${String(route.head.angle)})`} />
              </g>
            ))}
            {outputs.map((output) => (
              <g
                key={output.id}
                className="wfb-output-box"
                role="button"
                tabIndex={0}
                aria-label={`Output ${output.name} of ${output.job === undefined ? "the workflow" : `the job ${output.job}`}${output.type === undefined ? "" : `, ${output.type}`}. Go to the output.`}
                onClick={() => goToPath(output.at)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    goToPath(output.at);
                  }
                }}
              >
                <rect x={output.x} y={output.y} width={output.w} height={output.h} rx={output.h / 2} />
                <text x={output.x + 14} y={output.y + 20}>{output.type === undefined ? output.name : `${output.name} · ${output.type}`}</text>
              </g>
            ))}
            {diagram.boxes.map((box) => (
              <g
                key={box.id}
                className="wfb-box"
                data-error={box.errors > 0 ? "" : undefined}
                role="button"
                tabIndex={0}
                aria-label={`Job ${box.id}: ${String(box.steps)} ${box.steps === 1 ? "step" : "steps"}${box.errors > 0 ? `, ${String(box.errors)} ${box.errors === 1 ? "problem" : "problems"}` : ""}. Go to the job.`}
                onClick={() => go(box.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    go(box.id);
                  }
                }}
              >
                <rect x={box.x} y={box.y} width={box.w} height={box.h} rx="8" />
                <text x={box.x + 14} y={box.y + 23} className="wfb-box-id">{box.id}</text>{" "}
                <text x={box.x + 14} y={box.y + 42} className="wfb-box-meta">
                  {box.steps} {box.steps === 1 ? "step" : "steps"}
                  {box.errors > 0 ? `, ${String(box.errors)} !` : ""}
                </text>
              </g>
            ))}
          </svg>
        </div>
      )}
      <div className="wfb-row">
        <button type="button" className="wfb-btn" disabled={diagram.boxes.length === 0 || module === undefined} onClick={download}>
          Download as a board
        </button>
      </div>
    </section>
  );
}

/** The YAML of the workflow, from the export of the add-on. */
function Yaml({ doc }: { readonly doc: unknown }) {
  const [copied, setCopied] = useState(false);
  const text = useMemo(() => {
    try {
      return { ok: true as const, text: toGitHub(doc) };
    } catch (error) {
      return { ok: false as const, text: error instanceof Error ? error.message : String(error) };
    }
  }, [doc]);
  return (
    <section className="wfb-card" aria-label="The YAML of the workflow">
      <div className="wfb-card-head">
        <h3 className="wfb-panel-title">The YAML for GitHub</h3>
        <button
          type="button"
          className="wfb-btn"
          disabled={!text.ok}
          onClick={() => {
            void navigator.clipboard.writeText(text.text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
            });
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="wfb-yaml" role="region" tabIndex={0} aria-label="The YAML text">
        {text.text}
      </pre>
    </section>
  );
}

/**
 * This function goes to the place of a path in the form: the nearest place with a `data-path`. It opens the step of the
 * place, scrolls to the place and focuses its first control.
 */
function goToPath(path: Path): void {
  let at = path;
  let place: Element | null = null;
  while (place === null && at.length > 0) {
    place = document.querySelector(`[data-path="${CSS.escape(pathKey(at))}"]`);
    at = at.slice(0, -1);
  }
  const details = place?.closest("details");
  if (details !== null && details !== undefined) details.open = true;
  place?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "center" });
  place?.querySelector<HTMLElement>("button, input, textarea")?.focus({ preventScroll: true });
}

/** The gallery of starters: the starters of the workspace first, then a card for each starter of the builder, in a group for each task. */
function StarterGallery({ onUse, first }: { readonly onUse: (starter: OpenStarter) => void; readonly first: ReactNode }) {
  return (
    <section className="wfb-gallery" aria-label="The starters">
      <p className="wfb-hint">A starter is a workflow for a task, with blanks. Use a starter, then fill each blank.</p>
      {first}
      {startersByTask().map((group) => (
        <div key={group.task} className="wfb-gallery-group" role="group" aria-label={group.task}>
          <h3 className="wfb-panel-title">{group.task}</h3>
          <ul className="wfb-gallery-list">
            {group.starters.map((starter) => (
              <li key={starter.id} className="wfb-starter">
                <div className="wfb-card-head">
                  <strong>{starter.title}</strong>
                  <span className="wfb-badge">{starterMode(starter) === "github" ? "GitHub" : "Any procedure"}</span>
                </div>
                <p className="wfb-hint">{starter.summary}</p>
                <div className="wfb-card-head">
                  <span className="wfb-hint">{`${String(starter.blanks.length)} ${starter.blanks.length === 1 ? "blank" : "blanks"}`}</span>
                  <button type="button" className="wfb-btn" data-variant="primary" aria-label={`Use the starter: ${starter.title}`} onClick={() => onUse(starter)}>
                    Use
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/** The blanks of the open starter: each blank with its places that still hold its mark. A click goes to the first place. */
function StarterBlanks({ starter, doc }: { readonly starter: OpenStarter; readonly doc: unknown }) {
  const places = blankPlaces(doc, starter.blanks);
  const open = places.filter((item) => item.paths.length > 0).length;
  return (
    <section className="wfb-card wfb-blanks" aria-label="The blanks of the starter">
      <div className="wfb-card-head">
        <h3 className="wfb-panel-title">The blanks</h3>
        <span className="wfb-verdict" data-ok={open === 0 ? "" : undefined} aria-live="polite">
          {open === 0 ? "✓ Each blank is filled" : `${String(open)} to fill`}
        </span>
      </div>
      <p className="wfb-hint">{`From the starter: ${starter.title}. Replace each text in angle brackets.`}</p>
      <ul className="wfb-blank-list">
        {places.map(({ blank, paths }) => (
          <li key={blank.mark} data-filled={paths.length === 0 ? "" : undefined}>
            <span className="wfb-blank-mark" aria-hidden="true">{paths.length === 0 ? "✓" : "…"}</span>
            <span className="wfb-blank-text">
              <span>
                {blank.label} <code>{blank.mark}</code>
                {paths.length === 0 ? " (filled)" : paths.length > 1 ? ` (${String(paths.length)} places)` : ""}
              </span>
              <span className="wfb-hint">{blank.hint}</span>
            </span>
            {paths.length === 0 ? null : (
              <button type="button" className="wfb-btn" aria-label={`Show the blank: ${blank.label}`} onClick={() => goToPath(paths[0] ?? [])}>
                Show
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The list of all problems. A click goes to the place of the problem. */
function AllProblems({ issues, calm = false }: { readonly issues: readonly WorkflowIssue[]; readonly calm?: boolean }) {
  const go = (issue: WorkflowIssue) => goToPath(issue.at);
  return (
    <section className="wfb-card" aria-label="The problems of the workflow">
      <div className="wfb-card-head">
        <h3 className="wfb-panel-title">The check</h3>
        <Verdict issues={issues} calm={calm} />
      </div>
      {issues.length === 0 ? null : (
        <ul className="wfb-all-problems">
          {issues.map((issue, index) => (
            <li key={index} data-level={issue.level}>
              <button type="button" className="wfb-problem-link" onClick={() => go(issue)}>
                <span className="wfb-problem-mark" aria-hidden="true">{issue.level === "error" ? "!" : "?"}</span>
                <span>{issue.message}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The text of the check: the first task of a new workflow before its first edit, else the number of problems. */
function verdictText(issues: readonly WorkflowIssue[], calm: boolean): string {
  if (calm) return FIRST_TASK;
  return issues.length === 0 ? "✓ No problem" : `${String(issues.length)} ${issues.length === 1 ? "problem" : "problems"}`;
}

/** The words of the check of a new workflow before its first edit. */
const FIRST_TASK = "Add the first step";

/** The verdict of the check. A new workflow before its first edit shows its first task, not a problem. */
function Verdict({ issues, calm, live = false }: { readonly issues: readonly WorkflowIssue[]; readonly calm: boolean; readonly live?: boolean }) {
  return (
    <span className="wfb-verdict" data-ok={!calm && issues.length === 0 ? "" : undefined} data-calm={calm ? "" : undefined} aria-live={live ? "polite" : undefined}>
      {verdictText(issues, calm)}
    </span>
  );
}

/** The cron line of a schedule, and its time zone in the general mode. The next starts show below the line. */
function ScheduleFields({ at, zones }: { readonly at: Path; readonly zones: string }) {
  const { doc, put, mode, nextFires } = useBuilder();
  const cron = getIn(doc, [...at, "value", "cron"]);
  const zone = getIn(doc, [...at, "value", "zone"]);
  return (
    <div className="wfb-row">
      <label className="wfb-time">
        <span className="wfb-place-label">Cron line</span>
        <input
          className="wfb-lit wfb-cron"
          value={typeof cron === "string" ? cron : ""}
          spellCheck={false}
          placeholder="0 6 * * 1"
          aria-label="The cron line of the time"
          onChange={(event) => put([...at, "value", "cron"], event.target.value)}
        />
      </label>
      {mode === "general" ? (
        <label className="wfb-time">
          <span className="wfb-place-label">Time zone</span>
          <input
            className="wfb-lit wfb-zone"
            list={zones}
            value={typeof zone === "string" ? zone : ""}
            placeholder="UTC"
            aria-label="The time zone of the cron line"
            onChange={(event) => put([...at, "value", "zone"], event.target.value.trim() === "" ? undefined : event.target.value)}
          />
        </label>
      ) : null}
      <span className="wfb-note">Five fields: minute, hour, day of the month, month, day of the week.</span>
      {typeof cron !== "string" ? null : <NextStarts cron={cron} zone={typeof zone === "string" ? zone : undefined} port={nextFires} />}
    </div>
  );
}

/** The types of an event: a box for each type of the catalog. With no type set, each type starts the workflow. */
function EventTypes({ at, known }: { readonly at: Path; readonly known: readonly string[] }) {
  const { doc, put } = useBuilder();
  const raw = getIn(doc, [...at, "value", "types"]);
  const chosen = Array.isArray(raw) ? raw.filter((type): type is string => typeof type === "string") : [];
  const all = [...known, ...chosen.filter((type) => !known.includes(type))];
  if (all.length === 0) return null;
  const toggle = (type: string, on: boolean) => {
    const next = on ? all.filter((item) => item === type || chosen.includes(item)) : chosen.filter((item) => item !== type);
    put([...at, "value", "types"], next.length === 0 ? undefined : next);
  };
  return (
    <fieldset className="wfb-types">
      <legend className="wfb-place-label">Only these types</legend>
      {all.map((type) => (
        <label key={type} className="wfb-check">
          <input type="checkbox" checked={chosen.includes(type)} onChange={(event) => toggle(type, event.target.checked)} />
          {type.replaceAll("_", " ")}
        </label>
      ))}
      {chosen.length === 0 ? <span className="wfb-note">No type is set, thus each type starts the workflow.</span> : null}
    </fieldset>
  );
}

/** One start of the workflow: its words, and the fields of its kind. */
function StartRow({ index, entry, zones }: { readonly index: number; readonly entry: StartEntry | undefined; readonly zones: string }) {
  const { doc, put, mode } = useBuilder();
  const at: Path = ["value", "triggers", index];
  const trigger = getIn(doc, at);
  const kind = getIn(trigger, ["type", 1]);
  const text = triggerText(trigger);
  const summary = getIn(trigger, ["value", "summary"]);
  const fields = entry?.fields ?? [];
  return (
    <li className="wfb-start" data-path={pathKey(at)}>
      <div className="wfb-row">
        <strong className="wfb-start-label">{entry?.label ?? text}</strong>
        {entry === undefined ? null : <span className="wfb-note wfb-start-about">{entry.description}</span>}
        <button type="button" className="wfb-mini" aria-label={`Remove: ${text}`} onClick={() => put(at, undefined)}>
          ×
        </button>
      </div>
      {kind === "schedule" ? <ScheduleFields at={at} zones={zones} /> : null}
      {kind === "event" ? <EventTypes at={at} known={entry?.types ?? []} /> : null}
      {mode === "general" && (kind === "event" || kind === "feed") ? (
        <>
          <Condition at={[...at, "value", "when"]} label={`Start on ${entry?.label ?? text} only when`} />
          {fields.length === 0 ? null : (
            <p className="wfb-note">
              A condition reads the data as <code>event.data</code>. Its fields: {fields.map((field) => field.name).join(", ")}.
            </p>
          )}
        </>
      ) : null}
      {mode === "general" && (kind === "manual" || kind === "call") ? (
        <label className="wfb-time">
          <span className="wfb-place-label">Summary</span>
          <input
            className="wfb-lit wfb-summary"
            value={typeof summary === "string" ? summary : ""}
            placeholder="The words that a person sees before the start"
            aria-label="The summary of the start"
            onChange={(event) => put([...at, "value", "summary"], event.target.value === "" ? undefined : event.target.value)}
          />
        </label>
      ) : null}
      <Problems at={at} />
    </li>
  );
}

/** The most starts that the picker lists. A search finds the others. */
const PICKER_LIMIT = 200;

/** The picker of a start of the catalog, in groups. A catalog with many starts gets a search. */
function StartPicker({ starts }: { readonly starts: Starts }) {
  const { apply } = useBuilder();
  const [search, setSearch] = useState("");
  const words = search.toLowerCase().split(/\s+/).filter((word) => word !== "");
  const found = words.length === 0 ? starts.entries : starts.entries.filter((entry) => words.every((word) => `${entry.label} ${entry.key} ${entry.description}`.toLowerCase().includes(word)));
  const shown = found.slice(0, PICKER_LIMIT);
  return (
    <div className="wfb-row">
      {starts.entries.length > 40 ? (
        <input className="wfb-lit" type="search" placeholder="Search the starts" aria-label="Search the starts" value={search} onChange={(event) => setSearch(event.target.value)} />
      ) : null}
      <select
        className="wfb-select"
        value=""
        aria-label="Add a start"
        onChange={(event) => {
          const entry = starts.entries.find((item) => item.key === event.target.value);
          if (entry !== undefined) apply({ op: "addTrigger", trigger: newTrigger(entry) });
        }}
      >
        <option value="">{found.length === 0 ? "No start matches" : "+ Start on…"}</option>
        {startGroups(shown).map((group) => (
          <optgroup key={group.label} label={group.label}>
            {group.entries.map((entry) => (
              <option key={entry.key} value={entry.key}>
                {entry.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {found.length > PICKER_LIMIT ? (
        <span className="wfb-note">
          The list shows {PICKER_LIMIT} of {found.length} starts. A search finds the others.
        </span>
      ) : null}
    </div>
  );
}

/** This function reads the saved workflows of the store, the newest first. `refresh` reads them again after a save or a remove. */
function useSaved(store: WorkflowStore | undefined, workspace: string | undefined): { readonly items: readonly SavedWorkflow[] | undefined; readonly refresh: () => Promise<void> } {
  const [items, setItems] = useState<readonly SavedWorkflow[] | undefined>(undefined);
  const refresh = (): Promise<void> =>
    store === undefined
      ? Promise.resolve()
      : store
          .list()
          .then((list) => setItems([...list].sort((a, b) => b.updated.localeCompare(a.updated))))
          .catch(() => setItems([]));
  useEffect(() => {
    void refresh();
  }, [store, workspace]);
  return { items, refresh };
}

/** The value of a saved workflow in the menu Open. The prefix keeps it apart from the new workflows and the samples. */
const SAVED = "saved:";

/** The state of a run from the builder: its entries so far, and its end. */
interface RunView {
  readonly entries: readonly RunEntry[];
  readonly running: boolean;
  readonly result?: BuilderRunResult;
  readonly error?: string;
}

const NO_RUN: RunView = { entries: [], running: false };

/** The words of the state of a block in a run. */
const RUN_WORDS: Readonly<Record<string, string>> = { waiting: "waits", running: "runs", done: "done", failed: "failed", skipped: "skipped" };

/** The output of a block in the last run: its state and its value. */
function BlockRunOutput({ output }: { readonly output: BlockOutput }) {
  const has = output.value !== undefined;
  return (
    <div className="wfb-simple-output" data-state={output.state} aria-live="polite">
      <span className="wfb-tag" data-state={output.state}>
        {RUN_WORDS[output.state] ?? output.state}
        {output.tries > 1 ? ` · ${String(output.tries)} tries` : ""}
      </span>
      {has ? <pre className="wfb-simple-value">{outputText(output.value)}</pre> : null}
    </div>
  );
}

/** The main field of a block: the prompt, the procedure and its inputs, the script or the action. */
function BlockMain({ block }: { readonly block: SimpleBlock }) {
  const { doc, put, catalog } = useBuilder();
  const main = block.main;
  switch (main.form) {
    case "expression": {
      const value = getIn(doc, [...block.at, ...main.at]);
      // A plain text gets a large box. A template or a reference keeps its blocks.
      if (typeof value === "string" || value === undefined) {
        return (
          <label className="wfb-field">
            <span>{main.label}</span>
            <textarea className="wfb-script wfb-simple-text" rows={Math.min(8, Math.max(2, String(value ?? "").split("\n").length + 1))} value={String(value ?? "")} onChange={(event) => put([...block.at, ...main.at], event.target.value)} />
          </label>
        );
      }
      return <Place at={[...block.at, ...main.at]} label={main.label} />;
    }
    case "script": {
      const value = getIn(doc, [...block.at, ...main.at]);
      if (typeof value !== "string") return <Place at={[...block.at, ...main.at]} label={main.label} />;
      return (
        <label className="wfb-field">
          <span>{main.label}</span>
          <textarea className="wfb-script" rows={Math.min(8, value.split("\n").length + 1)} value={value} onChange={(event) => put([...block.at, ...main.at], event.target.value)} />
        </label>
      );
    }
    case "action":
      return (
        <label className="wfb-field">
          <span>{main.label}</span>
          <input className="wfb-lit" placeholder="owner/name@version" value={String(getIn(doc, [...block.at, ...main.at]) ?? "")} onChange={(event) => put([...block.at, ...main.at], event.target.value)} />
        </label>
      );
    case "procedure": {
      const entry = catalog.entries.find((item) => item.key === main.procedure);
      const step = getIn(doc, block.at);
      return (
        <>
          <p className="wfb-simple-procedure">
            <code>{main.procedure}</code>
            {entry?.description === undefined ? null : <span className="wfb-picker-words">{entry.description}</span>}
          </p>
          {stepPlaces(step)
            .filter((place) => place.at[0] === "value" && place.at[1] === "do")
            .map((place) => (
              <Place key={pathKey(place.at)} at={[...block.at, ...place.at]} label={place.label} />
            ))}
        </>
      );
    }
    case "none":
      return <p className="wfb-note">{main.label}</p>;
  }
}

/** One block of the simple column: its kind, its title, its main field, its problems and its output in the last run. */
function SimpleBlockCard({ job, block, count, output }: { readonly job: string; readonly block: SimpleBlock; readonly count: number; readonly output: BlockOutput | undefined }) {
  const { doc, issues, put, apply } = useBuilder();
  const errors = issuesUnder(issues, block.at).length;
  const name = getIn(doc, [...block.at, "value", "name"]);
  const words = BLOCK_WORDS[block.kind].name;
  return (
    <li className="wfb-simple-block" data-kind={block.kind} data-path={pathKey(block.at)}>
      <div className="wfb-simple-head">
        <span className="wfb-step-kind" data-kind={block.kind}>
          {words}
        </span>
        <input
          className="wfb-lit wfb-simple-title"
          aria-label={`The title of the block ${String(block.index + 1)}`}
          placeholder={block.title}
          value={typeof name === "string" ? name : ""}
          onChange={(event) => put([...block.at, "value", "name"], event.target.value === "" ? undefined : event.target.value)}
        />
        {errors > 0 ? <span className="wfb-count">{errors} {errors === 1 ? "problem" : "problems"}</span> : null}
        <span className="wfb-simple-moves">
          <button type="button" className="wfb-mini" disabled={block.index === 0} aria-label={`Move the block ${block.title} up`} onClick={() => apply({ op: "moveStep", job, from: block.index, to: block.index - 1 })}>
            ↑
          </button>
          <button type="button" className="wfb-mini" disabled={block.index === count - 1} aria-label={`Move the block ${block.title} down`} onClick={() => apply({ op: "moveStep", job, from: block.index, to: block.index + 1 })}>
            ↓
          </button>
          <button type="button" className="wfb-mini" aria-label={`Remove the block ${block.title}`} onClick={() => apply({ op: "removeStep", job, index: block.index })}>
            ×
          </button>
        </span>
      </div>
      <BlockMain block={block} />
      <Problems at={block.at} />
      {output === undefined ? null : <BlockRunOutput output={output} />}
    </li>
  );
}

/** The + between two blocks: a person picks the kind of the new block, and the block goes at this index. */
function AddBetween({ job, index, open, onOpen }: { readonly job: string; readonly index: number; readonly open: boolean; readonly onOpen: (index: number | undefined) => void }) {
  const { doc, apply, catalog, mode, say } = useBuilder();
  const [tool, setTool] = useState(false);
  const add = (kind: BlockKind, entry?: CatalogEntry): void => {
    const step = newBlockStep(doc, job, kind, catalog, entry);
    if (step === undefined) {
      say(kind === "prompt" ? "The catalog has no procedure with a prompt. Load the catalog of the host." : "The catalog has no such procedure.");
      return;
    }
    if (apply({ op: "addStep", job, step, index }).ok) {
      onOpen(undefined);
      setTool(false);
    }
  };
  const where = index === 0 ? "at the start" : `after the block ${String(index)}`;
  return (
    <li className="wfb-simple-gap" data-open={open ? "" : undefined}>
      <button
        type="button"
        className="wfb-simple-plus"
        aria-expanded={open}
        aria-label={`Add a block ${where}`}
        onClick={() => {
          setTool(false);
          onOpen(open ? undefined : index);
        }}
      >
        +
      </button>
      {open ? (
        <div className="wfb-simple-menu" role="group" aria-label={`The kinds of a new block ${where}`}>
          {NEW_BLOCK_KINDS[mode].map((kind) =>
            kind === "tool" ? (
              <button key={kind} type="button" className="wfb-btn" aria-pressed={tool} onClick={() => setTool(!tool)}>
                {BLOCK_WORDS[kind].add}
              </button>
            ) : (
              <button key={kind} type="button" className="wfb-btn" onClick={() => add(kind)}>
                {BLOCK_WORDS[kind].add}
              </button>
            ),
          )}
          {tool ? <ProcedurePicker job={job} startOpen onPick={(entry) => add("tool", entry)} /> : null}
        </div>
      ) : null}
    </li>
  );
}

/** The run panel of the simple view: the button Run, the state of the run, and why Run is off. */
function RunPanel(props: { readonly can: string | undefined; readonly state: RunView; readonly onRun: () => void; readonly onStop: () => void }) {
  const { state } = props;
  const end = state.result;
  return (
    <section className="wfb-card wfb-simple-run" aria-label="Run the workflow">
      <div className="wfb-row">
        {state.running ? (
          <button type="button" className="wfb-btn" onClick={props.onStop}>
            Stop
          </button>
        ) : (
          <button type="button" className="wfb-btn" data-variant="primary" disabled={props.can !== undefined} onClick={props.onRun}>
            ▶ Run
          </button>
        )}
        <span className="wfb-simple-status" role="status" data-state={state.running ? "running" : state.error !== undefined ? "failed" : end === undefined ? "idle" : end.status === "succeeded" ? "succeeded" : "failed"}>
          {state.running
            ? `Running: ${String(state.entries.length)} ${state.entries.length === 1 ? "entry" : "entries"}`
            : state.error !== undefined
              ? `The run did not start: ${state.error}`
              : end !== undefined
                ? `${end.status === "succeeded" ? "✓ " : ""}The run ${end.status}${end.why === "" ? "" : `: ${end.why}`}`
                : "No run yet"}
        </span>
      </div>
      {props.can === undefined ? <p className="wfb-note">The output of each block shows under it.</p> : <p className="wfb-note">{props.can}</p>}
    </section>
  );
}

/** This function ends a span with the status of an answer: an error with a message, or OK. */
function endSpan(span: ReturnType<BuilderTracer["startSpan"]> | undefined, error: string | undefined): void {
  if (span === undefined) return;
  try {
    span.setStatus(error === undefined ? { code: 1 } : { code: 2, message: error });
    span.end();
  } catch {
    // A broken tracer of the host changes nothing in the builder.
  }
}

/** This function starts a span of the tracer port, or gives `undefined` with no tracer or a broken one. */
function startSpan(tracer: BuilderTracer | undefined, name: string, attributes: Readonly<Record<string, string | number | boolean>>) {
  try {
    return tracer?.startSpan(name, { attributes });
  } catch {
    return undefined;
  }
}

/**
 * Why the span of a run ended. The port gave a result (`result`) or threw (`error`). Or the run stopped first: the
 * person pressed Stop (`stop`), opened the full view (`view`) or opened another workflow (`load`). Or the builder left
 * the page (`unmount`).
 */
type RunEnd = "result" | "error" | "stop" | "view" | "load" | "unmount";

/** The attribute of the run span that tells why the span ended. */
const RUN_END = "workflow.builder.run.end";

/** The live run of the simple view: the abort control of its port call, and the end of its span. */
interface LiveRun {
  readonly control: AbortController;
  /** This function ends the span of the run. Only the first call ends it. Each later call changes nothing. */
  readonly end: (reason: RunEnd, status: string | undefined, error: string | undefined, run?: string) => void;
}

/**
 * This function starts the span of a run, and gives the function that ends it. The span ends one time only. Thus a
 * port that settles after Stop, after a switch of the view or after an unmount does not end it again.
 */
function runSpan(tracer: BuilderTracer | undefined, attributes: Readonly<Record<string, string | number | boolean>>): LiveRun["end"] {
  const span = startSpan(tracer, BUILDER_SPANS.run, attributes);
  let open = true;
  return (reason, status, error, run) => {
    if (!open) return;
    open = false;
    try {
      span?.setAttribute(RUN_END, reason);
      if (run !== undefined) span?.setAttribute("workflow.run.id", run);
      if (status !== undefined) span?.setAttribute("workflow.run.status", status);
    } catch {
      // A broken tracer of the host changes nothing in the builder.
    }
    endSpan(span, error);
  };
}

/**
 * The simple view: one job as a column of blocks. Each block is a prompt, a tool, a script or an action, with a title
 * and one main field. A + between two blocks adds a block there. The run panel runs the workflow through the port of
 * the host, and the output of each block shows under it. The full view shows the same document with each field.
 */
function SimpleView(props: {
  readonly run: WorkflowBuilderProps["run"];
  readonly workspace: string | undefined;
  readonly tracer: BuilderTracer | undefined;
  readonly leaving: { current: RunEnd };
  readonly onFull: () => void;
  /** The ask of the button Run of the bar. The view starts the run, and it sets the ask back to false. */
  readonly runAsk: { current: boolean };
  /** The number of presses of the button Run of the bar. A new press starts a run also in an open simple view. */
  readonly runs: number;
  /** A new workflow before its first edit: the check card tells its first task. */
  readonly calm: boolean;
}) {
  const { doc, issues, apply, catalog, mode } = useBuilder();
  const jobs = jobIds(doc);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const job = chosen !== undefined && jobs.includes(chosen) ? chosen : jobs[0];
  const [adding, setAdding] = useState<number | undefined>(undefined);
  const [state, setState] = useState<RunView>(NO_RUN);
  const live = useRef<LiveRun | undefined>(undefined);
  const { leaving } = props;
  /** This function stops the live run: its span ends with the reason and the status `cancelled`, then its port call gets the abort. */
  const cancel = (reason: RunEnd): void => {
    const now = live.current;
    live.current = undefined;
    now?.end(reason, "cancelled", "cancelled");
    now?.control.abort();
  };
  // The builder names the reason of the unmount: the full view or a load. Each mount sets the default reason again.
  useEffect(() => {
    leaving.current = "unmount";
    return () => cancel(leaving.current);
  }, []);
  const blocks = job === undefined ? [] : simpleBlocks(doc, job, catalog);
  const outputs = useMemo(() => (job === undefined ? new Map<string, BlockOutput>() : blockOutputs(state.entries, job)), [state.entries, job]);
  const hidden = job === undefined ? undefined : hiddenParts(doc, job, catalog);
  const errors = issues.filter((issue) => issue.level === "error").length;
  const can = props.run === undefined ? "This page gives no runner yet, so Run is off. Save the workflow, and its runs show in the runs of the workspace." : errors > 0 ? `Correct ${String(errors)} ${errors === 1 ? "problem" : "problems"} first.` : blocks.length === 0 ? "Add a block first." : undefined;
  // A press of Run in the bar: the view starts the run when it can, or the panel tells why it cannot.
  useEffect(() => {
    if (!props.runAsk.current) return;
    props.runAsk.current = false;
    if (can === undefined) void run();
  }, [props.runs]);
  const run = async (): Promise<void> => {
    const port = props.run;
    if (port === undefined || state.running) return;
    const mine: LiveRun = { control: new AbortController(), end: runSpan(props.tracer, { "workflow.builder.view": "simple", "workflow.steps": blocks.length }) };
    live.current = mine;
    const entries: RunEntry[] = [];
    setState({ entries: [], running: true });
    const request: BuilderRunRequest = {
      doc,
      workspace: props.workspace,
      signal: mine.control.signal,
      onEntry: (entry) => {
        entries.push(entry);
        if (live.current === mine) setState({ entries: [...entries], running: true });
      },
    };
    try {
      const result = await port(request);
      // Stop, a switch of the view, a load or an unmount ended the span of this run before the port settled.
      if (live.current !== mine) return;
      live.current = undefined;
      mine.end("result", result.status, result.status === "succeeded" ? undefined : result.why || result.status, result.run);
      setState({ entries: result.entries.length >= entries.length ? result.entries : entries, running: false, result });
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      if (live.current !== mine) return;
      live.current = undefined;
      mine.end("error", undefined, why);
      setState({ entries: [...entries], running: false, error: why });
    }
  };
  return (
    <div className="wfb-grid wfb-simple">
      <div className="wfb-form">
        {jobs.length > 1 ? (
          <label className="wfb-bar-group">
            <span className="wfb-bar-label">Job</span>
            <select className="wfb-select" value={job} onChange={(event) => setChosen(event.target.value)}>
              {jobs.map((id) => (
                <option key={id} value={id}>
                  {String(getIn(doc, ["value", "jobs", id, "value", "name"]) ?? id)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {job === undefined ? (
          <button
            type="button"
            className="wfb-add wfb-add-job"
            onClick={() => {
              apply(mode === "general" ? { op: "addJob" } : { op: "addJob", job: githubJob([]) });
            }}
          >
            + Start the first column of blocks
          </button>
        ) : (
          <ol className="wfb-simple-column" aria-label={`The blocks of the job ${job}`}>
            {blocks.map((block) => (
              <Fragment key={pathKey(block.at)}>
                <AddBetween job={job} index={block.index} open={adding === block.index} onOpen={setAdding} />
                <SimpleBlockCard job={job} block={block} count={blocks.length} output={block.id === undefined ? undefined : outputs.get(block.id)} />
              </Fragment>
            ))}
            <AddBetween job={job} index={blocks.length} open={adding === blocks.length} onOpen={setAdding} />
          </ol>
        )}
      </div>
      <div className="wfb-side">
        <RunPanel
          can={can}
          state={state}
          onRun={() => void run()}
          onStop={() => {
            cancel("stop");
            setState((now) => ({ ...now, running: false, error: "You stopped the run." }));
          }}
        />
        {hidden !== undefined && (hidden.starts > 0 || hidden.inputs > 0 || hidden.jobs > 0 || hidden.steps > 0) ? (
          <section className="wfb-card" aria-label="The parts in the full view">
            <p className="wfb-note">
              {[
                hidden.starts > 0 ? `${String(hidden.starts)} ${hidden.starts === 1 ? "start" : "starts"}` : "",
                hidden.inputs > 0 ? `${String(hidden.inputs)} ${hidden.inputs === 1 ? "input" : "inputs"}` : "",
                hidden.jobs > 0 ? `${String(hidden.jobs)} other ${hidden.jobs === 1 ? "job" : "jobs"}` : "",
                hidden.steps > 0 ? `${String(hidden.steps)} other ${hidden.steps === 1 ? "step" : "steps"}` : "",
              ]
                .filter((part) => part !== "")
                .join(", ")}
              {" stay as they are. The full view changes them."}
            </p>
            <button type="button" className="wfb-btn" onClick={props.onFull}>
              Open the full view
            </button>
          </section>
        ) : null}
        <AllProblems issues={issues} calm={props.calm} />
      </div>
    </div>
  );
}

/**
 * This function gives the catalog for the first step of a new workflow. Only the sample gives a first step. The first
 * entry of a host catalog is not a good first step, so a host catalog gives a new workflow with no step.
 */
function newStepCatalog(catalog: Catalog): Catalog {
  return catalog === SAMPLE_CATALOG ? catalog : EMPTY_CATALOG;
}

/** The issues of a calm workflow: none. */
const NO_ISSUES: readonly WorkflowIssue[] = [];

/** This function gives the number of steps in all jobs of a workflow document. */
function stepCount(doc: unknown): number {
  return keysOf(getIn(doc, ["value", "jobs"])).reduce((sum, id) => {
    const steps = getIn(doc, ["value", "jobs", id, "value", "steps"]);
    return sum + (Array.isArray(steps) ? steps.length : 0);
  }, 0);
}

/**
 * This function gives the undo group of an operation. The edits of one value (`set` at one path) or of the name join
 * in one step of undo while a person types. Each other operation is a step of its own.
 */
function editGroup(operation: Operation): string | undefined {
  if (operation.op === "set" && Array.isArray(operation["at"])) return `set ${pathKey(operation["at"] as Path)}`;
  if (operation.op === "setName") return "setName";
  return undefined;
}

/** A workflow that a person opens in place of the open one: from the menu Open, from the gallery, or from pasted YAML. */
type Replacement = { readonly name: string } & (
  | { readonly source: "open"; readonly saved: SavedWorkflow }
  | { readonly source: "open"; readonly saved: undefined; readonly start: string }
  | { readonly source: "starter"; readonly starter: OpenStarter }
  | { readonly source: "yaml"; readonly doc: unknown; readonly problems: readonly string[] }
);

/** This function makes the span of one request to open a workflow (`loaded`, `asked`) or of one answer (`replaced`, `kept`). */
function replaceSpan(tracer: BuilderTracer | undefined, next: Replacement, result: "loaded" | "asked" | "replaced" | "kept"): void {
  endSpan(startSpan(tracer, BUILDER_SPANS.replace, { "workflow.builder.replace.source": next.source, "workflow.builder.replace.result": result }), undefined);
}

/** The question before a load replaces unsaved edits. The focus starts on the answer that keeps the edits. */
function ReplaceQuestion({ next, canSave, onAnswer }: { readonly next: Replacement; readonly canSave: boolean; readonly onAnswer: (answer: "replaced" | "kept") => void }) {
  const words = useId();
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => keep.current?.focus(), [next]);
  return (
    <section className="wfb-replace" role="alertdialog" aria-label="Unsaved edits" aria-describedby={words}>
      <p id={words} className="wfb-replace-words">
        <strong>{next.name}</strong> replaces the open workflow and its unsaved edits. Undo does not bring them back.
        {canSave ? " To have the two, keep the edits and save them first." : null}
      </p>
      <button ref={keep} type="button" className="wfb-btn" data-variant="primary" onClick={() => onAnswer("kept")}>
        Keep the edits
      </button>
      <button type="button" className="wfb-btn" onClick={() => onAnswer("replaced")}>
        Replace the edits
      </button>
    </section>
  );
}

/** This function moves a document to a workspace, with the operation `setWorkspace`. */
function inWorkspace(doc: unknown, workspace: string): unknown {
  const result = applyOperation(doc, { op: "setWorkspace", workspace });
  return result.ok ? result.doc : doc;
}

/** This function reads a sample, or gives a new workflow: a general one for `new`, a GitHub one for `new-github`. */
function startDoc(id: string, catalog: Catalog = SAMPLE_CATALOG): { readonly doc: unknown; readonly problems: readonly string[] } {
  if (id === "new") return { doc: newGeneralWorkflow(catalog), problems: [] };
  const sample = WORKFLOW_SAMPLES.find((item) => item.id === id);
  if (sample === undefined) return { doc: newWorkflow(), problems: [] };
  const result = fromGitHub(sample.text, { file: `${sample.id}.yml` });
  return result.ok ? { doc: result.doc, problems: result.issues.map((issue) => issue.message) } : { doc: newWorkflow(), problems: result.issues.map((issue) => issue.message) };
}

/**
 * The workflow builder. A person builds a workflow with clicks: triggers, jobs, needs and steps, and each expression
 * as blocks. A general workflow calls the procedures of a catalog. A GitHub workflow uses actions and scripts. The
 * check, the diagram of the jobs, the document and the YAML follow each change.
 */
export default function WorkflowBuilder({ store, starters, workspace, starts: hostStarts, manifest, manifestUrl, hosts, nextFires = homeNextFires, view: firstView = "full", run, tracer, workspaces, onWorkspace, doc: firstDoc, workflowId, onEdit, proposal, onDecide }: WorkflowBuilderProps = {}): JSX.Element {
  const [start, setStart] = useState("new");
  // The view: the simple column of blocks or the full form. The two views edit one document, thus a switch loses no field.
  const [view, setView] = useState<BuilderView>(firstView);
  // The reason of the next unmount of the simple view. It ends the span of a live run with this reason.
  const leaving = useRef<RunEnd>("unmount");
  const hostCatalog = manifest !== undefined || manifestUrl !== undefined;
  // The edit history of the open document (the entry /versions of coeval): undo, redo, and the changes after the last save or load.
  const [history, setHistory] = useState<EditHistory<unknown>>(() => {
    if (firstDoc !== undefined) return historyOf(firstDoc);
    const first = startDoc("new", newStepCatalog(firstCatalog(manifest, manifestUrl).catalog)).doc;
    return historyOf(workspace === undefined ? first : inWorkspace(first, workspace));
  });
  const doc = history.present;
  // The catalog of procedures: the manifest of the host, the manifest at its address, or the sample. New props replace a loaded catalog.
  const [catalog, setCatalog] = useState<Catalog>(() => firstCatalog(manifest, manifestUrl).catalog);
  const [catalogSource, setCatalogSource] = useState(() => firstCatalog(manifest, manifestUrl).source);
  const [given, setGiven] = useState({ manifest, manifestUrl });
  const [loads, setLoads] = useState(0);
  if (given.manifest !== manifest || given.manifestUrl !== manifestUrl) {
    setGiven({ manifest, manifestUrl });
    const next = firstCatalog(manifest, manifestUrl);
    setCatalog(next.catalog);
    setCatalogSource(next.source);
  }
  useEffect(() => {
    if (manifest !== undefined || manifestUrl === undefined) return;
    let current = true;
    loadCatalog(manifestUrl)
      .then((loaded) => {
        if (!current) return;
        setCatalog(loaded);
        setCatalogSource(loaded.entries.length === 0 ? `The catalog of the host did not load. ${loaded.problems.join(" ")}` : loaded.problems.length === 0 ? HOST_SOURCE : `${HOST_SOURCE} It has problems: ${loaded.problems.slice(0, 2).join(" ")}`);
      })
      .catch((error: unknown) => {
        if (current) setCatalogSource(`The catalog of the host did not load. ${error instanceof Error ? error.message : String(error)}`);
      });
    return () => {
      current = false;
    };
  }, [manifest, manifestUrl, loads]);
  // The mode comes from the steps of the document. A document with no step of one mode keeps the mode of its load.
  const [loadedMode, setMode] = useState<Mode>("general");
  const mode: Mode = useMemo(() => modeOfDoc(doc) ?? loadedMode, [doc, loadedMode]);
  const [savedId, setSavedId] = useState<string | undefined>(undefined);
  // The id that the host gives for the first document. A load of another workflow clears it.
  const [firstId, setFirstId] = useState(workflowId);
  // A host can give another workspace with the open workflow (the update of mountBuilder). The workflow moves to it, and the next Save makes a new saved workflow there.
  const [placed, setPlaced] = useState(workspace);
  // The load that waits for the answer of the person, because it replaces unsaved edits.
  const [asked, setAsked] = useState<Replacement | undefined>(undefined);
  if (workspace !== placed) {
    setPlaced(workspace);
    setSavedId(undefined);
    setAsked(undefined);
    // The move is not an edit: each document of the history moves, thus the undo, the saved state and the check stay the same.
    if (workspace !== undefined && mode === "general") setHistory(mapHistory(history, (one) => inWorkspace(one, workspace)));
  }
  // A save, or an undo of each edit, leaves no unsaved edit. Then the question has no reason.
  if (asked !== undefined && !isDirty(history)) setAsked(undefined);
  // The catalog of starts: the one of the host, or the sample. A new catalog of the host replaces a loaded one.
  const [starts, setStarts] = useState<Starts>(() => (hostStarts === undefined ? SAMPLE_STARTS : startsOf(hostStarts)));
  const [startsSource, setStartsSource] = useState(hostStarts === undefined ? SAMPLE_STARTS_SOURCE : HOST_STARTS_SOURCE);
  const [givenStarts, setGivenStarts] = useState(hostStarts);
  if (hostStarts !== givenStarts) {
    setGivenStarts(hostStarts);
    setStarts(hostStarts === undefined ? SAMPLE_STARTS : startsOf(hostStarts));
    setStartsSource(hostStarts === undefined ? SAMPLE_STARTS_SOURCE : HOST_STARTS_SOURCE);
  }
  const zones = useId();
  const zoneList = useMemo(() => timeZones(), []);
  const procedures = useMemo(() => proceduresOfCatalog(catalog), [catalog]);
  const hashes: CatalogHashes = useMemo(() => ({ procedures: catalogHash(catalog), starts: startsHash(starts) }), [catalog, starts]);
  // A new catalog shows the changes of the procedures that the open workflow calls. A load of another workflow clears them.
  const [shownCatalog, setShownCatalog] = useState(catalog);
  const [catalogChanges, setCatalogChanges] = useState<readonly CatalogChange[]>([]);
  if (shownCatalog !== catalog) {
    setShownCatalog(catalog);
    setCatalogChanges(catalogDiff(shownCatalog, catalog, procedureKeysOf(doc)));
  }
  const [importProblems, setImportProblems] = useState<readonly string[]>([]);
  const [selected, setSelected] = useState<Selection | undefined>(undefined);
  const [message, setMessage] = useState<{ readonly text: string; readonly tone: MessageTone }>({ text: "", tone: "problem" });
  const [pasting, setPasting] = useState(false);
  const [gallery, setGallery] = useState(false);
  const [templating, setTemplating] = useState(false);
  // The starter of the open workflow. A load of another workflow clears it, and a use of a starter sets it after the load.
  const [starter, setStarter] = useState<OpenStarter | undefined>(undefined);
  const [pasted, setPasted] = useState("");
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const [version, setVersion] = useState(0);
  const live = useDeferredValue(doc);
  const checked = useMemo(() => (mode === "general" ? checkWorkflow(live, { procedures, starts: starts.entries, catalogs: hashes, ...(hosts === undefined ? {} : { hosts }) }) : checkGitHub(live)), [live, mode, procedures, starts, hosts, hashes]);
  // A new workflow with no step and no edit is calm: the bar tells the first task, and the check counts problems after the first edit.
  const calm = (start === "new" || start === "new-github") && savedId === undefined && !canUndo(history) && stepCount(doc) === 0;
  const issues = calm ? NO_ISSUES : checked;
  const unchecked = useMemo(() => new Set(grantsUnknown(catalog).map((entry) => entry.key)), [catalog]);
  const startCatalog = mode === "general" ? starts : GITHUB_STARTS;
  const messageTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const say = (text: string, tone: MessageTone = "problem") => {
    setMessage({ text, tone });
    clearTimeout(messageTimer.current);
    messageTimer.current = setTimeout(() => setMessage({ text: "", tone: "problem" }), 6000);
  };
  /** This function gives an edit to the host. A broken function of the host changes nothing in the builder. */
  const told = (edit: BuilderEdit): void => {
    try {
      onEdit?.(edit);
    } catch {
      // A host that throws does not stop an edit.
    }
  };
  const load = (next: unknown, problems: readonly string[]) => {
    // A load mounts a new simple view, thus it stops a live run.
    leaving.current = "load";
    setFirstId(undefined);
    setHistory(historyOf(next));
    told({ change: LOAD_CHANGE, doc: next });
    setImportProblems(problems);
    setCatalogChanges([]);
    setSelected(undefined);
    setOpened(undefined);
    setStarter(undefined);
    setVersion((n) => n + 1);
  };
  /** This function opens the full view. The simple view goes, thus it stops a live run with the reason `view`. */
  const showFull = () => {
    leaving.current = "view";
    setView("full");
  };
  /**
   * This function applies one operation to the open document. A refusal leaves the document as it is and tells the
   * reason. The document changes only through this function and a load.
   */
  const apply = (operation: Operation): OperationResult => {
    // Each edit command gets a span of the tracer of the host: the operation, the view, and the reason of a refusal.
    const span = startSpan(tracer, BUILDER_SPANS.edit, { "workflow.operation": operation.op, "workflow.builder.view": view });
    const result = applyOperation(doc, operation, { catalog }, GITHUB_OPERATIONS);
    endSpan(span, result.ok ? undefined : result.why);
    if (!result.ok) {
      say(result.why);
      return result;
    }
    told({ change: operation, doc: result.doc });
    // The keys of one field join: the edits of one value in one second are one step of undo.
    const group = editGroup(operation);
    const at = Date.now();
    // Two operations of one event both start from the document of the last render, thus the second one is applied again to the newer document.
    setHistory((current) => {
      if (current.present === doc) return recordEdit(current, result.doc, { group, at });
      const again = applyOperation(current.present, operation, { catalog }, GITHUB_OPERATIONS);
      return again.ok ? recordEdit(current, again.doc, { group, at }) : current;
    });
    return result;
  };
  // A proposal is for the workflow that is open when it arrives. A load of another workflow closes it, and so does a decision.
  const algebra = useMemo(() => workflowChanges({ table: GITHUB_OPERATIONS, context: { catalog } }), [catalog]);
  const [proposed, setProposed] = useState({ id: proposal?.id, version, open: true });
  if (proposed.id !== proposal?.id) setProposed({ id: proposal?.id, version, open: true });
  /** This function applies the kept changes of the proposal as one edit, and gives the decision to the host. The span has counts only. */
  const decideProposal = (keep: readonly number[]): void => {
    if (proposal === undefined) return;
    const span = startSpan(tracer, BUILDER_SPANS.proposal, { "workflow.builder.proposal.changes": proposal.changes.length, "workflow.builder.proposal.kept": keep.length });
    const read = decideOn(algebra, doc, proposal.changes, keep);
    endSpan(span, read.ok ? undefined : "The kept changes do not fit the open workflow.");
    if (!read.ok) {
      say(read.why);
      return;
    }
    const { decision } = read;
    let next = doc;
    for (const change of decision.kept) {
      const step = applyOperation(next, change, { catalog }, GITHUB_OPERATIONS);
      if (step.ok) next = step.doc;
      told({ change, doc: next });
    }
    setHistory((current) => recordEdit(current, decision.doc));
    setProposed((last) => ({ ...last, open: false }));
    setSelected(undefined);
    try {
      onDecide?.({ id: proposal.id, decisions: decision.decisions, doc: decision.doc });
    } catch {
      // A host that throws does not stop a decision.
    }
    say(keep.length === 0 ? "The proposal is dropped. The workflow did not change." : `${String(keep.length)} of ${String(proposal.changes.length)} changes are in the workflow. Undo removes them.`, "done");
  };
  /** This function gives back the document before the last edit (undo), or after the last undo (redo). Each one gets a span. */
  const travel = (kind: "undo" | "redo"): void => {
    const can = kind === "undo" ? canUndo(history) : canRedo(history);
    const span = startSpan(tracer, BUILDER_SPANS.edit, { "workflow.operation": kind, "workflow.builder.view": view });
    endSpan(span, can ? undefined : `There is no edit to ${kind}.`);
    if (!can) return;
    setHistory((current) => (kind === "undo" ? undo(current) : redo(current)));
    told({ change: { op: kind }, doc: (kind === "undo" ? undo(history) : redo(history)).present });
    setSelected(undefined);
  };
  // The saved workflows of the workspace, for the menu Open, and the save and the remove of the open workflow.
  const saved = useSaved(store, workspace);
  const [busy, setBusy] = useState(false);
  const save = (): void => {
    if (store === undefined) return;
    const secrets = secretValuesIn(doc);
    if (secrets.length > 0) {
      say(`Not saved: ${secrets[0]?.at ?? "/"} holds ${secrets[0]?.kind ?? "a secret"}. Put the name of a secret there, not its value.`);
      return;
    }
    const into = workspace ?? "default";
    const name = nameOf(doc);
    const id = savedId ?? newSavedId(name, new Date());
    // A save of a general workflow stamps the hashes of the open catalogs in the document.
    const body = mode === "general" ? withCatalogs(inWorkspace(doc, into), hashes) : doc;
    setBusy(true);
    store
      .save({ id, name, mode, workspace: into, updated: new Date().toISOString(), doc: body })
      .then(() => {
        setSavedId(id);
        setHistory((current) => markSaved(current, body));
        say(`Saved “${name}” in the workspace ${into}.`, "done");
        return saved.refresh();
      })
      .catch((error: unknown) => say(`Not saved: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => setBusy(false));
  };
  const remove = (): void => {
    if (store === undefined || savedId === undefined) return;
    setBusy(true);
    store
      .remove(savedId)
      .then(() => {
        setSavedId(undefined);
        say("Removed. The workflow stays on the page until you start another one.", "done");
        return saved.refresh();
      })
      .catch((error: unknown) => say(`Not removed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => setBusy(false));
  };
  // The starters of the workspace: the save of the open workflow as a starter, and the remove of a starter.
  const own = useWorkspaceStarters(starters, workspace);
  /** This function does one change of the starters in a span of the tracer of the host. The span has no title and no value of the workflow. */
  const changeStarters = (change: "save" | "remove", facts: Readonly<Record<string, string | number>>, work: () => Promise<void>, done: string): void => {
    const span = startSpan(tracer, BUILDER_SPANS.starter, { "workflow.builder.starter.op": change, ...facts });
    setBusy(true);
    // A port that throws before its promise is the same as a promise that rejects.
    Promise.resolve()
      .then(work)
      .then(() => {
        endSpan(span, undefined);
        if (change === "save") setTemplating(false);
        say(done, "done");
        return own.refresh();
      })
      .catch((error: unknown) => {
        endSpan(span, `The port of the starters failed at ${change}.`);
        say(`${change === "save" ? "Not saved" : "Not removed"}: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => setBusy(false));
  };
  const saveStarter = (form: StarterForm): void => {
    if (starters === undefined) return;
    const made = starterOf(doc, form, { mode, workspace: workspace ?? "default", now: new Date(), saved: own.items ?? [] });
    if (!made.ok) {
      say(`Not saved: ${made.why}`);
      return;
    }
    changeStarters("save", { "workflow.builder.starter.mode": mode, "workflow.builder.starter.blanks": made.starter.blanks.length }, () => starters.save(made.starter), `Saved the starter “${made.starter.title}”. It is in the gallery.`);
  };
  // A workflow with a store has a save. Its changes after the last save or load get a mark, and a warning before the page goes.
  const dirty = store !== undefined && isDirty(history);
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  // The run of the bar: it opens the simple view, and the simple view starts the run when it has no problem.
  const runAsk = useRef(false);
  const [runs, setRuns] = useState(0);
  const openStarter = (chosen: OpenStarter) => {
    const next = starterDoc(chosen);
    const general = starterMode(chosen) === "general";
    setStart(`starter:${chosen.id}`);
    setMode(starterMode(chosen));
    setSavedId(undefined);
    load(general && workspace !== undefined ? inWorkspace(next.doc, workspace) : next.doc, next.problems);
    setStarter(chosen);
    setGallery(false);
    say(`The starter ${chosen.title} is open.${chosen.blanks.length === 0 ? "" : " Fill each blank."}`, "done");
  };
  /** This function opens a workflow in place of the open one. Only `replace` and the answer to its question call it. */
  const open = (next: Replacement): void => {
    setAsked(undefined);
    switch (next.source) {
      case "starter":
        openStarter(next.starter);
        return;
      case "yaml":
        setStart("pasted");
        setMode("github");
        setSavedId(undefined);
        load(next.doc, next.problems);
        setPasting(false);
        return;
      case "open": {
        if (next.saved !== undefined) {
          setStart("saved");
          setMode(next.saved.mode);
          setSavedId(next.saved.id);
          load(next.saved.doc, []);
          return;
        }
        setStart(next.start);
        setMode(next.start === "new" ? "general" : "github");
        setSavedId(undefined);
        const first = startDoc(next.start, newStepCatalog(catalog));
        load(next.start === "new" && workspace !== undefined ? inWorkspace(first.doc, workspace) : first.doc, first.problems);
      }
    }
  };
  /** The element with the focus before the question. It gets the focus back when the person keeps the edits. */
  const askedFrom = useRef<HTMLElement | undefined>(undefined);
  const figure = useRef<HTMLElement>(null);
  /** This function opens a workflow in place of the open one. With unsaved edits, it asks the person first. */
  const replace = (next: Replacement): void => {
    const ask = isDirty(history);
    replaceSpan(tracer, next, ask ? "asked" : "loaded");
    if (!ask) {
      open(next);
      return;
    }
    const root = figure.current?.getRootNode();
    const active = root !== undefined && "activeElement" in root ? root.activeElement : null;
    // A second request during a question replaces the question, and the focus then is on the question.
    if (active instanceof HTMLElement && active.closest(".wfb-replace") === null) askedFrom.current = active;
    setAsked(next);
  };
  /** This function reads the answer of the person: open the workflow of the question, or keep the edits. */
  const answer = (kind: "replaced" | "kept"): void => {
    if (asked === undefined) return;
    replaceSpan(tracer, asked, kind);
    if (kind === "replaced") {
      open(asked);
      return;
    }
    setAsked(undefined);
    askedFrom.current?.focus();
  };
  const builder: Builder = {
    doc,
    issues,
    selected,
    select: setSelected,
    put: (at, value) => apply({ op: "set", at, value }),
    apply,
    say,
    mode,
    catalog,
    hosts,
    unchecked,
    nextFires,
    self: savedId ?? firstId,
  };
  /** Ctrl+Z gives undo, and Ctrl+Shift+Z or Ctrl+Y gives redo. Escape keeps the edits of an open question, or closes the blocks. The pasted YAML and the search keep the undo of the browser. */
  const onKey = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === "Escape" && asked !== undefined) {
      answer("kept");
      return;
    }
    if (event.key === "Escape" && selected !== undefined) {
      setSelected(undefined);
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest(".wfb-paste, .wfb-picker-body") !== null) return;
    const key = event.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    event.preventDefault();
    travel(key === "y" || event.shiftKey ? "redo" : "undo");
  };
  const ioCount = countAt(doc, ["value", "inputs"]) + countAt(doc, ["value", "env"]) + countAt(doc, ["value", "outputs"]);
  const ioProblems = issues.filter((issue) => issue.at[1] === "inputs" || issue.at[1] === "env" || issue.at[1] === "outputs").length;
  const jobs = keysOf(getIn(doc, ["value", "jobs"]));
  const triggers = getIn(doc, ["value", "triggers"]);
  const triggerList = Array.isArray(triggers) ? triggers : [];

  return (
    <BuilderContext.Provider value={builder}>
      <figure ref={figure} className="wfb" onKeyDown={onKey}>
        <div className="wfb-bar wfb-head" role="group" aria-label="The open workflow">
          <input className="wfb-lit wfb-name" aria-label="Name" value={String(getIn(doc, ["value", "name"]) ?? "")} onChange={(event) => apply({ op: "setName", name: event.target.value })} />
          <select
            className="wfb-select wfb-open"
            aria-label="Open a workflow"
            value={savedId !== undefined && (saved.items ?? []).some((item) => item.id === savedId) ? `${SAVED}${savedId}` : start}
            onChange={(event) => {
              const value = event.target.value;
              if (value.startsWith(SAVED)) {
                const item = saved.items?.find((entry) => entry.id === value.slice(SAVED.length));
                if (item !== undefined) replace({ source: "open", name: item.name, saved: item });
                return;
              }
              replace({ source: "open", name: event.target.selectedOptions[0]?.textContent ?? value, saved: undefined, start: value });
            }}
          >
            {starter !== undefined && start === `starter:${starter.id}` ? (
              <option value={start} disabled>
                {`The starter: ${starter.title}`}
              </option>
            ) : null}
            {start === "saved" && savedId === undefined ? (
              <option value="saved" disabled>
                A removed workflow
              </option>
            ) : null}
            {start === "pasted" ? (
              <option value="pasted" disabled>
                The pasted YAML
              </option>
            ) : null}
            <optgroup label="New">
              <option value="new">A new workflow: any procedure</option>
              <option value="new-github">A new GitHub workflow</option>
            </optgroup>
            {store === undefined ? null : (
              <optgroup label={saved.items === undefined ? "Saved: reading…" : saved.items.length === 0 ? "Saved: none yet" : `Saved in ${workspace ?? "default"}`}>
                {(saved.items ?? []).map((item) => (
                  <option key={item.id} value={`${SAVED}${item.id}`}>
                    {item.name} ({item.mode === "general" ? "procedures" : "GitHub"})
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Samples">
              {WORKFLOW_SAMPLES.map((sample) => (
                <option key={sample.id} value={sample.id}>
                  {sample.label}
                </option>
              ))}
            </optgroup>
          </select>
          <button type="button" className="wfb-btn" aria-expanded={gallery} onClick={() => setGallery(!gallery)}>
            {`Starters (${String(STARTERS.length + (own.items?.length ?? 0))})`}
          </button>
          {starters === undefined ? null : (
            <button type="button" className="wfb-btn" aria-expanded={templating} disabled={calm} onClick={() => setTemplating(!templating)}>
              Save as a starter
            </button>
          )}
          <button type="button" className="wfb-btn" aria-expanded={pasting} onClick={() => setPasting(!pasting)}>
            Paste YAML
          </button>
          {workspaces !== undefined && workspaces.length > 1 && onWorkspace !== undefined ? (
            <select className="wfb-select" aria-label="The workspace to save into" value={workspace ?? ""} onChange={(event) => onWorkspace(event.target.value)}>
              {workspace === undefined || workspaces.includes(workspace) ? null : <option value={workspace}>{workspace}</option>}
              {workspaces.map((one) => (
                <option key={one} value={one}>
                  {`workspace: ${one}`}
                </option>
              ))}
            </select>
          ) : workspace === undefined ? null : (
            <span className="wfb-tag">workspace: {workspace}</span>
          )}
          <span className="wfb-tag" data-mode={mode} title="The steps of the document give the mode.">
            {mode === "general" ? "A general workflow" : "A GitHub workflow"}
          </span>
          <Verdict issues={issues} calm={calm} live />
          <span className="wfb-undo" role="group" aria-label="Undo and redo">
            <button type="button" className="wfb-btn" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!canUndo(history)} onClick={() => travel("undo")}>
              ↶ Undo
            </button>
            <button type="button" className="wfb-btn" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo(history)} onClick={() => travel("redo")}>
              ↷ Redo
            </button>
          </span>
          {store === undefined ? null : (
            <span className="wfb-saved" role="group" aria-label={`The saved workflows of the workspace ${workspace ?? "default"}`}>
              <span className="wfb-dirty" role="status" data-dirty={dirty ? "" : undefined}>
                {dirty ? "Unsaved changes" : savedId === undefined ? "" : "✓ Saved"}
              </span>
              <button type="button" className="wfb-btn" data-variant="primary" disabled={busy} onClick={save}>
                {savedId === undefined ? "Save" : "Save changes"}
              </button>
              {savedId === undefined ? null : (
                <button type="button" className="wfb-btn" disabled={busy} onClick={remove}>
                  Remove
                </button>
              )}
            </span>
          )}
          {run === undefined ? null : (
            <button
              type="button"
              className="wfb-btn"
              data-variant="primary"
              disabled={calm || checked.some((issue) => issue.level === "error")}
              title="Run the workflow. The simple view shows the output of each block."
              onClick={() => {
                runAsk.current = true;
                setRuns((n) => n + 1);
                if (view !== "simple") setView("simple");
              }}
            >
              ▶ Run
            </button>
          )}
          <span className="wfb-views" role="group" aria-label="The view">
            {(["simple", "full"] as const).map((one) => (
              <button key={one} type="button" className="wfb-btn" aria-pressed={view === one} onClick={() => (one === "full" ? showFull() : setView(one))}>
                {one === "simple" ? "Simple" : "Full"}
              </button>
            ))}
          </span>
        </div>
        {asked === undefined ? null : <ReplaceQuestion next={asked} canSave={store !== undefined} onAnswer={answer} />}
        {templating && starters !== undefined ? (
          <StarterFormCard key={`starter-form-${String(version)}`} doc={doc} name={starter?.title ?? nameOf(doc)} mode={mode} workspace={workspace ?? "default"} known={starter?.blanks ?? []} saved={own.items ?? []} busy={busy} onSave={saveStarter} onClose={() => setTemplating(false)} />
        ) : null}
        {gallery ? (
          <StarterGallery
            onUse={(chosen) => replace({ source: "starter", name: chosen.title, starter: chosen })}
            first={
              starters === undefined ? null : (
                <WorkspaceStarterGroup
                  starters={own}
                  workspace={workspace ?? "default"}
                  busy={busy}
                  onUse={(chosen) => replace({ source: "starter", name: chosen.title, starter: chosen })}
                  onRemove={(one) => changeStarters("remove", { "workflow.builder.starter.mode": one.mode }, () => starters.remove(one.id), `Removed the starter “${one.title}”.`)}
                />
              )
            }
          />
        ) : null}
        {pasting ? (
          <form
            className="wfb-paste"
            onSubmit={(event) => {
              event.preventDefault();
              const result = fromGitHub(pasted, { file: "pasted.yml" });
              if (result.ok) replace({ source: "yaml", name: "The pasted YAML", doc: result.doc, problems: result.issues.map((issue) => issue.message) });
              else setImportProblems(result.issues.map((issue) => issue.message));
            }}
          >
            <label className="wfb-field">
              <span>The YAML of a GitHub workflow</span>
              <textarea className="wfb-script" rows={8} value={pasted} onChange={(event) => setPasted(event.target.value)} />
            </label>
            <button type="submit" className="wfb-btn" data-variant="primary">
              Read the YAML
            </button>
          </form>
        ) : null}
        {catalogChanges.length > 0 ? (
          <section className="wfb-changes" aria-label="The changes of the new catalog">
            <p className="wfb-note">
              The new catalog changes {catalogChanges.length === 1 ? "one procedure" : `${catalogChanges.length} procedures`} of this workflow.
            </p>
            <ul className="wfb-problems">
              {catalogChanges.map((change) => (
                <li key={change.key} data-level={change.kind === "removed" ? "error" : "warning"}>
                  <span className="wfb-problem-mark" aria-hidden="true">{change.kind === "removed" ? "!" : "?"}</span>
                  <code>{change.key}</code> {change.what.join(" ")}
                </li>
              ))}
            </ul>
            <button type="button" className="wfb-btn" onClick={() => setCatalogChanges([])}>
              Close the changes
            </button>
          </section>
        ) : null}
        {importProblems.length > 0 ? (
          <ul className="wfb-problems wfb-import">
            {importProblems.map((problem, index) => (
              <li key={index} data-level="error">
                <span className="wfb-problem-mark" aria-hidden="true">!</span>
                {problem}
              </li>
            ))}
          </ul>
        ) : null}
        {proposal !== undefined && proposed.open && proposed.version === version ? <ProposalCard key={proposal.id} proposal={proposal} doc={doc} algebra={algebra} onDecide={decideProposal} /> : null}
        <p className="wfb-message" role="status" data-tone={message.tone}>
          {message.text}
        </p>
        {view === "simple" ? <SimpleView key={`simple-${String(version)}`} run={run} workspace={workspace} tracer={tracer} leaving={leaving} onFull={showFull} runAsk={runAsk} runs={runs} calm={calm} /> : null}
        {view === "full" ? (
        <div className="wfb-grid" key={version}>
          <div className="wfb-form">
            <section className="wfb-section" aria-label="The workflow">
              <div className="wfb-triggers" role="group" aria-label="What starts the workflow">
                <span className="wfb-place-label">Starts</span>
                <ol className="wfb-starts">
                  {triggerList.map((trigger, index) => (
                    <StartRow key={index} index={index} entry={startEntryOf(startCatalog, trigger)} zones={zones} />
                  ))}
                </ol>
                <StartPicker starts={startCatalog} />
                {mode === "general" && triggerList.some((trigger) => getIn(trigger, ["type", 1]) === "schedule") ? (
                  <datalist id={zones}>
                    {zoneList.map((zone) => (
                      <option key={zone} value={zone} />
                    ))}
                  </datalist>
                ) : null}
              </div>
              <Problems at={["value", "triggers"]} exact />
            </section>
            {jobs.map((id) => (
              <JobCard key={id} id={id} opened={opened} />
            ))}
            <button
              type="button"
              className="wfb-add wfb-add-job"
              onClick={() => {
                if (mode === "general") {
                  apply({ op: "addJob" });
                  return;
                }
                const added = apply({ op: "addJob", job: githubJob([actionStep("actions/checkout@v4")]) });
                if (added.ok && added.created !== undefined) setOpened(pathKey(["value", "jobs", added.created, "value", "steps", 0]));
              }}
            >
              + Add a job
            </button>
            {(mode === "general" && jobs.length > 0) || jobGroups(doc).length > 0 ? (
              <Fold title="Loops of jobs" count={jobGroups(doc).length} start={jobGroups(doc).length > 0}>
                <JobGroups jobs={jobs} />
              </Fold>
            ) : null}
            {mode === "general" ? (
              <Fold title="Inputs and outputs" count={ioCount} start={ioCount + ioProblems > 0}>
                <WorkflowInputs />
                <NamedValues at={["value", "env"]} what="env value" title="Env of the workflow" />
                <NamedValues at={["value", "outputs"]} what="output" title="Outputs of the workflow" />
              </Fold>
            ) : null}
          </div>
          <div className="wfb-side">
            <Diagram doc={live} issues={issues} />
            {starter === undefined ? null : <StarterBlanks starter={starter} doc={live} />}
            <AllProblems issues={issues} calm={calm} />
            {mode === "general" ? (
              <CatalogPanel
                source={catalogSource}
                starts={starts}
                startsSource={startsSource}
                onLoad={(next, source) => {
                  setCatalog(next);
                  setCatalogSource(source);
                  // The sample starts are not facts of the host: a live catalog keeps only the base starts until the host gives its starts.
                  if (starts === SAMPLE_STARTS) {
                    setStarts({ entries: BASE_STARTS, problems: [] });
                    setStartsSource("The base starts only. Load the starts of the host for its events and feeds.");
                  }
                }}
                onStarts={(next, source) => {
                  setStarts(next);
                  setStartsSource(source);
                }}
                resetLabel={hostCatalog ? "Use the catalog of the host" : "Use the samples"}
                onSample={() => {
                  if (hostCatalog) {
                    // The host gave the catalog and the starts: the button gives them again, not the samples.
                    const first = firstCatalog(manifest, manifestUrl);
                    setCatalog(first.catalog);
                    setCatalogSource(first.source);
                    setLoads((n) => n + 1);
                    setStarts(hostStarts === undefined ? { entries: BASE_STARTS, problems: [] } : startsOf(hostStarts));
                    setStartsSource(hostStarts === undefined ? "The base starts only. Load the starts of the host for its events and feeds." : HOST_STARTS_SOURCE);
                    return;
                  }
                  setCatalog(SAMPLE_CATALOG);
                  setCatalogSource(SAMPLE_SOURCE);
                  setStarts(SAMPLE_STARTS);
                  setStartsSource(SAMPLE_STARTS_SOURCE);
                }}
              />
            ) : null}
            <Views doc={live} />
          </div>
        </div>
        ) : null}
        <p className="wfb-caption">
          Each change is an edit of one workflow document. The check, the diagram, the document and the YAML come from it, thus they always agree. A general step calls a procedure of the catalog, and its inputs come from the schema of the procedure. An imported file keeps its comments.
        </p>
      </figure>
    </BuilderContext.Provider>
  );
}
