import { setIn } from "@mark1russell7/workflow";
import { describe, expect, it } from "vitest";
import { checkGitHub, contextKeyAt, fromGitHub } from "../index.ts";
import { choicesAt } from "./model.ts";

// The tray of a GitHub workflow offers only the contexts that GitHub gives at the key of the selected place.
const TEXT = [
  "on: push",
  "env:",
  "  A: one",
  "jobs:",
  "  build:",
  "    runs-on: ubuntu-latest",
  "    strategy:",
  "      matrix:",
  "        os: [a, b]",
  "    outputs:",
  "      version: ${{ steps.v.outputs.version }}",
  "    steps:",
  "      - id: v",
  '        run: echo "version=1" >> "$GITHUB_OUTPUT"',
  "      - run: echo done",
  "        env:",
  "          B: two",
  "  after:",
  "    needs: build",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - run: echo done",
  "",
].join("\n");
const result = fromGitHub(TEXT);
const DOC = result.doc;
const BUILD = ["value", "jobs", "build", "value"];
const AFTER = ["value", "jobs", "after", "value"];

const labels = (at: readonly (string | number)[]): string[] => choicesAt(DOC, at, "github").map((choice) => choice.label);
const groups = (at: readonly (string | number)[]): string[] => [...new Set(choicesAt(DOC, at, "github").map((choice) => choice.group))].sort();

describe("the key of a place", () => {
  it("is the key of the table, also for an empty place", () => {
    expect(result.ok).toBe(true);
    expect(contextKeyAt(DOC, ["value", "env", "A"])).toBe("env");
    expect(contextKeyAt(DOC, [...BUILD, "if"])).toBe("jobs.<job_id>.if");
    expect(contextKeyAt(DOC, [...BUILD, "steps", 1, "value", "env", "B"])).toBe("jobs.<job_id>.steps.env");
    expect(contextKeyAt(DOC, [...BUILD, "steps", 1, "value", "env", "NEW"])).toBe("jobs.<job_id>.steps.env");
    expect(contextKeyAt(DOC, [...AFTER, "steps", 0, "value", "if"])).toBe("jobs.<job_id>.steps.if");
    expect(contextKeyAt(DOC, ["value", "triggers"])).toBeUndefined();
  });
});

describe("the values of the tray of a GitHub workflow", () => {
  it("give no matrix, runner, env or steps in the condition of a job", () => {
    const at = [...BUILD, "if"];
    expect(groups(at)).toEqual(["github"]);
    expect(labels(at)).not.toContain("matrix.os");
    expect(labels(at)).not.toContain("runner.os");
    expect(groups([...AFTER, "if"])).toEqual(["github", "needs"]);
  });

  it("give runner, env and the steps before the place in the env of a step", () => {
    const at = [...BUILD, "steps", 1, "value", "env", "B"];
    expect(labels(at)).toEqual(expect.arrayContaining(["runner.os", "env.A", "matrix.os", "github.sha"]));
    expect(groups(at)).toContain("steps");
  });

  it("give only github in the env of the workflow", () => {
    expect(groups(["value", "env", "A"])).toEqual(["github"]);
  });

  it("give the outputs of a needed job in a step of the next job", () => {
    expect(labels([...AFTER, "steps", 0, "value", "if"])).toContain("needs.build.outputs.version");
  });

  it("give only values that the check accepts at the place", () => {
    const places = [
      ["value", "env", "A"],
      [...BUILD, "if"],
      [...BUILD, "outputs", "version"],
      [...BUILD, "steps", 1, "value", "env", "B"],
      [...AFTER, "steps", 0, "value", "if"],
      [...AFTER, "steps", 0, "value", "env", "C"],
    ];
    for (const at of places) {
      const choices = choicesAt(DOC, at, "github");
      expect(choices.length).toBeGreaterThan(0);
      for (const choice of choices) {
        const prefix = JSON.stringify(at).slice(0, -1);
        const errors = checkGitHub(setIn(DOC, at, choice.doc)).filter((issue) => issue.level === "error" && JSON.stringify(issue.at).startsWith(prefix));
        expect([choice.label, errors.map((issue) => issue.code)]).toEqual([choice.label, []]);
      }
    }
  });
});
