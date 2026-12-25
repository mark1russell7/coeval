/** The proposal of an agent in the builder: the changes against the open workflow. A person keeps or drops each one (D395). */
import { useId, useMemo, useState, type JSX } from "react";
import { type ChangeAlgebra, type Decision, changeWords, decide, decideProblemText } from "@mark1russell7/coeval/versions";
import type { WorkflowChange } from "@mark1russell7/workflow";
import type { BuilderProposal } from "./store.ts";

/** The result of the decide for the open workflow: the decision, or the reason that the kept changes do not fit. */
export type ProposalRead = { readonly ok: true; readonly decision: Decision<unknown, WorkflowChange> } | { readonly ok: false; readonly why: string };

/** This function applies the kept changes to the open workflow. The changes at the other positions are dropped. */
export function decideOn(algebra: ChangeAlgebra<unknown, WorkflowChange, string>, doc: unknown, changes: readonly WorkflowChange[], keep: Iterable<number>): ProposalRead {
  // The open workflow is the head and the base: the card shows the words of each change against it.
  const result = decide(algebra, { version: 1, doc }, { base: 1, changes }, keep);
  return result.tag === "ok" ? { ok: true, decision: result.value } : { ok: false, why: decideProblemText(algebra, result.error) };
}

const countText = (count: number, one: string): string => `${String(count)} ${one}${count === 1 ? "" : "s"}`;

/** The card of a proposal. Each change has a check box, and the open workflow changes only after the button of the decision. */
export function ProposalCard({ proposal, doc, algebra, onDecide }: {
  readonly proposal: BuilderProposal;
  readonly doc: unknown;
  readonly algebra: ChangeAlgebra<unknown, WorkflowChange, string>;
  readonly onDecide: (keep: readonly number[]) => void;
}): JSX.Element {
  const heading = useId();
  const { changes } = proposal;
  const [dropped, setDropped] = useState<ReadonlySet<number>>(new Set());
  // An agent sends the changes, thus a change can have any form. A list with a bad change has no words and no keep.
  const good = useMemo(() => changes.every((change) => algebra.isChange?.(change) !== false), [algebra, changes]);
  const words = useMemo(() => (good ? changeWords(algebra, doc, changes) : []), [algebra, changes, doc, good]);
  const keep = good ? changes.flatMap((_change, at) => (dropped.has(at) ? [] : [at])) : [];
  const read = decideOn(algebra, doc, changes, keep);
  const toggle = (at: number): void =>
    setDropped((last) => {
      const next = new Set(last);
      if (!next.delete(at)) next.add(at);
      return next;
    });
  return (
    <section className="wfb-paste" aria-labelledby={heading}>
      <h3 id={heading} className="wfb-panel-title">{`${proposal.by ?? "An agent"} proposes ${countText(changes.length, "change")}`}</h3>
      {proposal.note === undefined || proposal.note === "" ? null : <p className="wfb-hint">{proposal.note}</p>}
      {good ? (
        <ul className="wfb-blank-list">
          {words.map((text, at) => (
            <li key={at}>
              <input type="checkbox" id={`${heading}-${String(at)}`} checked={!dropped.has(at)} onChange={() => toggle(at)} />
              <label className="wfb-blank-text" htmlFor={`${heading}-${String(at)}`}>
                {text}
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className="wfb-note" role="status">The proposal has a value that is not a change of a workflow. You can only drop it.</p>
      )}
      {read.ok ? null : <p className="wfb-note" role="status">{`Not possible: ${read.why}.`}</p>}
      <span className="wfb-undo">
        <button type="button" className="wfb-btn" data-variant="primary" disabled={!read.ok || keep.length === 0} onClick={() => onDecide(keep)}>
          {`Keep ${countText(keep.length, "change")}${keep.length === changes.length ? "" : `, drop ${String(changes.length - keep.length)}`}`}
        </button>
        <button type="button" className="wfb-btn" onClick={() => onDecide([])}>
          Drop all
        </button>
      </span>
    </section>
  );
}
