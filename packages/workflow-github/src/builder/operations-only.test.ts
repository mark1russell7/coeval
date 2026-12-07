import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OPERATIONS, applyOperation } from "@mark1russell7/workflow";
import { GITHUB_OPERATIONS } from "../index.ts";

// The builder changes a document only through the table of operations, thus a program and an agent have each change of the builder.
const source = readFileSync(new URL("./WorkflowBuilder.tsx", import.meta.url), "utf8");

/** The edit functions of the core and of this package. The builder uses an operation in place of each one. */
const EDITS = ["setIn", "addJob", "addStep", "moveStep", "removeJob", "renameJob", "setNeed", "takeOutput", "moveToEnv", "procedureStep", "freeId"];

describe("the builder changes a document only through the operations", () => {
  it("imports no edit function", () => {
    const imports = [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)].flatMap((match) => (match[1] ?? "").split(",").map((name) => name.replace(/^\s*type\s+/, "").trim()));
    for (const name of EDITS) expect(imports, name).not.toContain(name);
  });

  it("sets the document only in apply, in a load, in a move to a workspace and after a save", () => {
    const calls = source.split("\n").filter((line) => line.includes("setDoc(")).map((line) => line.trim());
    expect(calls).toEqual([
      `if (workspace !== undefined && mode === "general") setDoc(inWorkspace(doc, workspace));`,
      "setDoc(next);",
      "setDoc((current: unknown) => {",
      "if (body !== undefined) setDoc(body);",
    ]);
  });

  it("sends only operations of the table", () => {
    const sent = new Set([...source.matchAll(/\bop: "(\w+)"/g)].map((match) => match[1] ?? ""));
    expect(sent.size).toBeGreaterThan(10);
    for (const op of sent) expect(Object.keys(GITHUB_OPERATIONS), op).toContain(op);
  });

  it("has each operation of the core, and the fix of a script injection", () => {
    expect(Object.keys(GITHUB_OPERATIONS)).toEqual([...Object.keys(OPERATIONS), "moveToEnv"]);
    expect(applyOperation({ type: "workflow", value: {} }, { op: "moveToEnv", at: "a text" }, {}, GITHUB_OPERATIONS)).toMatchObject({ ok: false });
  });
});
