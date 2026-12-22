import { useState } from "react";
import type { Json } from "@mark1russell7/coeval";
import { readJson } from "../lib/link.ts";

/** The props of one name. */
interface NameRowProps {
  readonly name: string;
  readonly value: Json;
  readonly onValue: (value: Json) => void;
  readonly onRemove: () => void;
}

/** One name of the context, with an input for its value. A text that is not JSON keeps the last good value. */
function NameRow({ name, value, onValue, onRemove }: NameRowProps) {
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const read = draft === undefined ? undefined : readJson(draft);
  return (
    <li className="cv-name-row">
      <label className="cv-field-edit">
        <span className="ce-mono">{name}</span>
        <input
          type="text"
          value={draft ?? JSON.stringify(value)}
          aria-label={`The value of the name ${name}, as JSON`}
          aria-invalid={read?.ok === false}
          onChange={(event) => {
            const text = event.target.value;
            setDraft(text);
            const next = readJson(text);
            if (next.ok) onValue(next.value);
          }}
          onBlur={() => {
            if (read?.ok === true) setDraft(undefined);
          }}
        />
      </label>
      <button type="button" className="ce-btn" aria-label={`Remove the name ${name}`} onClick={onRemove}>
        Remove
      </button>
      {read?.ok === false && <span className="cv-problem">The value stays {JSON.stringify(value)}. {read.reason}</span>}
    </li>
  );
}

/** The props of the editor of the names. */
export interface NamesEditorProps {
  readonly names: Readonly<Record<string, Json>>;
  readonly onChange: (names: Readonly<Record<string, Json>>) => void;
}

/** The names of the context at the root. A document reads a value of its host by such a name. */
export default function NamesEditor({ names, onChange }: NamesEditorProps) {
  const [added, setAdded] = useState("");
  const name = added.trim();
  const exists = Object.hasOwn(names, name);
  const add = (): void => {
    if (name === "" || exists) return;
    onChange({ ...names, [name]: 0 });
    setAdded("");
  };
  return (
    <section className="cv-names-edit" aria-labelledby="cv-names-title">
      <h3 id="cv-names-title" className="cv-panel-head">
        The names of the context
      </h3>
      <p className="cv-small cv-muted">The host gives these names to the document. The value of a name is JSON, for example 12 or "big".</p>
      <ul className="cv-name-rows">
        {Object.entries(names).map(([key, value]) => (
          <NameRow
            key={key}
            name={key}
            value={value}
            onValue={(next) => onChange({ ...names, [key]: next })}
            onRemove={() => {
              const { [key]: _gone, ...rest } = names;
              onChange(rest);
            }}
          />
        ))}
      </ul>
      <form
        className="ce-bar-group"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <label className="cv-field-edit">
          <span>New name</span>
          <input type="text" value={added} placeholder="size" onChange={(event) => setAdded(event.target.value)} />
        </label>
        <button type="submit" className="ce-btn" disabled={name === "" || exists}>
          Add the name
        </button>
        {exists && <span className="cv-problem">The context has the name {name}.</span>}
      </form>
    </section>
  );
}
