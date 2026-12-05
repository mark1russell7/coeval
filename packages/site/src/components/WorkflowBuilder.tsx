import { createContext, useContext, useDeferredValue, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import {
  type Catalog,
  type CatalogEntry,
  addJob,
  addStep,
  checkWorkflow,
  emptyValueOf,
  freeId,
  getIn,
  grantsUnknown,
  moveStep,
  procedureStep,
  proceduresOfCatalog,
  refChoices,
  removeJob,
  renameJob,
  setIn,
  setNeed,
  type RefChoice,
  type WorkflowIssue,
} from "@mark1russell7/workflow";
import { GITHUB_CONTEXT_CHOICES, checkGitHub, fromGitHub, moveToEnv, readText, toGitHub } from "@mark1russell7/workflow-github";
import {
  PALETTE,
  TRIGGER_CHOICES,
  actionStep,
  blockOf,
  expressionText,
  githubJob,
  issuesUnder,
  jobDiagram,
  jobsBoard,
  newGeneralWorkflow,
  newWorkflow,
  pathKey,
  runStep,
  stepPlaces,
  stepProcedure,
  workflowStepTitle,
  triggerText,
  type Path,
} from "../lib/workflow-builder.ts";
import { SAMPLE_CATALOG, filterCatalog, loadCatalog } from "../lib/workflow-catalog.ts";
import { WORKFLOW_SAMPLES } from "../lib/workflow-samples.ts";
import { type SavedWorkflow, type WorkflowStore, nameOf, savedId as newSavedId, secretValuesIn } from "../lib/workflow-store.ts";

/** The mode of the builder: a general workflow calls procedures of a catalog, and a GitHub workflow is for Actions. */
type Mode = "general" | "github";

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
  readonly put: (at: Path, value: unknown) => void;
  readonly change: (next: unknown) => void;
  readonly say: (text: string, tone?: MessageTone) => void;
  readonly mode: Mode;
  readonly catalog: Catalog;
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
  const { doc, issues, change, say } = useBuilder();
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
              className="ce-btn"
              data-variant="primary"
              onClick={() => {
                const moved = moveToEnv(doc, issue.at);
                if (moved.ok) {
                  change(moved.doc);
                  say("The values are in env now. The script reads the variables.", "done");
                } else say(moved.why);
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
              <span key={index} className="wfb-run">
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

/** A place of an expression: its label, its blocks and its problems. */
function Place({ at, label, onRemove }: { readonly at: Path; readonly label: string; readonly onRemove?: () => void }) {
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
      <Problems at={at} />
    </div>
  );
}

/** The tray of blocks and values. It puts a block in the selected place, or a person drags a block to a place. */
function Tray() {
  const { doc, selected, select, put } = useBuilder();
  const [open, setOpen] = useState(false);
  const shown = open || selected !== undefined;
  const choices: readonly RefChoice[] = selected === undefined ? [] : refChoices(doc, selected.at, GITHUB_CONTEXT_CHOICES);
  const groups = [...new Set(PALETTE.map((item) => item.group))];
  const valueGroups = [...new Set(choices.map((choice) => choice.group))];
  const pick = (value: unknown) => {
    if (selected !== undefined) put(selected.at, value);
  };
  return (
    <section className="wfb-tray" data-open={shown ? "" : undefined} aria-label="Blocks and values">
      <div className="wfb-tray-head">
        <p className="wfb-tray-title" aria-live="polite">
          {selected === undefined ? "Select the handle of a value, or drag a block onto a value." : <>Put a block in <strong>{selected.label}</strong></>}
        </p>
        {selected === undefined ? (
          <button type="button" className="ce-btn" aria-expanded={shown} onClick={() => setOpen(!open)}>
            {shown ? "Hide the blocks" : "Show the blocks"}
          </button>
        ) : (
          <button type="button" className="ce-btn" onClick={() => select(undefined)}>
            Done
          </button>
        )}
      </div>
      {shown ? (
        <div className="wfb-tray-body">
          {selected === undefined ? null : (
            <div className="wfb-tray-group">
              <span className="ce-bar-label">This value</span>
              <button type="button" className="wfb-chip" onClick={() => pick({ type: ["ops", "not"], value: [getIn(doc, selected.at) ?? true] })}>
                put it in not
              </button>
              <button type="button" className="wfb-chip" onClick={() => pick("")}>
                empty it
              </button>
            </div>
          )}
          {valueGroups.map((group) => (
            <div key={`v-${group}`} className="wfb-tray-group">
              <span className="ce-bar-label">{group}</span>
              {choices
                .filter((choice) => choice.group === group)
                .map((choice) => (
                  <button key={choice.label} type="button" className="wfb-chip" data-kind="ref" draggable onDragStart={dragOf(choice.doc)} onClick={() => pick(choice.doc)}>
                    {choice.label}
                  </button>
                ))}
            </div>
          ))}
          {groups.map((group) => (
            <div key={group} className="wfb-tray-group">
              <span className="ce-bar-label">{group}</span>
              {PALETTE.filter((item) => item.group === group).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="wfb-chip"
                  data-kind={item.id === "secret" ? "secret" : item.group === "Status" ? "status" : "block"}
                  draggable
                  onDragStart={dragOf(item.make())}
                  disabled={selected === undefined && typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches}
                  onClick={() => pick(item.make())}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </section>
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

/** One step of a job. */
function StepCard({ job, index, count, open }: { readonly job: string; readonly index: number; readonly count: number; readonly open: boolean }) {
  const { doc, issues, put, change, say, catalog } = useBuilder();
  const at: Path = ["value", "jobs", job, "value", "steps", index];
  const step = getIn(doc, at);
  const procedure = stepProcedure(step);
  const kind = procedure === undefined ? getIn(step, ["value", "do", "type", 1]) : "procedure";
  const entry = procedure === undefined ? undefined : catalog.entries.find((item) => item.key === procedure);
  const errors = issuesUnder(issues, at).length;
  const title = workflowStepTitle(step);
  const script = getIn(step, ["value", "do", "value", "script"]);
  return (
    <li className="wfb-step" data-path={pathKey(at)}>
      <details open={open}>
        <summary>
          <span className="wfb-step-kind" data-kind={kind === "action" || kind === "procedure" ? kind : "script"}>{kind === "run" ? "script" : String(kind)}</span>
          <span className="wfb-step-title">{title}</span>
          {errors > 0 ? <span className="wfb-count">{errors} {errors === 1 ? "problem" : "problems"}</span> : null}
        </summary>
        <div className="wfb-step-body">
          <div className="wfb-row">
            <button type="button" className="ce-btn" disabled={index === 0} aria-label={`Move the step ${title} up`} onClick={() => change(moveStep(doc, job, index, index - 1))}>
              ↑ Up
            </button>
            <button type="button" className="ce-btn" disabled={index === count - 1} aria-label={`Move the step ${title} down`} onClick={() => change(moveStep(doc, job, index, index + 1))}>
              ↓ Down
            </button>
            <button type="button" className="ce-btn" aria-label={`Remove the step ${title}`} onClick={() => change(setIn(doc, at, undefined))}>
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
          {stepPlaces(step).map((place) => (
            <Place key={pathKey(place.at)} at={[...at, ...place.at]} label={place.label} onRemove={() => put([...at, ...place.at], undefined)} />
          ))}
          {kind === "action" ? <AddNamed what="input" onAdd={(name) => put([...at, "value", "do", "value", "with", name], "")} /> : null}
          {procedure !== undefined ? <ProcedureInputs at={[...at, "value", "do", "value"]} procedure={procedure} entry={entry} /> : null}
          <AddNamed what="env value" onAdd={(name) => put([...at, "value", "env", name], "")} />
          <Problems at={at} exact />
        </div>
      </details>
    </li>
  );
}

/** One job: its id, its needs, its condition and its steps. */
function JobCard({ id, opened }: { readonly id: string; readonly opened: string | undefined }) {
  const { doc, issues, change, say, mode } = useBuilder();
  const at: Path = ["value", "jobs", id];
  const job = getIn(doc, at);
  const [draft, setDraft] = useState(id);
  const others = keysOf(getIn(doc, ["value", "jobs"])).filter((other) => other !== id);
  const needs = getIn(job, ["value", "needs"]);
  const steps = getIn(job, ["value", "steps"]);
  const list = Array.isArray(steps) ? steps : [];
  const errors = issuesUnder(issues, at).filter((issue) => issue.level === "error").length;
  const rename = () => {
    if (draft === id) return;
    const result = renameJob(doc, id, draft.trim());
    if (result.ok) change(result.doc);
    else {
      say(result.why);
      setDraft(id);
    }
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
        <button type="button" className="ce-btn" aria-label={`Remove the job ${id}`} onClick={() => change(removeJob(doc, id))}>
          Remove
        </button>
      </header>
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
                onClick={() => {
                  const result = setNeed(doc, id, other, !on);
                  if (result.ok) change(result.doc);
                  else say(result.why);
                }}
              >
                {other}
              </button>
            );
          })}
        </div>
      ) : null}
      <Condition at={[...at, "value", "if"]} label={`Run the job ${id} only when`} />
      <Problems at={[...at, "value", "needs"]} />
      <ol className="wfb-steps">
        {list.map((_, index) => (
          <StepCard key={index} job={id} index={index} count={list.length} open={opened === pathKey([...at, "value", "steps", index])} />
        ))}
      </ol>
      {mode === "general" ? (
        <ProcedurePicker
          job={id}
          onPick={(entry) => {
            const taken = list.map((step) => String(getIn(step, ["value", "id"]) ?? ""));
            change(addStep(doc, id, procedureStep(entry, freeId(taken, entry.path[entry.path.length - 1] ?? "step"))));
          }}
        />
      ) : (
        <div className="wfb-row">
          <button type="button" className="wfb-add" onClick={() => change(addStep(doc, id, actionStep("actions/checkout@v4")))}>
            + Use an action
          </button>
          <button type="button" className="wfb-add" onClick={() => change(addStep(doc, id, runStep("echo done")))}>
            + Run a script
          </button>
        </div>
      )}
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

/** The picker of a procedure of the catalog: a search and the first matches. A click adds a step that calls it. */
function ProcedurePicker({ job, onPick }: { readonly job: string; readonly onPick: (entry: CatalogEntry) => void }) {
  const { catalog } = useBuilder();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const matches = filterCatalog(catalog, search);
  const shown = matches.slice(0, 8);
  return (
    <div className="wfb-picker">
      <button type="button" className="wfb-add" aria-expanded={open} onClick={() => setOpen(!open)}>
        + Call a procedure
      </button>
      {open ? (
        <div className="wfb-picker-body" role="group" aria-label={`Pick a procedure for the job ${job}`}>
          <input className="wfb-lit" type="search" placeholder="Search the catalog" aria-label="Search the catalog" value={search} onChange={(event) => setSearch(event.target.value)} />
          <ul className="wfb-picker-list">
            {shown.map((entry) => (
              <li key={entry.key}>
                <button
                  type="button"
                  className="wfb-picker-item"
                  onClick={() => {
                    onPick(entry);
                    setOpen(false);
                    setSearch("");
                  }}
                >
                  <code>{entry.key}</code>
                  {entry.readOnly ? <span className="wfb-tag">reads only</span> : null}
                  {entry.destructive ? <span className="wfb-tag">removes data</span> : null}
                  {entry.description === undefined ? null : <span className="wfb-picker-words">{entry.description}</span>}
                </button>
              </li>
            ))}
          </ul>
          <p className="wfb-note" aria-live="polite">
            {matches.length === 0 ? "No procedure matches." : matches.length > shown.length ? `${String(shown.length)} of ${String(matches.length)} matches. Type more words.` : `${String(matches.length)} ${matches.length === 1 ? "match" : "matches"}.`}
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** The catalog of procedures: its source, its size, and a form that loads the manifest of a host. */
function CatalogPanel({ source, onLoad }: { readonly source: string; readonly onLoad: (catalog: Catalog, source: string) => void }) {
  const { catalog } = useBuilder();
  const unknown = useMemo(() => grantsUnknown(catalog), [catalog]);
  const [address, setAddress] = useState("");
  const [state, setState] = useState("");
  return (
    <section className="wfb-card" aria-label="The catalog of procedures">
      <div className="wfb-card-head">
        <h3 className="ce-panel-title">The catalog</h3>
        <span className="wfb-tag">
          {catalog.entries.length} {catalog.entries.length === 1 ? "procedure" : "procedures"}
        </span>
      </div>
      <p className="wfb-note">{source}</p>
      {unknown.length === 0 ? null : (
        <p className="wfb-note" data-level="warning">
          The check knows no workspace of {unknown.length} {unknown.length === 1 ? "procedure that changes" : "procedures that change"} data ({unknown.slice(0, 3).map((entry) => entry.key).join(", ")}
          {unknown.length > 3 ? ", and more" : ""}). The check cannot see the workspaces that they touch until the client marks them (row W24). Thus &quot;No problem&quot; does not cover their grants.
        </p>
      )}
      <form
        className="wfb-row"
        onSubmit={(event) => {
          event.preventDefault();
          setState("Loading…");
          loadCatalog(address)
            .then((loaded) => {
              if (loaded.entries.length === 0) setState(loaded.problems.join(" ") || "The manifest has no procedure.");
              else {
                onLoad(loaded, `The live catalog of ${address}.`);
                setState(loaded.problems.length === 0 ? "" : loaded.problems.join(" "));
              }
            })
            .catch((error: unknown) => setState(`The load failed: ${error instanceof Error ? error.message : String(error)}`));
        }}
      >
        <input className="wfb-lit" type="url" required placeholder="The address of a manifest" aria-label="The address of the manifest of a host" value={address} onChange={(event) => setAddress(event.target.value)} />
        <button type="submit" className="ce-btn">
          Load
        </button>
        <button type="button" className="ce-btn" onClick={() => onLoad(SAMPLE_CATALOG, SAMPLE_SOURCE)}>
          Use the sample
        </button>
      </form>
      {state === "" ? null : (
        <p className="wfb-note" role="status">
          {state}
        </p>
      )}
    </section>
  );
}

const SAMPLE_SOURCE = "A sample catalog. Its names come from the client packages. Load the manifest of your host for the live list.";

/** The document of the workflow as JSON: the main view of a general workflow. */
function DocumentView({ doc }: { readonly doc: unknown }) {
  const text = useMemo(() => JSON.stringify(doc, null, 2), [doc]);
  return (
    <pre className="wfb-yaml" tabIndex={0} aria-label="The document as JSON">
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
      <div className="wfb-row" role="tablist" aria-label="The views of the workflow">
        <button type="button" role="tab" className="wfb-need" aria-selected={shown === "document"} aria-pressed={shown === "document"} onClick={() => setView("document")}>
          Document
        </button>
        <button type="button" role="tab" className="wfb-need" aria-selected={shown === "yaml"} aria-pressed={shown === "yaml"} onClick={() => setView("yaml")}>
          YAML for GitHub
        </button>
      </div>
      {shown === "document" ? (
        <section className="wfb-card" aria-label="The document of the workflow">
          <div className="wfb-card-head">
            <h3 className="ce-panel-title">The document</h3>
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
  const diagram = useMemo(() => jobDiagram(doc, issues, side), [doc, issues, side]);
  const go = (id: string) => {
    const card = document.getElementById(`wfb-job-${id}`);
    card?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
    card?.querySelector<HTMLInputElement>(".wfb-job-id")?.focus({ preventScroll: true });
  };
  const download = () => {
    const board = jobsBoard(String(getIn(doc, ["value", "name"]) ?? "Workflow"), diagram);
    const url = URL.createObjectURL(new Blob([JSON.stringify(board, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "jobs.board.json";
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <section className="wfb-card" aria-label="The jobs in the order of their needs">
      <div className="wfb-card-head">
        <h3 className="ce-panel-title">The jobs</h3>
        <div className="ce-bar-group" role="group" aria-label="The direction of the diagram">
          <button type="button" className="ce-btn" aria-pressed={side === "right"} onClick={() => setSide("right")}>
            Across
          </button>
          <button type="button" className="ce-btn" aria-pressed={side === "bottom"} onClick={() => setSide("bottom")}>
            Down
          </button>
        </div>
      </div>
      {diagram.boxes.length === 0 ? (
        <p className="wfb-hint">The workflow has no job.</p>
      ) : (
        <div className="wfb-diagram">
          <svg viewBox={`0 0 ${String(diagram.width)} ${String(diagram.height)}`} width={diagram.width} height={diagram.height} role="group" aria-label={`${String(diagram.boxes.length)} jobs and ${String(diagram.routes.length)} needs`}>
            {diagram.routes.map((route) => (
              <g key={route.id} className="wfb-need-line">
                <path d={route.d} fill="none" />
                <path d="M -9 -5 L 0 0 L -9 5 z" transform={`translate(${String(route.head.x)} ${String(route.head.y)}) rotate(${String(route.head.angle)})`} />
              </g>
            ))}
            {diagram.boxes.map((box) => (
              <g
                key={box.id}
                className="wfb-box"
                data-error={box.errors > 0 ? "" : undefined}
                role="button"
                tabIndex={0}
                aria-label={`Job ${box.id}: ${String(box.steps)} steps${box.errors > 0 ? `, ${String(box.errors)} problems` : ""}. Go to the job.`}
                onClick={() => go(box.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    go(box.id);
                  }
                }}
              >
                <rect x={box.x} y={box.y} width={box.w} height={box.h} rx="8" />
                <text x={box.x + 14} y={box.y + 23} className="wfb-box-id">{box.id}</text>
                <text x={box.x + 14} y={box.y + 42} className="wfb-box-meta">
                  {box.steps} {box.steps === 1 ? "step" : "steps"}
                  {box.errors > 0 ? ` · ${String(box.errors)} !` : ""}
                </text>
              </g>
            ))}
          </svg>
        </div>
      )}
      <div className="wfb-row">
        <button type="button" className="ce-btn" disabled={diagram.boxes.length === 0} onClick={download}>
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
        <h3 className="ce-panel-title">The YAML for GitHub</h3>
        <button
          type="button"
          className="ce-btn"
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
      <pre className="wfb-yaml" tabIndex={0} aria-label="The YAML text">
        {text.text}
      </pre>
    </section>
  );
}

/** The list of all problems. A click goes to the place of the problem. */
function AllProblems({ issues }: { readonly issues: readonly WorkflowIssue[] }) {
  const go = (issue: WorkflowIssue) => {
    let at = issue.at;
    let place: Element | null = null;
    while (place === null && at.length > 0) {
      place = document.querySelector(`[data-path="${CSS.escape(pathKey(at))}"]`);
      at = at.slice(0, -1);
    }
    const details = place?.closest("details");
    if (details !== null && details !== undefined) details.open = true;
    place?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "center" });
    place?.querySelector<HTMLElement>("button, input, textarea")?.focus({ preventScroll: true });
  };
  return (
    <section className="wfb-card" aria-label="The problems of the workflow">
      <div className="wfb-card-head">
        <h3 className="ce-panel-title">The check</h3>
        <span className="wfb-verdict" data-ok={issues.length === 0 ? "" : undefined}>
          {issues.length === 0 ? "✓ No problem" : `${String(issues.length)} ${issues.length === 1 ? "problem" : "problems"}`}
        </span>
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

/** The props of the builder. A host with a store gets the bar of the saved workflows of its workspace. */
export interface WorkflowBuilderProps {
  readonly store?: WorkflowStore;
  readonly workspace?: string;
}

/**
 * The bar of the saved workflows: open one, save the workflow on the page, or remove it. A save refuses a document
 * that holds a value that looks like a secret, because a workflow holds the names of its secrets only.
 */
function SavedBar(props: {
  readonly store: WorkflowStore;
  readonly workspace: string;
  readonly doc: unknown;
  readonly mode: Mode;
  readonly savedId: string | undefined;
  readonly say: (text: string, tone?: MessageTone) => void;
  readonly onSaved: (id: string | undefined) => void;
  readonly onOpen: (item: SavedWorkflow) => void;
}) {
  const { store, workspace, doc, mode, savedId, say, onSaved, onOpen } = props;
  const [items, setItems] = useState<readonly SavedWorkflow[] | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const refresh = () =>
    store
      .list()
      .then((list) => setItems([...list].sort((a, b) => b.updated.localeCompare(a.updated))))
      .catch(() => setItems([]));
  useEffect(() => {
    void refresh();
  }, [store, workspace]);
  const save = () => {
    const secrets = secretValuesIn(doc);
    if (secrets.length > 0) {
      say(`Not saved: ${secrets[0]?.at ?? "/"} holds ${secrets[0]?.kind ?? "a secret"}. Put the name of a secret there, not its value.`);
      return;
    }
    const name = nameOf(doc);
    const id = savedId ?? newSavedId(name, new Date());
    const body = mode === "general" ? setIn(doc, ["value", "workspace"], workspace) : doc;
    setBusy(true);
    store
      .save({ id, name, mode, workspace, updated: new Date().toISOString(), doc: body })
      .then(() => {
        onSaved(id);
        say(`Saved “${name}” in the workspace ${workspace}.`, "done");
        return refresh();
      })
      .catch((error: unknown) => say(`Not saved: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => setBusy(false));
  };
  const remove = () => {
    if (savedId === undefined) return;
    setBusy(true);
    store
      .remove(savedId)
      .then(() => {
        onSaved(undefined);
        say("Removed. The workflow stays on the page until you start another one.", "done");
        return refresh();
      })
      .catch((error: unknown) => say(`Not removed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => setBusy(false));
  };
  const current = savedId;
  return (
    <div className="ce-bar wfb-saved" role="group" aria-label={`The saved workflows of the workspace ${workspace}`}>
      <label className="ce-bar-group">
        <span className="ce-bar-label">Saved</span>
        <select
          className="wfb-select"
          value={current ?? ""}
          disabled={items === undefined || items.length === 0}
          onChange={(event) => {
            const item = items?.find((entry) => entry.id === event.target.value);
            if (item !== undefined) onOpen(item);
          }}
        >
          <option value="">{items === undefined ? "Reading…" : items.length === 0 ? "No saved workflow" : "Open a saved workflow…"}</option>
          {(items ?? []).map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} ({item.mode === "general" ? "procedures" : "GitHub"})
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="ce-btn" data-variant="primary" disabled={busy} onClick={save}>
        {current === undefined ? "Save" : "Save changes"}
      </button>
      {current === undefined ? null : (
        <button type="button" className="ce-btn" disabled={busy} onClick={remove}>
          Remove
        </button>
      )}
      <span className="wfb-tag">workspace: {workspace}</span>
    </div>
  );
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
export default function WorkflowBuilder({ store, workspace }: WorkflowBuilderProps = {}) {
  const [start, setStart] = useState("new");
  const [doc, setDoc] = useState<unknown>(() => {
    const first = startDoc("new").doc;
    return workspace === undefined ? first : setIn(first, ["value", "workspace"], workspace);
  });
  const [catalog, setCatalog] = useState<Catalog>(SAMPLE_CATALOG);
  const [catalogSource, setCatalogSource] = useState(SAMPLE_SOURCE);
  const [mode, setMode] = useState<Mode>("general");
  const [savedId, setSavedId] = useState<string | undefined>(undefined);
  // A host can give another workspace with the open workflow (the update of mountBuilder). The workflow moves to it, and the next Save makes a new saved workflow there.
  const [placed, setPlaced] = useState(workspace);
  if (workspace !== placed) {
    setPlaced(workspace);
    setSavedId(undefined);
    if (workspace !== undefined && mode === "general") setDoc(setIn(doc, ["value", "workspace"], workspace));
  }
  const procedures = useMemo(() => proceduresOfCatalog(catalog), [catalog]);
  const [importProblems, setImportProblems] = useState<readonly string[]>([]);
  const [selected, setSelected] = useState<Selection | undefined>(undefined);
  const [message, setMessage] = useState<{ readonly text: string; readonly tone: MessageTone }>({ text: "", tone: "problem" });
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const [version, setVersion] = useState(0);
  const live = useDeferredValue(doc);
  const issues = useMemo(() => (mode === "general" ? checkWorkflow(live, { procedures }) : checkGitHub(live)), [live, mode, procedures]);
  const messageTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const say = (text: string, tone: MessageTone = "problem") => {
    setMessage({ text, tone });
    clearTimeout(messageTimer.current);
    messageTimer.current = setTimeout(() => setMessage({ text: "", tone: "problem" }), 6000);
  };
  const load = (next: unknown, problems: readonly string[]) => {
    setDoc(next);
    setImportProblems(problems);
    setSelected(undefined);
    setOpened(undefined);
    setVersion((n) => n + 1);
  };
  const builder: Builder = {
    doc,
    issues,
    selected,
    select: setSelected,
    put: (at, value) => setDoc((current: unknown) => setIn(current, at, value)),
    change: (next) => setDoc(next),
    say,
    mode,
    catalog,
  };
  const jobs = keysOf(getIn(doc, ["value", "jobs"]));
  const triggers = getIn(doc, ["value", "triggers"]);
  const triggerList = Array.isArray(triggers) ? triggers : [];

  return (
    <BuilderContext.Provider value={builder}>
      <figure className="ce-figure wfb">
        <div className="ce-bar">
          <label className="ce-bar-group">
            <span className="ce-bar-label">Start from</span>
            <select
              className="wfb-select"
              value={start}
              onChange={(event) => {
                setStart(event.target.value);
                setMode(event.target.value === "new" ? "general" : "github");
                setSavedId(undefined);
                const next = startDoc(event.target.value, catalog);
                const placed = event.target.value === "new" && workspace !== undefined ? setIn(next.doc, ["value", "workspace"], workspace) : next.doc;
                load(placed, next.problems);
              }}
            >
              {start === "saved" ? (
                <option value="saved" disabled>
                  A saved workflow
                </option>
              ) : null}
              <option value="new">A new workflow: any procedure</option>
              <option value="new-github">A new GitHub workflow</option>
              {WORKFLOW_SAMPLES.map((sample) => (
                <option key={sample.id} value={sample.id}>
                  {sample.label}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="ce-btn" aria-expanded={pasting} onClick={() => setPasting(!pasting)}>
            Paste YAML
          </button>
          <span className="wfb-verdict" data-ok={issues.length === 0 ? "" : undefined} aria-live="polite">
            {issues.length === 0 ? "✓ No problem" : `${String(issues.length)} ${issues.length === 1 ? "problem" : "problems"}`}
          </span>
        </div>
        {pasting ? (
          <form
            className="wfb-paste"
            onSubmit={(event) => {
              event.preventDefault();
              const result = fromGitHub(pasted, { file: "pasted.yml" });
              if (result.ok) {
                setStart("pasted");
                setMode("github");
                setSavedId(undefined);
                load(result.doc, result.issues.map((issue) => issue.message));
                setPasting(false);
              } else setImportProblems(result.issues.map((issue) => issue.message));
            }}
          >
            <label className="wfb-field">
              <span>The YAML of a GitHub workflow</span>
              <textarea className="wfb-script" rows={8} value={pasted} onChange={(event) => setPasted(event.target.value)} />
            </label>
            <button type="submit" className="ce-btn" data-variant="primary">
              Read the YAML
            </button>
          </form>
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
        {store === undefined ? null : (
          <SavedBar
            store={store}
            workspace={workspace ?? "default"}
            doc={doc}
            mode={mode}
            savedId={savedId}
            say={say}
            onSaved={setSavedId}
            onOpen={(item) => {
              setStart("saved");
              setMode(item.mode);
              setSavedId(item.id);
              load(item.doc, []);
            }}
          />
        )}
        <p className="wfb-message" role="status" data-tone={message.tone}>
          {message.text}
        </p>
        <div className="wfb-grid" key={version}>
          <div className="wfb-form">
            <section className="wfb-section" aria-label="The workflow">
              <label className="wfb-field">
                <span>Name</span>
                <input className="wfb-lit" value={String(getIn(doc, ["value", "name"]) ?? "")} onChange={(event) => builder.put(["value", "name"], event.target.value === "" ? undefined : event.target.value)} />
              </label>
              <div className="wfb-triggers" role="group" aria-label="What starts the workflow">
                <span className="wfb-place-label">Starts</span>
                {triggerList.map((trigger, index) => (
                  <span key={index} className="wfb-trigger" data-path={pathKey(["value", "triggers", index])}>
                    {triggerText(trigger)}
                    {getIn(trigger, ["type", 1]) === "schedule" ? (
                      <input className="wfb-lit" value={String(getIn(trigger, ["value", "cron"]) ?? "")} aria-label="The cron line of the time" size={12} onChange={(event) => builder.put(["value", "triggers", index, "value", "cron"], event.target.value)} />
                    ) : null}
                    <button type="button" className="wfb-mini" aria-label={`Remove: ${triggerText(trigger)}`} onClick={() => builder.put(["value", "triggers", index], undefined)}>
                      ×
                    </button>
                  </span>
                ))}
                <select
                  className="wfb-select"
                  value=""
                  aria-label="Add a start"
                  onChange={(event) => {
                    const choice = TRIGGER_CHOICES.find((item) => item.id === event.target.value);
                    if (choice !== undefined) builder.put(["value", "triggers", triggerList.length], choice.make());
                  }}
                >
                  <option value="">+ Start on…</option>
                  {TRIGGER_CHOICES.map((choice) => (
                    <option key={choice.id} value={choice.id}>
                      {choice.label}
                    </option>
                  ))}
                </select>
              </div>
              <Problems at={["value", "triggers"]} />
            </section>
            {jobs.map((id) => (
              <JobCard key={id} id={id} opened={opened} />
            ))}
            <button
              type="button"
              className="wfb-add wfb-add-job"
              onClick={() => {
                if (mode === "general") {
                  const added = addJob(doc, "job", []);
                  setDoc(added.doc);
                  return;
                }
                const added = addJob(doc, "job", [actionStep("actions/checkout@v4")]);
                const job = githubJob([actionStep("actions/checkout@v4")]);
                setDoc(setIn(added.doc, ["value", "jobs", added.id], job));
                setOpened(pathKey(["value", "jobs", added.id, "value", "steps", 0]));
              }}
            >
              + Add a job
            </button>
            <Tray />
          </div>
          <div className="wfb-side">
            <Diagram doc={live} issues={issues} />
            <AllProblems issues={issues} />
            {mode === "general" ? (
              <CatalogPanel
                source={catalogSource}
                onLoad={(next, source) => {
                  setCatalog(next);
                  setCatalogSource(source);
                }}
              />
            ) : null}
            <Views doc={live} />
          </div>
        </div>
        <p className="ce-caption">
          Each change is an edit of one workflow document. The check, the diagram, the document and the YAML come from it, thus they always agree. A general step calls a procedure of the catalog, and its inputs come from the schema of the procedure. An imported file keeps its comments.
        </p>
      </figure>
    </BuilderContext.Provider>
  );
}
