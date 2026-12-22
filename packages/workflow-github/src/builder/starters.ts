import { SAMPLE_CATALOG } from "./catalog.ts";
import type { Catalog } from "@mark1russell7/workflow";
import type { Path } from "./model.ts";
import { fromGitHub } from "../index.ts";
import dockerImage from "./starters/docker-image.yml?raw";
import failureNotice from "./starters/failure-notice.yml?raw";
import releasePackage from "./starters/release-package.yml?raw";
import testOnPush from "./starters/test-on-push.yml?raw";

/**
 * A blank of a starter: a mark text in the document that a person replaces.
 * The builder finds each text value that holds the mark. A blank is filled when no value holds its mark.
 */
export interface StarterBlank {
  /** The mark text, for example `<image>`. Each mark has angle brackets, so a real value seldom holds one. */
  readonly mark: string;
  /** The words of the blank, for the list of blanks. */
  readonly label: string;
  /** An example or a rule for the value. */
  readonly hint: string;
}

/** The tasks of the gallery, in the order of the gallery. */
export const STARTER_TASKS = ["Build and ship", "Test", "Release", "Watch", "Tell", "Answer"] as const;

/** A task of the gallery. */
export type StarterTask = (typeof STARTER_TASKS)[number];

/**
 * The source of a starter: the YAML of a GitHub workflow, or the document of a general workflow. A starter of a workspace
 * has the document of a workflow of one of the two modes.
 */
export type StarterSource =
  | { readonly kind: "github"; readonly text: string }
  | { readonly kind: "general"; readonly doc: unknown }
  | { readonly kind: "document"; readonly mode: "general" | "github"; readonly doc: unknown };

/** A starter workflow of the gallery: a workflow with blanks for a task. */
export interface WorkflowStarter {
  readonly id: string;
  readonly task: StarterTask;
  readonly title: string;
  /** What the workflow does, and what it needs, in one or two sentences. */
  readonly summary: string;
  readonly source: StarterSource;
  readonly blanks: readonly StarterBlank[];
}

/** A starter that the builder can open. A starter of a workspace has no task. */
export type OpenStarter = Omit<WorkflowStarter, "task">;

/** This function gives a step that calls a procedure with the given inputs. */
const call = (id: string, path: readonly string[], inputs: Readonly<Record<string, unknown>>): unknown => ({ type: "step", value: { id, do: { type: ["procedure", ...path], value: { ...inputs } } } });

/** This function gives a general workflow with one job of the given steps, and the given inputs of the workflow. */
const general = (name: string, triggers: readonly unknown[], steps: readonly unknown[], inputs?: Readonly<Record<string, unknown>>): unknown => ({
  type: "workflow",
  value: { name, workspace: "default", triggers: [...triggers], ...(inputs === undefined ? {} : { inputs: { ...inputs } }), jobs: { main: { type: "job", value: { steps: [...steps] } } } },
});

/** This function gives a reference to a name, for example an input of the workflow or an output of a step. */
const ref = (...path: readonly string[]): unknown => ({ type: "ref", value: ["names", ...path] });

/** The instructions to the model in the starter "Answer from your documents". */
const CITE_RULE =
  "Answer only from the numbered passages. After each fact, cite its passage by its number, for example [2]. When the passages do not hold the answer, say that they do not.";

const TOPIC: StarterBlank = { mark: "<topic>", label: "The ntfy topic", hint: "A long random name, with letters, digits, - and _ only. Anyone who knows it can read the notices." };

/** The starters of the gallery. The GitHub starters are YAML files. The general starters call procedures of the sample catalog. */
export const WORKFLOW_STARTERS: readonly WorkflowStarter[] = [
  {
    id: "docker-image",
    task: "Build and ship",
    title: "Build and push a Docker image",
    summary: "Each push to main builds the image of the Dockerfile and pushes it to the GitHub container registry.",
    source: { kind: "github", text: dockerImage },
    blanks: [
      { mark: "<owner>", label: "The owner of the image", hint: "Your GitHub user or organization, in lower case." },
      { mark: "<image>", label: "The name of the image", hint: "Lower case, for example web-app." },
    ],
  },
  {
    id: "test-on-push",
    task: "Test",
    title: "Test on each push",
    summary: "Each push and each pull request installs the packages and runs the tests on Node.js.",
    source: { kind: "github", text: testOnPush },
    blanks: [
      { mark: "<node version>", label: "The Node.js version", hint: "For example 24." },
      { mark: "<install command>", label: "The install command", hint: "For example npm ci or pnpm install --frozen-lockfile." },
      { mark: "<test command>", label: "The test command", hint: "For example npm test." },
    ],
  },
  {
    id: "release-package",
    task: "Release",
    title: "Release a package to npm",
    summary: "Each published GitHub release publishes the package to npm with provenance. The package needs a trusted publisher on npm for this repository.",
    source: { kind: "github", text: releasePackage },
    blanks: [{ mark: "<package folder>", label: "The folder of the package", hint: "The folder of its package.json, for example . or packages/core." }],
  },
  {
    id: "scheduled-check",
    task: "Watch",
    title: "A check on a schedule",
    summary: "Each morning the workflow reads the state of a git repository and sends a notice with ntfy.",
    source: {
      kind: "general",
      doc: general(
        "Daily check",
        [{ type: ["trigger", "schedule"], value: { cron: "0 6 * * *", zone: "UTC" } }],
        [call("status", ["git", "status"], { cwd: "<repository folder>" }), call("notice", ["notify", "send"], { topic: "<topic>", title: "The daily check", message: "The check of the repository is done." })],
      ),
    },
    blanks: [{ mark: "<repository folder>", label: "The folder of the repository", hint: "The folder of a git checkout on the host, for example /srv/app." }, TOPIC],
  },
  {
    id: "failure-notice",
    task: "Tell",
    title: "A notice when a run fails",
    summary: "When a run of another GitHub workflow fails, this workflow sends a notice with ntfy. Add the secret NTFY_TOPIC to the repository first.",
    source: { kind: "github", text: failureNotice },
    blanks: [{ mark: "<workflow name>", label: "The workflow to watch", hint: "The name of the workflow, as its YAML gives it after name:." }],
  },
  {
    id: "release-notice",
    task: "Tell",
    title: "A notice for each release",
    summary: "When a package of the workspace gets a new version, the workflow sends a notice with ntfy.",
    source: {
      kind: "general",
      doc: general("Release notice", [{ type: ["trigger", "event"], value: { event: "release", types: ["published"] } }], [call("notice", ["notify", "send"], { topic: "<topic>", title: "A new release", message: "A package of the workspace has a new version." })]),
    },
    blanks: [TOPIC],
  },
  {
    id: "answer-from-documents",
    task: "Answer",
    title: "Answer from your documents",
    summary: "A person asks a question. The workflow finds the best passages of the text files of a folder, and a language model answers from them with a citation for each fact.",
    source: {
      kind: "general",
      doc: general(
        "Answer from your documents",
        [{ type: ["trigger", "manual"], value: { id: "ask", summary: "Ask a question" } }],
        [
          call("load", ["text", "load"], { folder: "<documents folder>" }),
          call("search", ["text", "search"], { query: ref("inputs", "question"), sources: ref("steps", "load", "sources"), limit: 5 }),
          call("answer", ["llm", "complete"], {
            system: CITE_RULE,
            prompt: { type: "template", value: ["The passages:\n\n", ref("steps", "search", "context"), "\n\nThe question: ", ref("inputs", "question")] },
          }),
        ],
        { question: { type: "string", description: "The question to answer from the documents.", required: true } },
      ),
    },
    blanks: [{ mark: "<documents folder>", label: "The folder of the documents", hint: "A folder on the host with Markdown or text files, for example /srv/guides." }],
  },
];

/** The catalog that the general starters call. A host catalog without these procedures marks their steps as problems. */
export const STARTER_CATALOG: Catalog = SAMPLE_CATALOG;

/** This function gives the mode of the builder for a starter. */
export const starterMode = (starter: OpenStarter): "general" | "github" => (starter.source.kind === "document" ? starter.source.mode : starter.source.kind);

/** This function gives the document of a starter, and the problems of its import. */
export function starterDoc(starter: OpenStarter): { readonly doc: unknown; readonly problems: readonly string[] } {
  if (starter.source.kind !== "github") return { doc: structuredClone(starter.source.doc), problems: [] };
  const result = fromGitHub(starter.source.text, { file: `${starter.id}.yml` });
  return { doc: result.ok ? result.doc : undefined, problems: result.issues.map((issue) => issue.message) };
}

/** A blank with the places in the document that still hold its mark. */
export interface BlankPlaces {
  readonly blank: StarterBlank;
  /** The paths of the text values that hold the mark. An empty list is a filled blank. */
  readonly paths: readonly Path[];
}

/** This function gives the paths of the text values that hold the mark, in the order of the document. */
export function marksIn(value: unknown, mark: string, at: Path = []): readonly Path[] {
  if (typeof value === "string") return value.includes(mark) ? [at] : [];
  if (Array.isArray(value)) return value.flatMap((item, index) => marksIn(item, mark, [...at, index]));
  if (value !== null && typeof value === "object") return Object.entries(value).flatMap(([key, item]) => marksIn(item, mark, [...at, key]));
  return [];
}

/** This function gives each blank of a starter with its places in the document. */
export function blankPlaces(doc: unknown, blanks: readonly StarterBlank[]): readonly BlankPlaces[] {
  return blanks.map((blank) => ({ blank, paths: marksIn(doc, blank.mark) }));
}

/** This function gives the starters of each task, in the order of the gallery. A task with no starter is not in the list. */
export function startersByTask(starters: readonly WorkflowStarter[] = WORKFLOW_STARTERS): readonly { readonly task: StarterTask; readonly starters: readonly WorkflowStarter[] }[] {
  return STARTER_TASKS.map((task) => ({ task, starters: starters.filter((starter) => starter.task === task) })).filter((group) => group.starters.length > 0);
}
