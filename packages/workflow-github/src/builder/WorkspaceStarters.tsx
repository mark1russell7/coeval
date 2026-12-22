/** The starters of a workspace in the builder: the group of the gallery, and the form that saves the open workflow as a starter (D366). */
import { useEffect, useId, useState, type JSX } from "react";
import type { StarterBlank } from "../starters.ts";
import type { OpenStarter } from "./starters.ts";
import type { SavedMode, SavedStarter, StarterStore } from "./store.ts";
import { type SelectedBlank, type StarterForm, blankChoices, openStarterOf, starterWithTitle } from "./workspace-starters.ts";

/** The starters of the workspace: the list, or the reason that the list did not load. */
export interface WorkspaceStarters {
  /** The starters, by title. `undefined` before the first read. */
  readonly items: readonly SavedStarter[] | undefined;
  readonly why: string | undefined;
  readonly refresh: () => Promise<void>;
}

const wordsOfError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** This function reads the starters of the port. `refresh` reads them again after a save or a remove. */
export function useWorkspaceStarters(port: StarterStore | undefined, workspace: string | undefined): WorkspaceStarters {
  const [state, setState] = useState<Pick<WorkspaceStarters, "items" | "why">>({ items: undefined, why: undefined });
  const read = async (live: () => boolean): Promise<void> => {
    if (port === undefined) return;
    try {
      const list = await port.list();
      if (live()) setState({ items: list.toSorted((a, b) => a.title.localeCompare(b.title)), why: undefined });
    } catch (error) {
      // The last list stays on the page. Its starters still open.
      if (live()) setState((last) => ({ items: last.items, why: wordsOfError(error) }));
    }
  };
  useEffect(() => {
    // A slow answer for the last workspace does not replace the list of this one.
    let live = true;
    setState({ items: undefined, why: undefined });
    void read(() => live);
    return () => {
      live = false;
    };
  }, [port, workspace]);
  return { ...state, refresh: () => read(() => true) };
}

/** The group of the starters of the workspace in the gallery. A remove asks one time, because it is for the whole workspace. */
export function WorkspaceStarterGroup({ starters, workspace, busy, onUse, onRemove }: { readonly starters: WorkspaceStarters; readonly workspace: string; readonly busy: boolean; readonly onUse: (starter: OpenStarter) => void; readonly onRemove: (starter: SavedStarter) => void }): JSX.Element {
  const [asked, setAsked] = useState<string | undefined>(undefined);
  const title = `The starters of ${workspace}`;
  return (
    <div className="wfb-gallery-group" role="group" aria-label={title}>
      <h3 className="wfb-panel-title">{title}</h3>
      {starters.why === undefined ? null : (
        <p className="wfb-note" role="status">
          The starters did not load: {starters.why}{" "}
          <button type="button" className="wfb-btn" onClick={() => void starters.refresh()}>
            Read them again
          </button>
        </p>
      )}
      {starters.items === undefined ? (
        starters.why === undefined ? <p className="wfb-hint">Reading the starters…</p> : null
      ) : starters.items.length === 0 ? (
        <p className="wfb-hint">None yet. Open a workflow and select “Save as a starter”.</p>
      ) : (
        <ul className="wfb-gallery-list">
          {starters.items.map((starter) => (
            <li key={starter.id} className="wfb-starter">
              <div className="wfb-card-head">
                <strong>{starter.title}</strong>
                <span className="wfb-badge">{starter.mode === "github" ? "GitHub" : "Any procedure"}</span>
              </div>
              {starter.summary === "" ? null : <p className="wfb-hint">{starter.summary}</p>}
              <div className="wfb-card-head">
                <span className="wfb-hint">{`${String(starter.blanks.length)} ${starter.blanks.length === 1 ? "blank" : "blanks"}`}</span>
                <span className="wfb-undo">
                  {asked === starter.id ? (
                    <>
                      <button
                        type="button"
                        className="wfb-btn"
                        disabled={busy}
                        aria-label={`Remove the starter for each person of ${workspace}: ${starter.title}`}
                        onClick={() => {
                          setAsked(undefined);
                          onRemove(starter);
                        }}
                      >
                        Remove for all
                      </button>
                      <button type="button" className="wfb-btn" autoFocus onClick={() => setAsked(undefined)}>
                        Keep it
                      </button>
                    </>
                  ) : (
                    <button type="button" className="wfb-btn" disabled={busy} aria-label={`Remove the starter: ${starter.title}`} onClick={() => setAsked(starter.id)}>
                      Remove
                    </button>
                  )}
                  <button type="button" className="wfb-btn" data-variant="primary" aria-label={`Use the starter: ${starter.title}`} onClick={() => onUse(openStarterOf(starter))}>
                    Use
                  </button>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The words of a person for one blank of the form. */
interface BlankEdit {
  readonly on?: boolean;
  readonly label?: string;
  readonly hint?: string;
}

/** The form that saves the open workflow as a starter. Each mark of the workflow is a blank, and a person selects more values. */
export function StarterFormCard({ doc, name, mode, workspace, known, saved, busy, onSave, onClose }: {
  readonly doc: unknown;
  readonly name: string;
  readonly mode: SavedMode;
  readonly workspace: string;
  /** The blanks of the open starter. They give their words to the same marks. */
  readonly known: readonly StarterBlank[];
  readonly saved: readonly SavedStarter[];
  readonly busy: boolean;
  readonly onSave: (form: StarterForm) => void;
  readonly onClose: () => void;
}): JSX.Element {
  const heading = useId();
  const [title, setTitle] = useState(name);
  const [summary, setSummary] = useState("");
  const [edits, setEdits] = useState<Readonly<Record<string, BlankEdit>>>({});
  const rows = blankChoices(doc, known).map((choice) => {
    const key = choice.value === undefined ? choice.mark : `value:${choice.value}`;
    const edit = edits[key] ?? {};
    return { ...choice, key, on: edit.on ?? choice.value === undefined, label: edit.label ?? choice.label, hint: edit.hint ?? choice.hint };
  });
  const change = (key: string, edit: BlankEdit): void => setEdits((all) => ({ ...all, [key]: { ...all[key], ...edit } }));
  const old = starterWithTitle(saved, title);
  const count = rows.filter((row) => row.on).length;
  return (
    <form
      className="wfb-paste"
      aria-labelledby={heading}
      onSubmit={(event) => {
        event.preventDefault();
        const blanks: SelectedBlank[] = rows.filter((row) => row.on).map(({ mark, label, hint, value, paths }) => ({ mark, label, hint, paths, ...(value === undefined ? {} : { value }) }));
        onSave({ title, summary, blanks });
      }}
    >
      <h3 id={heading} className="wfb-panel-title">
        {mode === "github" ? "Save the GitHub workflow as a starter" : "Save the workflow as a starter"}
      </h3>
      <p className="wfb-hint">{`Each person of ${workspace} sees the starter in the gallery. The open workflow does not change.`}</p>
      <label className="wfb-field">
        <span>The title of the starter</span>
        <input className="wfb-lit" value={title} autoFocus onChange={(event) => setTitle(event.target.value)} />
      </label>
      <label className="wfb-field">
        <span>What it does, and what it needs</span>
        <textarea className="wfb-script" rows={2} value={summary} onChange={(event) => setSummary(event.target.value)} />
      </label>
      <fieldset className="wfb-choices">
        <legend>{`The blanks (${String(count)}): the values that the next person fills`}</legend>
        {rows.length === 0 ? <p className="wfb-hint">The steps have no text that can be a blank.</p> : null}
        <ul className="wfb-blank-list">
          {rows.map((row) => (
            <li key={row.key}>
              <input type="checkbox" id={`${heading}-${row.key}`} checked={row.on} onChange={(event) => change(row.key, { on: event.target.checked })} />
              <span className="wfb-blank-text">
                <label htmlFor={`${heading}-${row.key}`}>
                  <code>{row.value ?? row.mark}</code>
                  {row.paths.length > 1 ? ` (${String(row.paths.length)} places)` : ""}
                </label>
                {row.on ? (
                  <>
                    <label className="wfb-field">
                      <span>{`The name of the blank ${row.mark}`}</span>
                      <input className="wfb-lit" value={row.label} onChange={(event) => change(row.key, { label: event.target.value })} />
                    </label>
                    <label className="wfb-field">
                      <span>A hint, for example the form of the value</span>
                      <input className="wfb-lit" value={row.hint} onChange={(event) => change(row.key, { hint: event.target.value })} />
                    </label>
                  </>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      </fieldset>
      {old === undefined ? null : <p className="wfb-note" role="status">{`The save replaces the starter “${old.title}”.`}</p>}
      <span className="wfb-undo">
        <button type="submit" className="wfb-btn" data-variant="primary" disabled={busy}>
          {old === undefined ? "Save the starter" : "Replace the starter"}
        </button>
        <button type="button" className="wfb-btn" onClick={onClose}>
          Cancel
        </button>
      </span>
    </form>
  );
}
