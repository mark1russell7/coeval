import { useEffect, useMemo, useRef, useState } from "react";
import type { SyntaxIssue } from "@mark1russell7/coeval";
import { followHash } from "@mark1russell7/site-pages/chrome";
import RefArrows from "../glyphs/RefArrows.tsx";
import { links } from "../lib/scope.ts";
import { moveLinks } from "../lib/moves.ts";
import { STD_CAPS, evaluate, flatten, fromJson, kindNamed, makeContext, typeName, typed, type Cap, type Json, type TraceNode } from "@mark1russell7/coeval";
import Explorer, { SITE_MACHINE, pathText } from "../glyphs/Explorer.tsx";
import { Port } from "../glyphs/Card.tsx";
import { EffectsLog, TypeIssues } from "../glyphs/Panels.tsx";
import { CardTree } from "../glyphs/CardTree.tsx";
import { SITE_WORLD, WorldContext } from "../glyphs/View.tsx";
import { OverlayContext, type Overlay } from "../glyphs/overlay.ts";
import ContractEditor from "./ContractEditor.tsx";
import { editorOf, emptyDoc, isHole, kindKey, kindsAt, namesAt, newHole } from "../lib/contract.ts";
import { appendAt, declaredAt, getAt, removeAt, setAt } from "../lib/edit.ts";
import { prettyJson } from "../lib/motion.ts";
import { placeTypes } from "../lib/types.ts";
import { PROGRAMS } from "../lib/programs.ts";
import { SITE_SYNTAX, docText, markIssue, readText } from "../lib/syntax.ts";
import { pathKey } from "../lib/path-key.ts";
import { dropLink, playgroundHref, readJson, readLink } from "../lib/link.ts";
import NamesEditor from "./NamesEditor.tsx";
import { island } from "../glyphs/Island.tsx";

/** The wait after the last key, in milliseconds, before the text pane reads its text. */
const TEXT_WAIT = 300;

/** This function gives the key of a capability, for a list and for a comparison. */
const capKey = (cap: Cap): string => JSON.stringify(cap);
/** This function gives the text of a capability for a reader. */
const capText = (cap: Cap): string => (typeof cap === "string" ? cap : cap.join("."));

/**
 * The playground. A reader builds a document from the kinds of the world: select a card, then change its kind, its
 * value, its name or its parts. The picture evaluates at each change. Each card is the same glyph as on the other
 * pages, thus each larger document is drawn from the same parts.
 */
function Playground() {
  const [programId, setProgramId] = useState("names");
  const program = PROGRAMS.find((item) => item.id === programId) ?? PROGRAMS[0];
  const [doc, setDoc] = useState<Json>(program?.doc ?? newHole());
  const [names, setNames] = useState<Readonly<Record<string, Json>>>(program?.names ?? {});
  const [caps, setCaps] = useState<readonly Cap[]>(STD_CAPS);
  const [refused, setRefused] = useState<string | undefined>(undefined);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [jsonText, setJsonText] = useState(prettyJson(doc));
  const [jsonError, setJsonError] = useState<string | undefined>(undefined);
  const [stepping, setStepping] = useState(false);
  // The text that the reader writes. `undefined` means that the pane shows the text of the document.
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const [issue, setIssue] = useState<SyntaxIssue | undefined>(undefined);
  const picture = useRef<HTMLDivElement>(null);
  const textBox = useRef<HTMLTextAreaElement>(null);

  // A second link in the same tab changes only the hash. Thus the pane follows the hash and does not read it one time only.
  useEffect(
    () =>
      followHash((text) => {
        const link = readLink(text);
        if (link === undefined) return;
        setRefused(link.ok ? undefined : link.reason);
        if (!link.ok) return;
        setProgramId("");
        setDoc(link.value.doc);
        setNames(link.value.names);
        setCaps(link.value.caps);
        setSelected([]);
        setJsonText(prettyJson(link.value.doc));
        setJsonError(undefined);
        setDraft(undefined);
        setIssue(undefined);
      }),
    [],
  );

  // The pane reads the text of the reader after a short wait. A good text replaces the document. A bad text keeps the last good document.
  useEffect(() => {
    if (draft === undefined) return undefined;
    const timer = window.setTimeout(() => {
      const result = readText(draft);
      if (result.ok) {
        setDoc(result.doc);
        setJsonText(prettyJson(result.doc));
        setJsonError(undefined);
        setSelected([]);
        setIssue(undefined);
      } else {
        setIssue(result.issues[0]);
      }
    }, TEXT_WAIT);
    return () => window.clearTimeout(timer);
  }, [draft]);

  const load = (id: string): void => {
    const next = PROGRAMS.find((item) => item.id === id);
    if (next === undefined) return;
    setProgramId(id);
    setDoc(next.doc);
    setNames(next.names ?? {});
    setCaps(STD_CAPS);
    setRefused(undefined);
    setSelected([]);
    setJsonText(prettyJson(next.doc));
    setJsonError(undefined);
    setDraft(undefined);
    setIssue(undefined);
  };

  const change = (next: Json): void => {
    setDoc(next);
    setJsonText(prettyJson(next));
    setJsonError(undefined);
    setDraft(undefined);
    setIssue(undefined);
  };

  const printed = useMemo(() => docText(doc), [doc]);
  const shownText = draft ?? (printed.ok ? printed.text : "");
  const marked = issue === undefined || draft === undefined ? undefined : markIssue(draft, issue);
  const showIssue = (): void => {
    const box = textBox.current;
    if (box === null || issue === undefined) return;
    box.focus();
    box.setSelectionRange(issue.offset, issue.offset + issue.length);
  };

  const run = useMemo(() => evaluate(SITE_MACHINE, doc, makeContext(names, caps)), [doc, names, caps]);
  const nodes = useMemo(() => {
    const map = new Map<string, TraceNode>();
    for (const node of flatten(run.trace)) if (!map.has(pathKey(node.path))) map.set(pathKey(node.path), node);
    return map;
  }, [run]);
  const typing = useMemo(() => placeTypes(SITE_MACHINE, doc, names), [doc, names]);
  const overlay: Overlay = {
    run,
    nodes,
    tick: run.time,
    showRungs: false,
    selected: pathKey(selected),
    typeIssues: typing.marked,
    onSelect: (path) => setSelected(path),
  };

  const refLinks = useMemo(() => links(SITE_WORLD, doc), [doc]);
  const moves = useMemo(() => moveLinks(doc, names, SITE_MACHINE), [doc, names]);
  const node = getAt(doc, selected);
  const envelope = node === undefined ? undefined : fromJson(node);
  const declared = declaredAt(SITE_WORLD, doc, selected);
  // The type finds the kind. Its text is only for a reader, because a type can be a path of keys.
  const typeRef = envelope?.type ?? declared ?? "?";
  const type = typeName(typeRef);
  const value = envelope === undefined ? node : envelope.value;
  const kind = kindNamed(SITE_WORLD, typeRef);
  const parentValue = selected.length === 0 ? undefined : getAt(doc, selected.slice(0, -1));
  const inList = parentValue !== undefined && Array.isArray(fromJson(parentValue)?.value ?? parentValue);

  const hole = isHole(node);
  const editor = editorOf(SITE_WORLD, typeRef);
  const kinds = useMemo(() => kindsAt(SITE_WORLD, doc, selected), [doc, selected]);
  const kindOption = kinds.map(kindKey).find((key) => key === pathKey([typeRef].flat()));
  const inScope = useMemo(() => [...new Set([...Object.keys(names), ...namesAt(SITE_WORLD, doc, selected)])], [doc, names, selected]);
  const fieldOf = (key: string): readonly string[] => [...selected, key];

  const setValue = (next: Json): void => {
    change(setAt(doc, selected, envelope === undefined ? next : { ...envelope, value: next }));
  };

  return (
    <figure className="ce-figure cv-playground not-content" aria-label="The playground">
      <div className="ce-bar">
        <div className="ce-bar-group" role="group" aria-label="Start from">
          <span className="ce-bar-label">Start from</span>
          {PROGRAMS.map((item) => (
            <button key={item.id} type="button" className="ce-btn" aria-pressed={item.id === programId} onClick={() => load(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {refused !== undefined && (
        <div className="cv-refused" role="alert">
          <p>
            <strong>The link does not open.</strong> {refused} The playground keeps the document that it has.
          </p>
          <button
            type="button"
            className="ce-btn"
            onClick={() => {
              dropLink();
              setRefused(undefined);
            }}
          >
            Close the message
          </button>
        </div>
      )}

      <div className="cv-stage" data-panel="true">
        <div className="cv-picture" ref={picture}>
          <p className="cv-small cv-muted">Select a card to edit it. The picture evaluates after each change. An empty place evaluates to an error value.</p>
          <WorldContext.Provider value={SITE_WORLD}>
            <OverlayContext.Provider value={overlay}>
              <CardTree doc={doc} />
            </OverlayContext.Provider>
            <TypeIssues issues={typing.issues} onSelect={setSelected} />
          </WorldContext.Provider>
          <RefArrows container={picture} links={refLinks} moves={moves} version={`${JSON.stringify(doc).length}:${pathKey(selected)}`} />
        </div>

        <aside className="cv-panel" aria-label="Edit the selected card">
          <p className="cv-panel-title">
            The selected card: <span className="ce-mono">{type}</span>
            {selected.length > 0 && <span className="cv-muted"> at {pathText(selected)}</span>}
          </p>
          {envelope === undefined && declared !== undefined && (
            <p className="cv-small cv-muted">This value is bare. Its list declares the type {declared}.</p>
          )}

          <label className="cv-field-edit">
            <span>Kind</span>
            <select
              value={hole ? "" : (kindOption ?? "")}
              onChange={(event) => {
                const chosen = kinds.find((each) => kindKey(each) === event.target.value);
                if (chosen === undefined) return;
                const next = emptyDoc(SITE_WORLD, chosen, SITE_SYNTAX);
                const keep = envelope?.name;
                const withName = keep === undefined ? next : { ...(fromJson(next) ?? typed(chosen, null)), name: keep };
                change(setAt(doc, selected, withName));
              }}
            >
              {hole ? <option value="">Select a kind</option> : kindOption === undefined && <option value="">{type}</option>}
              {kinds.map((each) => (
                <option key={kindKey(each)} value={kindKey(each)}>
                  {typeName(each)}
                </option>
              ))}
            </select>
          </label>

          <ContractEditor
            editor={editor}
            value={value as Json | undefined}
            names={inScope}
            onValue={setValue}
            onSelectField={(key) => setSelected(fieldOf(key))}
            onFillField={(key) => change(setAt(doc, fieldOf(key), newHole()))}
            onClearField={(key) => {
              const { [key]: _gone, ...rest } = value as Readonly<Record<string, Json>>;
              setValue(rest);
            }}
          />

          <label className="cv-field-edit">
            <span>Name</span>
            <input
              type="text"
              placeholder={envelope === undefined ? "needs an envelope" : "no name"}
              value={envelope?.name ?? ""}
              onChange={(event) => {
                const base = envelope ?? typed(typeRef, value ?? null);
                const { name: _old, ...rest } = base;
                const next = event.target.value === "" ? rest : { ...rest, name: event.target.value };
                change(setAt(doc, selected, next as Json));
              }}
            />
          </label>

          <div className="ce-bar-group">
            {kind?.parts?.shape === "list" && (
              <button type="button" className="ce-btn" onClick={() => change(appendAt(doc, selected, newHole()))}>
                Add a part
              </button>
            )}
            {inList && (
              <button
                type="button"
                className="ce-btn"
                onClick={() => {
                  change(removeAt(doc, selected));
                  setSelected(selected.slice(0, -1));
                }}
              >
                Remove this card
              </button>
            )}
            {!hole && (
              <button type="button" className="ce-btn" onClick={() => change(setAt(doc, selected, newHole()))}>
                Empty this place
              </button>
            )}
            {selected.length > 0 && (
              <button type="button" className="ce-btn" onClick={() => setSelected(selected.slice(0, -1))}>
                Select the parent
              </button>
            )}
            <button type="button" className="ce-btn" onClick={() => change(setAt(doc, selected, typed("list", [node ?? null])))}>
              Put in a list
            </button>
          </div>

          <div className="cv-small">
            <span className="cv-panel-head">Its type</span> <span className="ce-mono">{typing.types.get(pathKey(selected)) ?? "unknown"}</span>
          </div>
          <div className="cv-small">
            <span className="cv-panel-head">Its result</span>{" "}
            {nodes.get(pathKey(selected)) === undefined ? (
              <span className="cv-muted">not evaluated</span>
            ) : (
              <Port result={(nodes.get(pathKey(selected)) as TraceNode).result} />
            )}
          </div>
          {kind?.summary !== undefined && <p className="cv-small cv-muted">{kind.summary}</p>}
        </aside>
      </div>

      <div className="cv-context-edit">
        <NamesEditor names={names} onChange={setNames} />
        <fieldset className="cv-caps-edit">
          <legend className="cv-panel-head">The capabilities of the context</legend>
          <p className="cv-small cv-muted">An effect without its capability gives the error #CAP!.</p>
          {[...new Set([...STD_CAPS, ...caps].map(capKey))].map((key) => (
            <label key={key} className="ce-check">
              <input
                type="checkbox"
                checked={caps.some((cap) => capKey(cap) === key)}
                onChange={(event) => setCaps(event.target.checked ? [...caps, JSON.parse(key) as Cap] : caps.filter((cap) => capKey(cap) !== key))}
              />
              {capText(JSON.parse(key) as Cap)}
            </label>
          ))}
        </fieldset>
      </div>

      <section className="cv-syntax" aria-labelledby="cv-syntax-title">
        <h3 id="cv-syntax-title" className="cv-panel-head">
          The text
        </h3>
        <p className="cv-small cv-muted">
          The text and the picture show the same document. Change the text, and the picture changes when the text is good.
        </p>
        <textarea
          ref={textBox}
          className="cv-syntax-text"
          value={shownText}
          spellCheck={false}
          rows={3}
          placeholder={printed.ok ? undefined : "Write a text to replace the document."}
          aria-label="The text of the document"
          aria-describedby="cv-syntax-status"
          aria-invalid={marked !== undefined}
          onChange={(event) => setDraft(event.target.value)}
        />
        <div id="cv-syntax-status" className="cv-syntax-status" aria-live="polite">
          {marked !== undefined && issue !== undefined ? (
            <>
              <p className="cv-problem cv-syntax-problem">
                <span className="cv-syntax-label">Problem</span> at character {issue.offset + 1}: {issue.message} The picture keeps the last good document.
              </p>
              {/* The site gives each `pre` the tab key, and hidden text cannot have the focus. Thus this is a `div`. */}
              <div className="cv-syntax-echo" aria-hidden="true">
                {marked.before}
                <mark className="cv-syntax-mark" data-empty={marked.marked === "" ? "true" : undefined}>
                  {marked.marked}
                </mark>
                {marked.after}
              </div>
              <button type="button" className="ce-btn" onClick={showIssue}>
                Select the problem in the text
              </button>
            </>
          ) : (
            draft === undefined &&
            !printed.ok && (
              <p className="cv-small cv-muted">
                The text form is not available for this document. {printed.reason}
                {printed.place.length > 0 && <> The part is at {pathText(printed.place)}.</>}
              </p>
            )
          )}
        </div>
      </section>

      {run.effects.length > 0 && <EffectsLog effects={run.effects} tick={run.time} />}

      <div className="cv-final">
        <span>The result:</span> <Port result={run.result} />
        <button type="button" className="ce-btn" aria-pressed={stepping} onClick={() => setStepping((value_) => !value_)}>
          {stepping ? "Hide the steps" : "Step through it"}
        </button>
        <a className="cv-link" href={playgroundHref({ doc, names, caps })}>
          Link to this document
        </a>
      </div>

      {stepping && (
        <div className="cv-stepping">
          <Explorer doc={doc} names={names} caps={caps} label="The steps of the document of the playground" initial="start" />
        </div>
      )}

      <details className="cv-details cv-json-edit">
        <summary>Edit the JSON</summary>
        <textarea
          value={jsonText}
          spellCheck={false}
          onChange={(event) => setJsonText(event.target.value)}
          aria-label="The JSON of the document"
        />
        <div className="ce-bar-group">
          <button
            type="button"
            className="ce-btn"
            onClick={() => {
              const read = readJson(jsonText);
              setJsonError(read.ok ? undefined : read.reason);
              if (!read.ok) return;
              setDoc(read.value);
              setSelected([]);
              setDraft(undefined);
              setIssue(undefined);
            }}
          >
            Use this JSON
          </button>
          {jsonError !== undefined && <span className="cv-problem">{jsonError}</span>}
        </div>
      </details>
    </figure>
  );
}

export default island(Playground, dropLink);
