/**
 * The starter workflows of the gallery, for the entry `/starters`. A starter is plain data: a workflow with blanks for a task.
 * This entry imports nothing, so a host with a canvas of its own reads the starters with no builder and no YAML parser.
 */

/** The path of a value in a document: the keys and the indexes from its root. */
export type StarterPath = readonly (string | number)[];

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

/** The source of a starter: the YAML of a GitHub workflow, or the document of a general workflow. */
export type StarterSource = { readonly kind: "github"; readonly text: string } | { readonly kind: "general"; readonly doc: unknown };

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

/** This function gives a text of the given lines, with an end of line after each one. */
const lines = (...rows: readonly string[]): string => `${rows.join("\n")}\n`;

// The YAML of the GitHub starters. It is text in the module and not a file, so each host reads it with no loader.
const dockerImage = lines(
  "name: Docker image",
  "on:",
  "  push:",
  "    branches: [main]",
  "  workflow_dispatch:",
  "permissions:",
  "  contents: read",
  "  packages: write",
  "jobs:",
  "  image:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - uses: actions/checkout@v4",
  "      - uses: docker/setup-buildx-action@v3",
  "      - uses: docker/login-action@v3",
  "        with:",
  "          registry: ghcr.io",
  "          username: ${{ github.actor }}",
  "          password: ${{ secrets.GITHUB_TOKEN }}",
  "      - uses: docker/build-push-action@v6",
  "        with:",
  "          context: .",
  "          push: true",
  "          tags: ghcr.io/<owner>/<image>:latest",
);

const testOnPush = lines(
  "name: Test",
  "on:",
  "  push:",
  "  pull_request:",
  "jobs:",
  "  test:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - uses: actions/checkout@v4",
  "      - uses: actions/setup-node@v4",
  "        with:",
  "          node-version: <node version>",
  "      - run: <install command>",
  "      - run: <test command>",
);

const releasePackage = lines(
  "name: Release",
  "on:",
  "  release:",
  "    types: [published]",
  "permissions:",
  "  contents: read",
  "  id-token: write",
  "jobs:",
  "  publish:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - uses: actions/checkout@v4",
  "      - uses: actions/setup-node@v4",
  "        with:",
  "          node-version: 24",
  "          registry-url: https://registry.npmjs.org",
  "      - run: npm ci",
  "      - run: npm publish --provenance --access public",
  "        working-directory: <package folder>",
);

const failureNotice = lines(
  "name: Failure notice",
  "on:",
  "  workflow_run:",
  "    workflows: [<workflow name>]",
  "    types: [completed]",
  "jobs:",
  "  notice:",
  "    if: ${{ github.event.workflow_run.conclusion == 'failure' }}",
  "    runs-on: ubuntu-latest",
  "    steps:",
  '      - run: curl -fsS -d "The run $RUN_URL failed." "https://ntfy.sh/$NTFY_TOPIC"',
  "        env:",
  "          RUN_URL: ${{ github.event.workflow_run.html_url }}",
  "          NTFY_TOPIC: ${{ secrets.NTFY_TOPIC }}",
);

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
export const STARTERS: readonly WorkflowStarter[] = [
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

/** A blank with the places in the document that still hold its mark. */
export interface BlankPlaces {
  readonly blank: StarterBlank;
  /** The paths of the text values that hold the mark. An empty list is a filled blank. */
  readonly paths: readonly StarterPath[];
}

/**
 * This function tells if a key holds the source text that an import keeps in the GitHub layer of the workflow. The key
 * `source` is the YAML that a host keeps, and `texts` holds the text of each expression. A person edits neither, so a mark there is no place to fill.
 */
const isKept = (at: StarterPath, key: string): boolean => at.length === 3 && at[0] === "value" && at[1] === "layers" && at[2] === "github" && (key === "source" || key === "texts");

/** This function gives the paths of the text values that hold the mark, in the order of the document. The source text of an import is not in the list. */
export function marksIn(value: unknown, mark: string, at: StarterPath = []): readonly StarterPath[] {
  if (typeof value === "string") return value.includes(mark) ? [at] : [];
  if (Array.isArray(value)) return value.flatMap((item, index) => marksIn(item, mark, [...at, index]));
  if (value !== null && typeof value === "object") return Object.entries(value).flatMap(([key, item]) => (isKept(at, key) ? [] : marksIn(item, mark, [...at, key])));
  return [];
}

/** This function gives each blank of a starter with its places in the document. */
export function blankPlaces(doc: unknown, blanks: readonly StarterBlank[]): readonly BlankPlaces[] {
  return blanks.map((blank) => ({ blank, paths: marksIn(doc, blank.mark) }));
}

/** This function gives each blank that the document still has, with its first place. A filled blank is not in the list. */
export function openBlanks(doc: unknown, blanks: readonly StarterBlank[]): readonly { readonly blank: StarterBlank; readonly at: StarterPath }[] {
  return blankPlaces(doc, blanks).flatMap(({ blank, paths: [at] }) => (at === undefined ? [] : [{ blank, at }]));
}

/** This function gives the starters of each task, in the order of the gallery. A task with no starter is not in the list. */
export function startersByTask(starters: readonly WorkflowStarter[] = STARTERS): readonly { readonly task: StarterTask; readonly starters: readonly WorkflowStarter[] }[] {
  return STARTER_TASKS.map((task) => ({ task, starters: starters.filter((starter) => starter.task === task) })).filter((group) => group.starters.length > 0);
}
