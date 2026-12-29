/*
 * The gates that a raise of a version starts. A raise changes the lock file, the manifest of the kernel or the pins of a
 * workflow. The paths of `measure.yml` and `bench.yml` start a gate for each changed source file. They do not name these
 * three kinds of files, because most raises change no input of a gate. This script reads what the change does:
 *
 *   - The lock file starts a gate when the change alters a package that the gate loads, at each depth (`packages`).
 *   - The manifest of the kernel starts a gate when a field other than the version and the dependencies changes.
 *   - A workflow starts a gate when the text of the jobs of that gate changes. A pin of a shared action is no input of a
 *     timed gate, because it only sets up the runner. The gate "core" is short and starts for a pin too. It thus reads
 *     each new pin of the setup before the merge.
 *
 * The preset of the build settings is `@mark1russell7/cue`. A new version of it is no input, because `build-options.json`
 * has the options that change the code. The paths of each gate name that file, and `gate-raise.test.ts` compares it with
 * the resolved `tsconfig.json`.
 *
 *   node packages/core/bench/gate-raise.ts [<base> <head>]
 *
 * The script compares HEAD with its first parent, thus the base of the merge commit of a pull request. It prints a line
 * `<gate>=<true or false>` for `$GITHUB_OUTPUT`, and the reasons go to the error output. The environment variable
 * `LOCK_READER` names the file of the entry `/lockfile` of `@mark1russell7/package-id`. Without a reader, each change of
 * the lock file starts each gate that has packages. It does the same when the reader fails, and when a lock file does
 * not name a package of a gate. A fault of the reader thus never reads as "no change".
 */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const LOCKFILE = "pnpm-lock.yaml";
const MANIFEST = "packages/core/package.json";
const WORKFLOWS = ".github/workflows/";

/** The importers of the lock file that a gate resolves its packages from: the kernel first, then the root. */
const IMPORTERS = ["packages/core", "."];

/** One gate, with the inputs that a raise can change. */
export interface RaiseGate {
  /** The jobs of the gate in each workflow. An empty list is the whole workflow. */
  readonly jobs: Readonly<Record<string, readonly string[]>>;
  /** The npm packages that the gate loads. The test compares the list with the import graph. */
  readonly packages: readonly string[];
  /** True when a new pin of a shared action starts the gate. */
  readonly pins: boolean;
}

const own = (...names: string[]): string[] => names.map((name) => `@mark1russell7/${name}`);
/** The packages of the kernel and of the seeded inputs. Each gate loads them. */
const KERNEL = own("collections", "rigor-generators");
/** The packages of a timed gate that bundles the kernel for its runs. */
const BUNDLED = [...KERNEL, ...own("optional", "rigor-bench", "rigor-statistics"), "@opentelemetry/api", "esbuild", "tsx"];

/** The gates of `measure.yml` and `bench.yml`. */
export const RAISE_GATES: Readonly<Record<string, RaiseGate>> = {
  speed: { jobs: { "bench.yml": [] }, packages: [...BUNDLED, ...own("sqlite")], pins: false },
  ladder: { jobs: { "measure.yml": ["ladder", "ladder-verdict", "ladder-flip"] }, packages: [...KERNEL, ...own("rigor-statistics"), "tsx"], pins: false },
  // A new version of a package starts the gate "ladder", and this gate reads the code of the ladder itself (D164).
  plain: { jobs: { "measure.yml": ["ladder-plain"], "ladder-plain.yml": [] }, packages: [], pins: false },
  mode: { jobs: { "measure.yml": ["mode"] }, packages: BUNDLED, pins: false },
  core: { jobs: { "measure.yml": ["measure"] }, packages: [...KERNEL, "vitest"], pins: true },
};

/** One package or importer of a lock file, as the entry `/lockfile` of `@mark1russell7/package-id` gives it. */
interface LockImporter {
  readonly path: string;
  /** The keys of the packages of each dependency of the importer. */
  readonly packages: readonly string[];
  readonly links: readonly string[];
  readonly fingerprint: string;
}

/** A lock file, as the reader gives it. The other fields stay as they are. */
export interface Lock {
  readonly importers: ReadonlyMap<string, LockImporter>;
}

/** The change of a closure, as the reader gives it. */
export interface LockChange {
  readonly settings: readonly string[];
  readonly importers: readonly string[];
  readonly packages: readonly { readonly purl: string; readonly kind: string }[];
}

/** The functions of the entry `/lockfile` of `@mark1russell7/package-id` that this script uses. */
export interface LockReader {
  parsePnpmLock(text: string): Lock;
  closureChange(before: Lock, after: Lock, roots: readonly string[]): LockChange;
}

/** The change of a pull request: the changed paths, and the text of a file before and after it. */
export interface RaiseChange {
  readonly paths: readonly string[];
  before(path: string): string;
  after(path: string): string;
}

/** This function gives the lock file with one more importer, `gate`, that has only the packages of a gate. */
function withGate(lock: Lock, packages: readonly string[]): Lock {
  const keys = IMPORTERS.flatMap((path) => lock.importers.get(path)?.packages ?? []);
  const loaded = packages.map((name) => {
    const found = keys.find((key) => key.startsWith(`${name}@`));
    if (found === undefined) throw new Error(`no importer has the package ${name}`);
    return found;
  });
  return { ...lock, importers: new Map([...lock.importers, ["gate", { path: "gate", packages: loaded, links: [], fingerprint: loaded.join(" ") }]]) };
}

/** This function gives the reason why a change of the lock file starts a gate, or undefined. */
function lockReason({ packages }: RaiseGate, { paths, before, after }: RaiseChange, reader: LockReader | undefined): string | undefined {
  if (packages.length === 0 || !paths.includes(LOCKFILE)) return undefined;
  if (reader === undefined) return `${LOCKFILE}, with no reader of the lock file`;
  let change: LockChange;
  try {
    const [old, now] = [before(LOCKFILE), after(LOCKFILE)].map((text) => withGate(reader.parsePnpmLock(text), packages)) as [Lock, Lock];
    change = reader.closureChange(old, now, ["gate"]);
  } catch (error) {
    return `${LOCKFILE}, and the reader gives no result: ${error instanceof Error ? error.message : String(error)}`;
  }
  const names = [...change.settings.map((name) => `the setting ${name}`), ...change.packages.map(({ purl, kind }) => `${purl} (${kind})`), ...change.importers.map(() => "a package of the gate")];
  return names.length === 0 ? undefined : `${LOCKFILE}: ${names.slice(0, 3).join(", ")}`;
}

/** The fields of a manifest that change no gate. The lock file has the effect of a dependency. */
const NO_INPUT: ReadonlySet<string> = new Set(["version", "dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]);

/** This function gives the text of a manifest without the fields that change no gate. */
const inputsOf = (text: string): string => (text === "" ? "" : JSON.stringify(Object.entries(JSON.parse(text) as object).filter(([field]) => !NO_INPUT.has(field))));

/**
 * This function gives the text of a workflow that a gate reads: the part before the jobs, and the jobs of the gate.
 *
 * @param workflow - The text of the workflow.
 * @param jobs - The ids of the jobs. An empty list gives each job.
 * @param pins - True to keep the commit of each shared action.
 * @returns The text with no comment and no empty line.
 */
export function gateText(workflow: string, jobs: readonly string[], pins: boolean): string {
  const code = workflow.split("\n").filter((line) => !/^\s*(?:#.*)?$/.test(line));
  const start = code.indexOf("jobs:");
  let kept = true;
  const lines = code.filter((line, index) => {
    if (start < 0 || index <= start || jobs.length === 0) return true;
    const id = /^ {2}([\w-]+):/.exec(line)?.[1];
    if (id !== undefined) kept = jobs.includes(id);
    return kept;
  });
  return lines.map((line) => (pins ? line : line.replace(/(\buses: [\w./-]+)@[0-9a-f]{40}\b.*$/, "$1"))).join("\n");
}

/**
 * This function gives the reason why a raise starts a gate, or undefined when the raise changes no input of it.
 *
 * @param gate - The gate, from `RAISE_GATES`.
 * @param change - The change of the pull request.
 * @param reader - The reader of the lock file. Without one, a change of the lock file starts each gate with packages.
 * @returns The reason for a person.
 */
export function raiseReason(gate: RaiseGate, change: RaiseChange, reader?: LockReader): string | undefined {
  const workflow = Object.entries(gate.jobs).find(([file, jobs]) => {
    const path = WORKFLOWS + file;
    return change.paths.includes(path) && gateText(change.before(path), jobs, gate.pins) !== gateText(change.after(path), jobs, gate.pins);
  });
  if (workflow !== undefined) return `the jobs of the gate in ${workflow[0]}`;
  if (gate.packages.length > 0 && change.paths.includes(MANIFEST) && inputsOf(change.before(MANIFEST)) !== inputsOf(change.after(MANIFEST))) return MANIFEST;
  return lockReason(gate, change, reader);
}

/** This function loads the reader of the lock file. A file that is not there gives undefined and a warning. */
async function readerOf(file: string | undefined): Promise<LockReader | undefined> {
  if (file === undefined || file === "") return undefined;
  try {
    return (await import(pathToFileURL(file).href)) as LockReader;
  } catch (error) {
    process.stderr.write(`::warning::The reader of the lock file did not load, so the change of the lock file starts each gate. ${error instanceof Error ? error.message : String(error)}\n`);
    return undefined;
  }
}

/** This function reads the change between two commits from git. A file that a commit does not have gives an empty text. */
function changeOf(base: string, head: string): RaiseChange {
  const git = (...args: string[]): string => execFileSync("git", args, { encoding: "utf8", maxBuffer: 2 ** 28 });
  const read = (commit: string) => (path: string): string => (git("ls-tree", "--name-only", commit, "--", path) === "" ? "" : git("show", `${commit}:${path}`));
  return { paths: git("diff", "--name-only", "--no-renames", base, head).split("\n").filter(Boolean), before: read(base), after: read(head) };
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [base = "HEAD^1", head = "HEAD"] = process.argv.slice(2);
  const reader = await readerOf(process.env["LOCK_READER"]);
  const change = changeOf(base, head);
  for (const [name, gate] of Object.entries(RAISE_GATES)) {
    const reason = raiseReason(gate, change, reader);
    console.log(`${name}=${String(reason !== undefined)}`);
    process.stderr.write(`The gate ${name}: ${reason ?? "the raise changes no input"}.\n`);
  }
}
