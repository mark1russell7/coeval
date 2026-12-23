import { useId, useState, type KeyboardEvent } from "react";
import { decideProposal, docAt, dropProposal, editDraft, headOf, isFieldKey, loadHead, otherSave, proposeDraft, saveDraft, startState, toggleKeep, type Fields, type VersionsEvent, type VersionsState } from "../lib/versions.ts";
import { island } from "../glyphs/Island.tsx";

const WIDTH = 372;
const LINE_Y = 92;
const LEFT = 26;
const RIGHT = WIDTH - 26;
/** The most version dots that the line shows. An older dot folds into a mark of three dots. */
const SHOWN = 7;

const inputStyle = {
  width: "100%",
  minWidth: 0,
  padding: "var(--space-1) var(--space-2)",
  font: "inherit",
  fontFamily: "var(--font-mono)",
  border: "1px solid var(--color-rule-strong)",
  borderRadius: "var(--radius)",
  background: "var(--color-surface)",
  color: "var(--color-ink)",
} as const;

/** This function gives the version numbers that the line shows: version 0, then the last versions. */
function shownVersions(head: number): { readonly numbers: readonly number[]; readonly folded: boolean } {
  if (head + 1 <= SHOWN) return { numbers: Array.from({ length: head + 1 }, (_v, n) => n), folded: false };
  return { numbers: [0, ...Array.from({ length: SHOWN - 1 }, (_v, n) => head - SHOWN + 2 + n)], folded: true };
}

/** The line of the versions, the replay to the chosen version, the proposal and each `CONFLICT`. */
function Picture({ state, chosen, onChoose }: { readonly state: VersionsState; readonly chosen: number; readonly onChoose: (version: number) => void }) {
  const head = headOf(state);
  const { numbers, folded } = shownVersions(head);
  const step = numbers.length > 1 ? (RIGHT - LEFT) / (numbers.length - 1) : 0;
  const xOf = (version: number): number | undefined => {
    const at = numbers.indexOf(version);
    return at < 0 ? undefined : LEFT + at * step;
  };
  const proposal = state.proposal;
  const conflict = state.last?.kind === "conflict" ? state.last.conflict : undefined;
  const height = 168;
  const key = (version: number) => (event: KeyboardEvent<SVGGElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onChoose(version);
    }
  };
  const told = `Versions 0 to ${String(head)}. The replay goes to version ${String(chosen)}.${proposal === undefined ? "" : ` Proposal ${String(proposal.number)} is on version ${String(proposal.base)}.`}${conflict === undefined ? "" : ` CONFLICT: read ${String(conflict.read)}, head ${String(conflict.head)}.`}`;
  return (
    <svg className="ce-svg" viewBox={`0 0 ${String(WIDTH)} ${String(height)}`} role="group" aria-label={told}>
      <defs>
        <marker id="ce-versions-step" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0 0 L10 5 L0 10 Z" style={{ fill: "var(--color-ink-secondary)" }} />
        </marker>
      </defs>
      <line x1={LEFT} y1={LINE_Y} x2={RIGHT} y2={LINE_Y} className="ce-edge" />
      {folded && (
        <text x={LEFT + step / 2} y={LINE_Y + 5} textAnchor="middle" fontSize="16" style={{ fill: "var(--color-ink-muted)" }}>
          …
        </text>
      )}
      {numbers.slice(1).map((version, n) => {
        const from = LEFT + n * step;
        const to = LEFT + (n + 1) * step;
        const lit = version <= chosen;
        const count = state.versions[version - 1]?.changes.length ?? 0;
        return (
          <g key={`step-${String(version)}`} data-quiet={!lit}>
            <path d={`M ${String(from + 8)} ${String(LINE_Y - 10)} Q ${String((from + to) / 2)} ${String(LINE_Y - 40)} ${String(to - 8)} ${String(LINE_Y - 10)}`} fill="none" style={{ stroke: lit ? "var(--color-ink-secondary)" : "var(--color-rule-strong)" }} strokeWidth="2" strokeDasharray={lit ? undefined : "2 5"} markerEnd={lit ? "url(#ce-versions-step)" : undefined} />
            <text x={(from + to) / 2} y={LINE_Y - 30} textAnchor="middle" fontSize="12" style={{ fill: lit ? "var(--color-ink-secondary)" : "var(--color-ink-muted)", fontFamily: "var(--font-mono)" }}>
              +{count}
            </text>
          </g>
        );
      })}
      {numbers.map((version) => {
        const x = xOf(version) ?? LEFT;
        const other = version > 0 && state.versions[version - 1]?.by === "another person";
        const size = version === chosen ? 9 : 7;
        const look = { fill: version === 0 ? "var(--color-surface)" : "var(--color-ink-secondary)", stroke: "var(--color-ink-secondary)" };
        return (
          <g key={`dot-${String(version)}`} className="ce-node" role="button" tabIndex={0} aria-pressed={version === chosen} aria-label={`v${String(version)}, replay to version ${String(version)}`} onClick={() => onChoose(version)} onKeyDown={key(version)} style={{ cursor: "pointer" }}>
            <circle cx={x} cy={LINE_Y} r="14" fill="transparent" />
            {other ? <rect x={x - size} y={LINE_Y - size} width={2 * size} height={2 * size} style={look} strokeWidth="2" /> : <circle cx={x} cy={LINE_Y} r={size} style={look} strokeWidth="2" />}
            {version === chosen && <circle cx={x} cy={LINE_Y} r="13" style={{ fill: "none", stroke: "var(--ce-selected)" }} strokeWidth="2" strokeDasharray="5 3" />}
            <text x={x} y={LINE_Y + 26} textAnchor="middle" fontSize="13" fontWeight={version === head ? 700 : 400} style={{ fontFamily: "var(--font-mono)" }}>
              v{version}
            </text>
          </g>
        );
      })}
      {(() => {
        const x = xOf(state.read);
        return x === undefined ? null : (
          <g>
            <path d={`M ${String(x)} ${String(LINE_Y + 34)} l -6 9 h 12 Z`} style={{ fill: "var(--color-ink-secondary)" }} />
            <text x={x} y={LINE_Y + 58} textAnchor="middle" fontSize="12" style={{ fill: "var(--color-ink-secondary)" }}>
              you read
            </text>
          </g>
        );
      })()}
      {proposal !== undefined &&
        (() => {
          const x = xOf(proposal.base);
          if (x === undefined) return null;
          return (
            <g>
              <line x1={x} y1={LINE_Y - 12} x2={x} y2={22} style={{ stroke: "var(--color-ink)" }} strokeWidth="2" strokeDasharray="3 3" />
              <rect x={x - 16} y={6} width="32" height="18" rx="4" style={{ fill: "var(--color-ink)" }} />
              <text x={x} y={19} textAnchor="middle" fontSize="12" fontWeight="700" style={{ fill: "var(--color-surface)", fontFamily: "var(--font-mono)" }}>
                p{proposal.number}
              </text>
            </g>
          );
        })()}
      {conflict !== undefined &&
        (() => {
          const from = xOf(conflict.read);
          const to = xOf(conflict.head);
          if (from === undefined || to === undefined) return null;
          const y = LINE_Y + 46;
          return (
            <g>
              <line x1={from + 10} y1={y} x2={to - 6} y2={y} style={{ stroke: "var(--ce-stop)" }} strokeWidth="2.5" strokeDasharray="6 4" />
              <line x1={to - 4} y1={y - 10} x2={to - 4} y2={y + 10} style={{ stroke: "var(--ce-stop)" }} strokeWidth="4" strokeLinecap="round" />
              <text x={Math.min(to + 4, RIGHT - 60)} y={y + 26} fontSize="13" fontWeight="700" style={{ fill: "var(--ce-stop)", fontFamily: "var(--font-mono)" }}>
                CONFLICT
              </text>
            </g>
          );
        })()}
    </svg>
  );
}

/** This function gives the text of the last event. */
function eventText(event: VersionsEvent): string {
  switch (event.kind) {
    case "saved":
      return `Version ${String(event.version)} is saved.`;
    case "nothing":
      return "The draft has no change against the head, so no version is saved.";
    case "conflict":
      return event.what === "save"
        ? `CONFLICT: you read version ${String(event.conflict.read)}, but the head is version ${String(event.conflict.head)}. Load the head, then save again.`
        : `CONFLICT: the proposal is on version ${String(event.conflict.read)}, but the head is version ${String(event.conflict.head)}. Its words are stale. Drop it and propose again.`;
    case "decided":
      return event.version === null
        ? `The decide dropped each change (${String(event.dropped)}), so it made no version.`
        : `The decide kept ${String(event.kept)} and dropped ${String(event.dropped)}. They made version ${String(event.version)}.`;
    case "problem":
      return event.text;
  }
}

/** The fields of a document as a small table. */
function FieldTable({ doc }: { readonly doc: Fields }) {
  const entries = Object.entries(doc);
  if (entries.length === 0) return <p className="ce-bar-label">The empty document has no field.</p>;
  return (
    <table className="ce-matrix">
      <tbody>
        {entries.map(([key, value]) => (
          <tr key={key} style={{ cursor: "default" }}>
            <th scope="row" className="ce-mono">{key}</th>
            <td>{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** This component edits a small document, saves versions, replays them and decides a proposal change by change. */
function VersionsDiagram() {
  const id = useId();
  const [state, setState] = useState<VersionsState>(startState);
  const [chosen, setChosen] = useState<number | undefined>(undefined);
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  const head = headOf(state);
  const shown = chosen === undefined || chosen > head ? head : chosen;
  const replay = docAt(state, shown);
  const proposal = state.proposal;
  const event = state.last;

  // Each step that writes a version shows the replay of the head again.
  const act = (next: VersionsState): void => {
    setState(next);
    setChosen(undefined);
  };

  const addField = (): void => {
    if (!isFieldKey(newKey) || newKey in state.draft) return;
    setState(editDraft(state, { ...state.draft, [newKey]: newValue }));
    setNewKey("");
    setNewValue("");
  };

  const removeField = (key: string): void => {
    const { [key]: _gone, ...rest } = state.draft;
    setState(editDraft(state, rest));
  };

  const keyProblem = newKey !== "" && !isFieldKey(newKey) ? "A key has 1 to 24 small letters, digits or dashes, with a letter first." : newKey in state.draft ? "The draft has this key." : undefined;

  return (
    <figure className="ce-figure not-content" aria-label="Versions of a small document, the replay at a version, and a proposal decided change by change">
      <div className="ce-bar">
        <div className="ce-bar-group" role="group" aria-label="Your draft">
          <span className="ce-bar-label">Your draft</span>
          <button type="button" className="ce-btn" data-variant="primary" onClick={() => act(saveDraft(state))}>
            Save a version
          </button>
          <button type="button" className="ce-btn" disabled={proposal !== undefined} onClick={() => act(proposeDraft(state))}>
            Propose the changes
          </button>
          <button type="button" className="ce-btn" onClick={() => act(loadHead(state))}>
            Load the head
          </button>
        </div>
        <div className="ce-bar-group" role="group" aria-label="Another person">
          <span className="ce-bar-label">Another person</span>
          <button type="button" className="ce-btn" onClick={() => act(otherSave(state))}>
            Saves a change
          </button>
        </div>
      </div>

      <div className="ce-stage" style={{ display: "grid", gap: "var(--space-4)" }}>
        <section aria-labelledby={`${id}-draft`}>
          <h3 id={`${id}-draft`} className="ce-bar-label" style={{ margin: "0 0 var(--space-2)" }}>
            The draft (it read version {state.read})
          </h3>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(4rem, auto) 1fr auto", gap: "var(--space-2)", alignItems: "center", maxWidth: "34rem" }}>
            {Object.entries(state.draft).map(([key, value]) => (
              <div key={key} style={{ display: "contents" }}>
                <label htmlFor={`${id}-${key}`} className="ce-mono">
                  {key}
                </label>
                <input id={`${id}-${key}`} type="text" value={value} spellCheck={false} autoComplete="off" onChange={(change) => setState(editDraft(state, { ...state.draft, [key]: change.target.value }))} style={inputStyle} />
                <button type="button" className="ce-btn" aria-label={`Remove the field ${key}`} onClick={() => removeField(key)}>
                  Remove
                </button>
              </div>
            ))}
            <input aria-label="The key of a new field" placeholder="key" type="text" value={newKey} spellCheck={false} autoComplete="off" aria-invalid={keyProblem !== undefined} onChange={(change) => setNewKey(change.target.value)} style={inputStyle} />
            <input aria-label="The text of the new field" placeholder="text" type="text" value={newValue} spellCheck={false} autoComplete="off" onChange={(change) => setNewValue(change.target.value)} onKeyDown={(press) => press.key === "Enter" && addField()} style={inputStyle} />
            <button type="button" className="ce-btn" disabled={newKey === "" || keyProblem !== undefined} onClick={addField}>
              Add
            </button>
          </div>
          {keyProblem !== undefined && (
            <p className="ce-bar-label" role="status" style={{ margin: "var(--space-2) 0 0", color: "var(--ce-stop)" }}>
              {keyProblem}
            </p>
          )}
        </section>

        <section aria-labelledby={`${id}-line`}>
          <h3 id={`${id}-line`} className="ce-bar-label" style={{ margin: "0 0 var(--space-2)" }}>
            The versions: select one to replay to it
          </h3>
          <div style={{ maxWidth: "34rem" }}>
            <Picture state={state} chosen={shown} onChoose={setChosen} />
          </div>
          <div className="ce-two" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(14rem, 1fr))", gap: "var(--space-3)" }}>
            <div>
              <p className="ce-bar-label" style={{ margin: "0 0 var(--space-2)" }} aria-live="polite">
                The replay applies {shown} {shown === 1 ? "version" : "versions"} to the empty document:
              </p>
              {"doc" in replay ? <FieldTable doc={replay.doc} /> : <p style={{ color: "var(--ce-stop)" }}>{replay.problem}</p>}
            </div>
            <ol style={{ margin: 0, paddingInlineStart: "1.4rem" }} aria-label="The changes of each version">
              {state.versions.slice(0, shown).map((version) => (
                <li key={version.version} value={version.version}>
                  <span className="ce-bar-label">{version.by}:</span> {version.words.join(", ")}
                </li>
              ))}
            </ol>
          </div>
        </section>

        {proposal !== undefined && (
          <section aria-labelledby={`${id}-proposal`} style={{ borderInlineStart: "3px double var(--color-ink)", paddingInlineStart: "var(--space-3)" }}>
            <h3 id={`${id}-proposal`} className="ce-bar-label" style={{ margin: "0 0 var(--space-2)" }}>
              Proposal {proposal.number}, on version {proposal.base}: keep or drop each change
            </h3>
            <div style={{ display: "grid", gap: "var(--space-2)" }}>
              {proposal.words.map((words, n) => (
                <label key={`${String(proposal.number)}-${String(n)}`} className="ce-check">
                  <input type="checkbox" checked={proposal.keep[n] === true} onChange={() => setState(toggleKeep(state, n))} />
                  <span>{words}</span>
                </label>
              ))}
            </div>
            <div className="ce-bar-group" style={{ marginTop: "var(--space-3)" }}>
              <button type="button" className="ce-btn" data-variant="primary" onClick={() => act(decideProposal(state))}>
                Decide
              </button>
              <button type="button" className="ce-btn" onClick={() => act(dropProposal(state))}>
                Drop the proposal
              </button>
            </div>
          </section>
        )}

        <div className="ce-result" data-state={event?.kind === "conflict" || event?.kind === "problem" ? "stop" : "go"} aria-live="polite">
          <span>{event === undefined ? "Change a field, then save a version or propose the changes." : eventText(event)}</span>
        </div>
      </div>

      <figcaption className="ce-caption">
        A <strong>round dot</strong> is your version. A <strong>square</strong> is the version of another person. The dashed outline marks the version that you replay. An arc is one apply of the changes of a version, with their count. The triangle marks the version that your draft read. A dashed line that ends at a bar is a <code>CONFLICT</code>: the head moved after the read.
      </figcaption>
    </figure>
  );
}

export default island(VersionsDiagram);
