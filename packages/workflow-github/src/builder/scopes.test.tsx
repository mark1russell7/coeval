// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { MANIFEST_FORMAT } from "@mark1russell7/workflow";
import { mountBuilder } from "./index.tsx";

// The values in scope in the builder (WF-43): the output of a step, the inputs, the env and the outputs of the workflow.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A manifest of two procedures. The procedure `git.clone` gives a record with a folder and a count. */
const MANIFEST = {
  format: MANIFEST_FORMAT,
  procedures: [
    {
      path: ["git", "clone"],
      host: "mark",
      output: { type: "object", properties: { folder: { type: "string" }, count: { type: "integer" } }, required: ["folder"], additionalProperties: false },
    },
    { path: ["fs", "read"], host: "mark", input: { type: "object", properties: { path: { type: "string" } } } },
  ],
};

async function mount(): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    mountBuilder(host, { manifest: MANIFEST, hosts: ["mark"] }, { styles: false });
  });
  return host;
}

/** This function clicks the first button whose text starts with the text. */
async function click(host: HTMLElement, text: string): Promise<void> {
  const button = [...host.querySelectorAll("button")].find((item) => (item.textContent ?? "").trim().startsWith(text));
  if (button === undefined) throw new Error(`No button ${text}`);
  await act(async () => button.click());
}

/** This function types a name into the form of a new value, and sends the form. */
async function addNamed(host: HTMLElement, what: string, name: string): Promise<void> {
  const input = host.querySelector<HTMLInputElement>(`input[aria-label="The name of a new ${what}"]`);
  if (input === null) throw new Error(`No field for a new ${what}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => input.form?.requestSubmit());
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("the values in scope in the builder (WF-43)", () => {
  it("a step of a procedure with an output schema tells the fields that a later step reads", async () => {
    const host = await mount();
    await click(host, "+ Call a procedure");
    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search the catalog"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "git clone");
      search?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(host, "git.clone");
    const note = host.querySelector(".wfb-output");
    expect(note?.textContent).toBe("A later step reads the output as steps.clone. Its fields: folder (text), count (integer).");
  });

  it("a person adds an input, an env value and an output of the workflow, and an input gets its type", async () => {
    const host = await mount();
    await addNamed(host, "input", "channel");
    expect([...host.querySelectorAll(".wfb-input-row code")].map((item) => item.textContent)).toEqual(["inputs.channel"]);
    const type = host.querySelector<HTMLSelectElement>('select[aria-label="The type of the input channel"]');
    expect(type?.value).toBe("string");
    await act(async () => {
      if (type === null) return;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(type, "choice");
      type.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.querySelector('input[aria-label="The options of the input channel, with commas"]')).not.toBeNull();
    await addNamed(host, "env value", "MODE");
    await addNamed(host, "output", "folder");
    const groups = [...host.querySelectorAll<HTMLElement>(".wfb-values")].map((group) => group.getAttribute("aria-label"));
    expect(groups).toEqual(expect.arrayContaining(["The inputs of the workflow", "Env of the workflow", "Outputs of the workflow", "Env of the job main", "Outputs of the job main"]));
  });
});
