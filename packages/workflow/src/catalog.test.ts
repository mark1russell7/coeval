import { describe, expect, test } from "vitest";
import { MANIFEST_FORMAT, catalogOfManifest, checkWorkflow, emptyValueOf, grantsUnknown, inputTargets, procedureStep, proceduresOfCatalog, typeAtPath, typeLabel, typeOfSchema, workspaceDefaultOf, workspaceInputsOfSchema } from "./index.ts";

const MANIFEST = {
  format: MANIFEST_FORMAT,
  hash: "h-1",
  procedures: [
    {
      path: ["git", "clone"],
      key: "git.clone",
      description: "Clone a repository.",
      tags: ["git"],
      effects: { writes: ["fs"], idempotent: true },
      input: {
        type: "object",
        properties: {
          url: { type: "string", description: "The address of the repository." },
          depth: { type: "integer", default: 1 },
          branch: { type: ["string", "null"] },
        },
        required: ["url"],
      },
    },
    {
      path: ["record", "copy"],
      key: "record.copy",
      effects: { writes: ["records"] },
      input: {
        type: "object",
        properties: { from: { type: "string", "x-workspace": "read" }, to: { type: "string", "x-workspace": "write" }, mode: { enum: ["copy", "link"] }, keep: { type: "boolean" } },
        required: ["from", "to"],
      },
    },
    { path: ["fs", "read"], key: "fs.read", effects: { writes: [] }, input: { type: "object", properties: { files: { type: "array" }, query: { type: "object" }, any: {} } } },
    { path: [], key: "bad" },
    { path: ["git", "clone"], key: "git.clone" },
  ],
};

describe("the guards of the catalog", () => {
  test("a path with a name of the prototype is not valid, and a destructive procedure is not idempotent", () => {
    const catalog = catalogOfManifest({
      format: MANIFEST_FORMAT,
      procedures: [
        { path: ["constructor"] },
        { path: ["a", "__proto__"] },
        { path: ["fs", "remove"], effects: { writes: ["filesystem"], idempotent: true, destructive: true } },
      ],
    });
    expect(catalog.entries.map((entry) => entry.key)).toEqual(["fs.remove"]);
    expect(catalog.problems).toHaveLength(2);
    expect(catalog.entries[0]?.info.idempotent).toBeUndefined();
    expect(catalog.entries[0]?.destructive).toBe(true);
    expect(grantsUnknown(catalog).map((entry) => entry.key)).toEqual(["fs.remove"]);
  });

  test("the check finds no procedure at a name of the prototype", () => {
    const doc = { type: "workflow", value: { jobs: { main: { type: "job", value: { steps: [{ type: "step", value: { id: "a", do: { type: ["procedure", "toString"], value: {} } } }] } } } } };
    const issues = checkWorkflow(doc, { procedures: {} });
    expect(issues.map((issue) => issue.code)).toContain("procedure-unknown");
  });
});

describe("the package and the host of an entry", () => {
  const catalog = catalogOfManifest({
    format: MANIFEST_FORMAT,
    procedures: [
      { path: ["git", "clone"], package: "@procedures/git", host: "mark", input: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } },
      { path: ["site", "read"], package: "@example/site", host: "site" },
      { path: ["json", "query"], package: "", host: 7 },
    ],
  });
  const step = (path: readonly string[], value: Readonly<Record<string, unknown>> = {}) => ({ type: "step", value: { id: path.join("-"), do: { type: ["procedure", ...path], value } } });
  const workflow = (...steps: unknown[]) => ({ type: "workflow", value: { name: "w", workspace: "team", triggers: [], jobs: { main: { type: "job", value: { steps } } } } });

  test("the reader keeps the package and the host, and drops an empty or a wrong value", () => {
    expect(catalog.entries.map((entry) => [entry.key, entry.package, entry.host, entry.info.host])).toEqual([
      ["git.clone", "@procedures/git", "mark", "mark"],
      ["site.read", "@example/site", "site", "site"],
      ["json.query", undefined, undefined, undefined],
    ]);
  });

  test("the reader keeps the workflow of a procedure that calls a workflow, and drops a part of one", () => {
    const flows = catalogOfManifest({
      format: MANIFEST_FORMAT,
      procedures: [
        { path: ["wf", "team", "nightly"], workflow: { id: "nightly", workspace: "team" } },
        { path: ["wf", "team", "half"], workflow: { id: "half" } },
        { path: ["git", "clone"] },
      ],
    });
    expect(flows.entries.map((entry) => entry.workflow)).toEqual([{ id: "nightly", workspace: "team" }, undefined, undefined]);
  });

  test("a step that calls a procedure of a host outside the workspace gets a warning with the name of the host", () => {
    const doc = workflow(step(["git", "clone"], { url: "u" }), step(["site", "read"]), step(["json", "query"]));
    const issues = checkWorkflow(doc, { procedures: proceduresOfCatalog(catalog), hosts: ["site"] }).filter((issue) => issue.code === "procedure-host");
    expect(issues.map((issue) => [issue.level, issue.message])).toEqual([["warning", "The procedure git.clone runs on the host mark. No host of the workspace runs it yet."]]);
  });

  test("without the option hosts, the check does not compare hosts", () => {
    const doc = workflow(step(["git", "clone"], { url: "u" }));
    expect(checkWorkflow(doc, { procedures: proceduresOfCatalog(catalog) }).map((issue) => issue.code)).not.toContain("procedure-host");
  });
});

describe("a catalog from a manifest", () => {
  const catalog = catalogOfManifest(MANIFEST);

  test("each entry keeps its order, and a bad or a second entry is a problem", () => {
    expect(catalog.hash).toBe("h-1");
    expect(catalog.entries.map((e) => e.key)).toEqual(["git.clone", "record.copy", "fs.read"]);
    expect(catalog.problems).toEqual(["The entry 3 has no valid path.", "The procedure git.clone occurs two times."]);
  });

  test("the fields come from the input schema", () => {
    const [clone, copy, read] = catalog.entries;
    expect(clone?.fields.map((f) => [f.name, f.kind, f.required])).toEqual([
      ["url", "text", true],
      ["depth", "integer", false],
      ["branch", "text", false],
    ]);
    expect(copy?.fields.find((f) => f.name === "mode")?.choices).toEqual(["copy", "link"]);
    expect(read?.fields.map((f) => f.kind)).toEqual(["list", "record", "any"]);
    expect(read?.readOnly).toBe(true);
    expect(clone?.readOnly).toBe(false);
  });

  test("the facts of the check and the runner come from the schema and the effects", () => {
    const facts = Object.fromEntries(Object.entries(proceduresOfCatalog(catalog)).map(([key, { inputKinds, input, ...rest }]) => [key, rest]));
    expect(proceduresOfCatalog(catalog)["git.clone"]?.inputKinds).toMatchObject({ url: "text" });
    // The facts keep the input schema of each entry as it is, for the check of the values (D251).
    expect(proceduresOfCatalog(catalog)["git.clone"]?.input).toMatchObject({ properties: { url: { type: "string" } } });
    expect(proceduresOfCatalog(catalog)["fs.read"]?.input).toMatchObject({ type: "object" });
    expect(facts).toEqual({
      "git.clone": { required: ["url"], idempotent: true },
      "record.copy": { required: ["from", "to"], workspaces: { read: ["from"], write: ["to"] } },
      "fs.read": {},
    });
  });

  test("a value that is not a manifest gives no entry and one problem", () => {
    for (const value of [null, 3, {}, { format: "other", procedures: [] }, { format: MANIFEST_FORMAT }]) {
      const empty = catalogOfManifest(value);
      expect(empty.entries).toEqual([]);
      expect(empty.problems).toHaveLength(1);
    }
  });

  test("a new step of an entry fills each required input, and the check accepts it", () => {
    const [clone, copy] = catalog.entries;
    if (clone === undefined || copy === undefined) throw new Error("no entry");
    expect(procedureStep(clone, "get")).toEqual({ type: "step", value: { id: "get", do: { type: ["procedure", "git", "clone"], value: { url: "" } } } });
    expect(emptyValueOf({ name: "n", kind: "choice", required: true, choices: ["copy"] })).toBe("copy");
    const doc = {
      type: "workflow",
      value: { name: "W", workspace: "w", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs: { only: { type: "job", value: { steps: [procedureStep(clone, "get")] } } } },
    };
    const errors = checkWorkflow(doc, { procedures: proceduresOfCatalog(catalog) }).filter((issue) => issue.level === "error");
    expect(errors).toEqual([]);
    // A step with no required input is an error of the check.
    const bare = { type: "step", value: { id: "get", do: { type: ["procedure", "git", "clone"], value: {} } } };
    const missing = checkWorkflow({ ...doc, value: { ...doc.value, jobs: { only: { type: "job", value: { steps: [bare] } } } } }, { procedures: proceduresOfCatalog(catalog) });
    expect(missing.some((issue) => issue.level === "error")).toBe(true);
  });
});

describe("the output type of an entry", () => {
  const output = {
    type: "object",
    properties: {
      sha: { type: "string", description: "The commit." },
      files: { type: "array", items: { type: "object", properties: { name: { type: "string" }, size: { type: "integer" } }, required: ["name"], additionalProperties: false } },
      state: { enum: ["open", "closed"] },
      extra: { anyOf: [{ type: "number" }, { type: "null" }] },
    },
    required: ["sha", "files"],
    additionalProperties: false,
  };

  test("the catalog keeps the output type, and an entry with no output schema has none", () => {
    const catalog = catalogOfManifest({ format: MANIFEST_FORMAT, procedures: [{ path: ["git", "log"], output }, { path: ["git", "status"] }] });
    const [log, status] = catalog.entries;
    expect(log?.output?.kind).toBe("record");
    expect(status?.output).toBeUndefined();
  });

  test("a record keeps its fields, the needed ones and the description of each", () => {
    const type = typeOfSchema(output);
    if (type.kind !== "record") throw new Error("not a record");
    expect(type.open).toBe(false);
    expect(type.fields["sha"]).toEqual({ type: { kind: "text" }, optional: false, description: "The commit." });
    expect(type.fields["state"]?.type).toEqual({ kind: "choice", choices: ["open", "closed"] });
    expect(type.fields["extra"]?.type).toEqual({ kind: "number" });
    expect(type.fields["extra"]?.optional).toBe(true);
  });

  test("a read path gives the type at the path, or undefined when the type has no such path", () => {
    const type = typeOfSchema(output);
    expect(typeAtPath(type, ["files", "0", "size"])).toEqual({ kind: "integer" });
    expect(typeAtPath(type, ["files", "0", "owner"])).toBeUndefined();
    expect(typeAtPath(type, ["files", "first"])).toBeUndefined();
    expect(typeAtPath(type, ["nothing"])).toBeUndefined();
    expect(typeAtPath(typeOfSchema({ type: "object" }), ["any", "path"])).toEqual({ kind: "any" });
    expect(typeLabel(typeAtPath(type, ["files"]) ?? { kind: "any" })).toBe("list of record");
  });

  test("a union of records keeps each field, and a field is needed only when each branch needs it", () => {
    const type = typeOfSchema({
      anyOf: [
        { type: "object", properties: { ok: { const: true }, value: { type: "string" } }, required: ["ok", "value"] },
        { type: "object", properties: { ok: { const: false }, error: { type: "string" } }, required: ["ok", "error"] },
      ],
    });
    if (type.kind !== "record") throw new Error("not a record");
    expect(type.fields["ok"]).toEqual({ type: { kind: "choice", choices: [true, false] }, optional: false });
    expect(type.fields["value"]?.optional).toBe(true);
    expect(type.fields["error"]?.optional).toBe(true);
  });

  test("a schema that is not clear, too deep or not a record gives any", () => {
    expect(typeOfSchema(undefined)).toEqual({ kind: "any" });
    expect(typeOfSchema({ anyOf: [{ type: "string" }, { type: "number" }] })).toEqual({ kind: "any" });
    let deep: unknown = { type: "string" };
    for (let i = 0; i < 20; i += 1) deep = { type: "object", properties: { next: deep } };
    expect(typeAtPath(typeOfSchema(deep), Array.from({ length: 20 }, () => "next"))).toEqual({ kind: "any" });
    expect(typeOfSchema(JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"}}}'))).toEqual({ kind: "record", fields: {}, open: true });
  });
});

describe("nested workspace inputs", () => {
  const schema = {
    type: "object",
    $defs: { place: { type: "object", properties: { workspace: { type: "string", "x-workspace": "write" } } }, loop: { $ref: "#/$defs/loop" } },
    properties: {
      from: { type: "string", "x-workspace": "read" },
      target: { $ref: "#/$defs/place" },
      targets: { type: "array", items: { type: "object", properties: { workspace: { type: "string", "x-workspace": "write" } } } },
      either: { anyOf: [{ type: "null" }, { type: "object", properties: { ws: { type: "string", "x-workspace": "read" } } }] },
      "a/b": { type: "object", properties: { "c~d": { type: "string", "x-workspace": "read" } } },
      "/odd": { type: "string", "x-workspace": "read" },
      cycle: { $ref: "#/$defs/loop" },
    },
  };

  test("the search finds each workspace input as a top name or a JSON Pointer", () => {
    expect(workspaceInputsOfSchema(schema)).toEqual({ read: ["from", "/either/ws", "/a~1b/c~0d", "/~1odd"], write: ["/target/workspace", "/targets/*/workspace"] });
  });

  test("the search stops at a cycle of references, at a far reference and at the depth limit", () => {
    expect(workspaceInputsOfSchema({ properties: { x: { $ref: "https://example.com/s" } } })).toEqual({ read: [], write: [] });
    let deep: Record<string, unknown> = { type: "string", "x-workspace": "write" };
    for (let i = 0; i < 12; i += 1) deep = { type: "object", properties: { next: deep } };
    expect(workspaceInputsOfSchema(deep)).toEqual({ read: [], write: [] });
    expect(workspaceInputsOfSchema(null)).toEqual({ read: [], write: [] });
  });

  test("the manifest gives the nested names to the facts of the check", () => {
    const catalog = catalogOfManifest({ format: MANIFEST_FORMAT, procedures: [{ path: ["repo", "sync"], input: schema }] });
    expect(proceduresOfCatalog(catalog)["repo.sync"]?.workspaces).toEqual({ read: ["from", "/either/ws", "/a~1b/c~0d", "/~1odd"], write: ["/target/workspace", "/targets/*/workspace"] });
  });

  test("the targets of an input go into records and lists, and a missing value is a target with no value", () => {
    const inputs = { from: "a", target: { workspace: "b" }, targets: [{ workspace: "c" }, {}], "/odd": "d" };
    expect(inputTargets(inputs, "from")).toEqual([{ at: ["from"], value: "a", computed: false }]);
    expect(inputTargets(inputs, "/target/workspace")).toEqual([{ at: ["target", "workspace"], value: "b", computed: false }]);
    expect(inputTargets(inputs, "/targets/*/workspace")).toEqual([
      { at: ["targets", 0, "workspace"], value: "c", computed: false },
      { at: ["targets", 1, "workspace"], value: undefined, computed: false },
    ]);
    expect(inputTargets(inputs, "/~1odd")).toEqual([{ at: ["/odd"], value: "d", computed: false }]);
    expect(inputTargets({}, "/target/workspace")).toEqual([{ at: ["target"], value: undefined, computed: false }]);
    expect(inputTargets({ targets: [] }, "/targets/*/workspace")).toEqual([]);
    expect(inputTargets({ target: "x" }, "/target/workspace")).toEqual([{ at: ["target", "workspace"], value: undefined, computed: false }]);
  });

  test("the keyword x-workspace-default gives the default workspace of an input", () => {
    const place = (fallback: unknown) => ({ type: "object", properties: { workspace: { type: "string", "x-workspace": "write", "x-workspace-default": fallback } } });
    const withDefaults = {
      type: "object",
      properties: {
        target: { anyOf: [{ type: "null" }, place("caller")] },
        shared: { anyOf: [{ type: "null" }, place({ workspace: "common" })] },
        bad: place("anyone"),
        empty: place({ workspace: "" }),
        // Two different defaults of one name give no default.
        split: { anyOf: [place("caller"), place({ workspace: "common" })] },
        same: { anyOf: [place("caller"), place("caller")] },
      },
    };
    expect(workspaceInputsOfSchema(withDefaults)).toEqual({
      read: [],
      write: ["/target/workspace", "/shared/workspace", "/bad/workspace", "/empty/workspace", "/split/workspace", "/same/workspace"],
      defaults: { "/target/workspace": "caller", "/shared/workspace": { workspace: "common" }, "/same/workspace": "caller" },
    });
    const catalog = catalogOfManifest({ format: MANIFEST_FORMAT, procedures: [{ path: ["repo", "sync"], input: withDefaults }] });
    const workspaces = proceduresOfCatalog(catalog)["repo.sync"]?.workspaces;
    expect(workspaceDefaultOf(workspaces, "/target/workspace", "team")).toBe("team");
    expect(workspaceDefaultOf(workspaces, "/shared/workspace", "team")).toBe("common");
    expect(workspaceDefaultOf(workspaces, "/split/workspace", "team")).toBeUndefined();
    expect(workspaceDefaultOf(workspaces, "constructor", "team")).toBeUndefined();
    expect(workspaceDefaultOf(undefined, "/target/workspace", "team")).toBeUndefined();
  });

  test("with a default, a null or a missing value is one target with the default, and a value of another type is not", () => {
    const named = (at: readonly (string | number)[]) => ({ at, value: "team", computed: false, defaulted: true });
    expect(inputTargets({ target: null }, "/target/workspace", undefined, "team")).toEqual([named(["target", "workspace"])]);
    expect(inputTargets({}, "/target/workspace", undefined, "team")).toEqual([named(["target"])]);
    expect(inputTargets({ target: {} }, "/target/workspace", undefined, "team")).toEqual([named(["target", "workspace"])]);
    expect(inputTargets({ target: { workspace: null } }, "/target/workspace", undefined, "team")).toEqual([named(["target", "workspace"])]);
    expect(inputTargets({ targets: [null, { workspace: "b" }] }, "/targets/*/workspace", undefined, "team")).toEqual([
      named(["targets", 0, "workspace"]),
      { at: ["targets", 1, "workspace"], value: "b", computed: false },
    ]);
    expect(inputTargets({ targets: null }, "/targets/*/workspace", undefined, "team")).toEqual([named(["targets", "*"])]);
    expect(inputTargets({ workspace: null }, "workspace", undefined, "team")).toEqual([named(["workspace"])]);
    expect(inputTargets({ target: "x" }, "/target/workspace", undefined, "team")).toEqual([{ at: ["target", "workspace"], value: undefined, computed: false }]);
    expect(inputTargets({ targets: "x" }, "/targets/*/workspace", undefined, "team")).toEqual([{ at: ["targets", "*"], value: undefined, computed: false }]);
    // Without a default, a null value stays null, thus a grant check refuses it.
    expect(inputTargets({ workspace: null }, "workspace")).toEqual([{ at: ["workspace"], value: null, computed: false }]);
  });

  test("a value that the reader cannot read is a computed target", () => {
    const read = (value: unknown) => (value === "?" ? undefined : { value });
    expect(inputTargets({ target: "?" }, "/target/workspace", read)).toEqual([{ at: ["target"], value: undefined, computed: true }]);
  });
});
