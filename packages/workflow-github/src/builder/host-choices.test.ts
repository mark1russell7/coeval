import { catalogOfManifest, checkWorkflow, MANIFEST_FORMAT, proceduresOfCatalog, refChoices, setIn } from "@mark1russell7/workflow";
import { describe, expect, it } from "vitest";
import { checkGitHub } from "../index.ts";
import { hostChoicesOf } from "./model.ts";

// Each value of the tray passes the check of its mode (WF-48). A general workflow got the contexts of GitHub, and its check refused them.

const CATALOG = catalogOfManifest({
  format: MANIFEST_FORMAT,
  procedures: [
    { path: ["git", "status"], host: "mark", output: { type: "object", properties: { branch: { type: "string" }, clean: { type: "boolean" } }, required: ["branch"] } },
    { path: ["fs", "read"], host: "mark", input: { type: "object", properties: { path: { type: "string" } } } },
  ],
});

/** A step that calls a procedure with its inputs. */
const call = (id: string, procedure: string, inputs: Readonly<Record<string, unknown>>): unknown => ({ type: "step", value: { id, do: { type: ["procedure", procedure], value: inputs } } });

/** A workflow with an input, an env value, two steps in the job `main` and one step in the job `other`. */
const DOC = {
  type: "workflow",
  value: {
    name: "probe",
    triggers: [],
    inputs: { who: { type: "string" } },
    env: { mode: "fast" },
    jobs: {
      main: { type: "job", value: { steps: [call("status", "git.status", {}), call("read", "fs.read", { path: "" })] } },
      other: { type: "job", value: { steps: [call("read", "fs.read", { path: "" })] } },
    },
  },
};

/**
 * The errors of the references: a name out of scope, or an output that the step does not give. A type that does not fit is
 * a warning, and the tray shows the type, thus a person decides.
 */
const refProblems = (issues: readonly { readonly level: string; readonly code: string; readonly message: string }[]): string[] =>
  issues.filter((issue) => issue.level === "error" && issue.code.startsWith("ref-")).map((issue) => `${issue.code}: ${issue.message}`);

describe("the values of the tray pass the check of their mode (WF-48)", () => {
  const general = (doc: unknown) => checkWorkflow(doc, { procedures: proceduresOfCatalog(CATALOG) });
  const places: readonly (readonly (string | number)[])[] = [
    ["value", "jobs", "main", "value", "steps", 1, "value", "do", "value", "path"],
    ["value", "jobs", "other", "value", "steps", 0, "value", "do", "value", "path"],
  ];

  it("a general workflow gets no name of a host, and each of its choices passes the general check", () => {
    expect(hostChoicesOf("general")).toEqual([]);
    for (const at of places) {
      const choices = refChoices(DOC, at, hostChoicesOf("general"), CATALOG);
      expect(choices.length).toBeGreaterThan(0);
      for (const choice of choices) expect(refProblems(general(setIn(DOC, at, choice.doc))), `${choice.label} at ${at.join("/")}`).toEqual([]);
    }
  });

  it("a step of another job does not offer the outputs of the job main", () => {
    const labels = refChoices(DOC, places[1] ?? [], hostChoicesOf("general"), CATALOG).map((choice) => choice.label);
    expect(labels).toContain("inputs.who");
    expect(labels.filter((label) => label.startsWith("steps."))).toEqual([]);
  });

  it("a GitHub workflow gets the contexts of GitHub, and each of them passes the GitHub check", () => {
    const at = places[0] ?? [];
    const github = hostChoicesOf("github");
    expect(github.map((choice) => choice.label)).toContain("github.sha");
    for (const choice of github) expect(refProblems(checkGitHub(setIn(DOC, at, choice.doc))), choice.label).toEqual([]);
  });
});
