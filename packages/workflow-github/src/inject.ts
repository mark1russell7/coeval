import { isRecord } from "@mark1russell7/coeval";
import { type EditResult, type WorkflowIssue, getIn, setIn } from "@mark1russell7/workflow";

/**
 * The script injection rule of GitHub. GitHub puts the value of each `${{ }}` into the text of a script before the
 * shell reads it. A value that a person outside the repository writes (the title of an issue, the name of a branch)
 * can thus become a command. The safe form reads the value from an environment variable.
 */

type Key = string | number;
type Rec = Record<string, unknown>;

/**
 * The reads that are safe in a script: numbers, hashes, ids and names that GitHub limits to safe characters. Each other
 * read is not safe. The list has full paths, because a person can write any key under `github.event.inputs`.
 */
const TRUSTED_READS: ReadonlySet<string> = new Set([
  "github.sha",
  "github.run_id",
  "github.run_number",
  "github.run_attempt",
  "github.repository",
  "github.repository_id",
  "github.repository_owner",
  "github.repository_owner_id",
  "github.event_name",
  "github.workflow_sha",
  "github.job",
  "github.workspace",
  "github.action_path",
  "github.server_url",
  "github.api_url",
  "github.graphql_url",
  "github.retention_days",
  "github.actor",
  "github.actor_id",
  "github.triggering_actor",
  "github.event.number",
  "github.event.issue.number",
  "github.event.pull_request.number",
  "github.event.pull_request.head.sha",
  "github.event.pull_request.base.sha",
  "github.event.before",
  "github.event.after",
  "runner.os",
  "runner.arch",
  "runner.temp",
  "runner.tool_cache",
  "strategy.job-index",
  "strategy.job-total",
]);

/** The trust of a read in a script: safe, written by a person outside the repository, or not known. */
export type ReadTrust = "trusted" | "outside" | "unknown";

/**
 * This function gives the trust of a reference in a script. A read of the list `TRUSTED_READS` is safe. A read of
 * `github.event` or `github.head_ref` comes from outside. Each other read is not known: an input, the output of a step,
 * a value of `env` or the name of a branch.
 *
 * @param path - The path of the reference, for example `["names", "github", "event", "issue", "title"]`.
 * @returns The trust.
 */
export function readTrust(path: readonly unknown[]): ReadTrust {
  if (path[0] === "names" && TRUSTED_READS.has(path.slice(1).map(String).join("."))) return "trusted";
  if (path[0] === "names" && path[1] === "github" && (path[2] === "event" || path[2] === "head_ref")) return "outside";
  return "unknown";
}

/** This function gives the references in a document that are not safe in a script. */
function unsafeRefs(doc: unknown, out: unknown[][] = []): unknown[][] {
  if (Array.isArray(doc)) for (const item of doc) unsafeRefs(item, out);
  else if (isRecord(doc)) {
    const record = doc as Rec;
    if (record["type"] === "ref" && Array.isArray(record["value"])) {
      if (readTrust(record["value"]) !== "trusted") out.push(record["value"]);
    } else for (const value of Object.values(record)) unsafeRefs(value, out);
  }
  return out;
}

/** The language of a script: a POSIX shell, PowerShell or JavaScript. */
type ScriptLanguage = "sh" | "pwsh" | "js";

/** A place where text becomes code: the script of a step, and its language or the reason why it has no safe form. */
interface ScriptPlace {
  readonly at: readonly Key[];
  readonly script: unknown;
  readonly language: ScriptLanguage | { readonly why: string };
}

const SHELL_LANGUAGES: Readonly<Record<string, ScriptLanguage>> = { bash: "sh", sh: "sh", pwsh: "pwsh", powershell: "pwsh" };

/** The parts of each language that the quote scanner does not read. Before such a part, the move refuses. */
const UNREAD_PARTS: Readonly<Record<ScriptLanguage, RegExp>> = {
  sh: /<<|\$'|`|\$\(/,
  pwsh: /@'|@"|\$\(|<#/,
  js: /\$\{/,
};

/**
 * This function gives the open quote at the end of a text, or `""` outside a quote and in a comment. A part that the
 * scanner does not read gives a refusal: a heredoc, a `$'...'` text, a command in a text, or a regular expression.
 */
function openQuote(language: ScriptLanguage, text: string): string | { readonly why: string } {
  if (UNREAD_PARTS[language].test(text)) {
    return { why: "The script has a part before the value that the move does not read: a heredoc, a command in a text or a nested template. Move the value by hand." };
  }
  const quotes = language === "js" ? "'\"`" : "'\"";
  const escape = language === "pwsh" ? "`" : "\\";
  let open = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (open === "") {
      const comment = language === "js" ? (text.startsWith("//", i) ? "\n" : text.startsWith("/*", i) ? "*/" : undefined) : char === "#" && (i === 0 || /\s/.test(text[i - 1] as string)) ? "\n" : undefined;
      if (comment !== undefined) {
        const end = text.indexOf(comment, i + 2);
        if (end < 0) return "";
        i = end + comment.length - 1;
        continue;
      }
      if (language === "js" && char === "/") return { why: "The script has a / before the value. It can be a regular expression, which the move does not read. Move the value by hand." };
      if (char === escape) i++;
      else if (quotes.includes(char)) open = char;
    } else if (char === escape && (open !== "'" || language === "js")) i++;
    else if (char === open) open = "";
  }
  return open;
}

/**
 * This function gives the code that reads a variable at a place in a script, by the open quote there. A shell reads
 * the variable in double quotes, thus the shell does not split the value. The result `undefined` means no safe form.
 */
function readAt(language: ScriptLanguage, quote: string, name: string): string | undefined {
  if (language === "sh") return quote === '"' ? `\${${name}}` : quote === "'" ? `'"\${${name}}"'` : `"\${${name}}"`;
  if (language === "pwsh") return quote === '"' ? `\${env:${name}}` : quote === "'" ? undefined : `"\${env:${name}}"`;
  if (quote === "`") return `\${process.env.${name}}`;
  return quote === "" ? `process.env.${name}` : `${quote} + process.env.${name} + ${quote}`;
}

/** This function gives the shell of a step: its own, the default of its job or of the workflow, or the default of the runner. */
function shellOf(doc: unknown, job: unknown, step: unknown): string | undefined {
  const named = [getIn(step, ["value", "do", "value", "shell"]), getIn(job, ["value", "layers", "github", "keys", "defaults", "run", "shell"]), getIn(doc, ["value", "layers", "github", "keys", "defaults", "run", "shell"])].find(
    (shell) => shell !== undefined,
  );
  if (named !== undefined) return typeof named === "string" ? (named.trim().split(/\s+/)[0] ?? "") : undefined;
  const runsOn = getIn(job, ["value", "layers", "github", "keys", "runs-on"]);
  if (typeof runsOn !== "string" || runsOn.includes("${{")) return undefined;
  return /windows/i.test(runsOn) ? "pwsh" : "bash";
}

/** This function gives each script of a workflow: the `run` of a step, and the `script` input of `actions/github-script`. */
function scriptPlaces(doc: unknown): ScriptPlace[] {
  const places: ScriptPlace[] = [];
  const jobs = getIn(doc, ["value", "jobs"]);
  if (!isRecord(jobs)) return places;
  for (const [id, job] of Object.entries(jobs as Rec)) {
    const steps = getIn(job, ["value", "steps"]);
    if (!Array.isArray(steps)) continue;
    steps.forEach((step, index) => {
      const at: Key[] = ["value", "jobs", id, "value", "steps", index];
      const kind = getIn(step, ["value", "do", "type"]);
      const call = Array.isArray(kind) ? kind[1] : undefined;
      if (call === "run") {
        const shell = shellOf(doc, job, step);
        const language =
          shell === undefined
            ? { why: "Set the shell of the step: the runner of the job is not a fixed text." }
            : (SHELL_LANGUAGES[shell] ?? { why: `The move knows no safe form of an environment variable in the shell ${shell}.` });
        places.push({ at: [...at, "value", "do", "value", "script"], script: getIn(step, ["value", "do", "value", "script"]), language });
      } else if (call === "action") {
        const uses = getIn(step, ["value", "do", "value", "uses"]);
        if (typeof uses === "string" && uses.startsWith("actions/github-script@")) {
          places.push({ at: [...at, "value", "do", "value", "with", "script"], script: getIn(step, ["value", "do", "value", "with", "script"]), language: "js" });
        }
      }
    });
  }
  return places;
}

const refPathText = (path: readonly unknown[]): string => path.slice(1).map(String).join(".");
const samePath = (a: readonly Key[], b: readonly Key[]): boolean => a.length === b.length && a.every((key, index) => key === b[index]);

/** This function tells if a script has a text part with `${{`: an expression that no reader read. */
function hasRawExpression(script: unknown): boolean {
  if (typeof script === "string") return script.includes("${{");
  if (isRecord(script) && (script as Rec)["type"] === "template" && Array.isArray((script as Rec)["value"])) {
    return ((script as Rec)["value"] as unknown[]).some((part) => typeof part === "string" && part.includes("${{"));
  }
  return false;
}

/**
 * This function finds each script that reads an unsafe value with `${{ }}`. A read from outside the repository
 * (`github.event`, `github.head_ref`) is an error. A read that is not known is a warning. Each problem has the code
 * `script-injection`, and `moveToEnv` corrects it.
 *
 * A script with a text `${{` that no reader read is also an error, with the code `raw-expression`. The export
 * writes it as an expression, but the check did not see it. A typed script with an open `${{` gives this error.
 *
 * @param doc - The workflow document.
 * @returns The problems.
 */
export function scriptInjections(doc: unknown): WorkflowIssue[] {
  const places = scriptPlaces(doc);
  const issues: WorkflowIssue[] = places.flatMap((place) => {
    const refs = unsafeRefs(place.script);
    if (refs.length === 0) return [];
    const outside = refs.some((ref) => readTrust(ref) === "outside");
    const names = [...new Set(refs.map(refPathText))].join(", ");
    const issue: WorkflowIssue = {
      level: outside ? "error" : "warning",
      code: "script-injection",
      at: place.at,
      message: outside
        ? `The script reads ${names} with \${{ }}. A person outside the repository can write this value as a command. Move the value to env.`
        : `The script reads ${names} with \${{ }}. If a person outside the repository sets this value, it becomes a command. Move the value to env.`,
    };
    return [issue];
  });
  for (const place of places.filter((item) => hasRawExpression(item.script))) {
    issues.push({
      level: "error",
      code: "raw-expression",
      at: place.at,
      message: "This text has ${{ that no reader read. The export writes it as an expression that the check did not see. Correct the expression.",
    });
  }
  return issues;
}

const RESERVED = /^(GITHUB_|RUNNER_|ACTIONS_|CI$|HOME$|PATH$|[0-9])/;

/** This function gives the name of a variable for a reference: its last two keys, in upper case, not taken and not reserved. */
function variableName(path: readonly unknown[], taken: ReadonlySet<string>): string {
  const keys = path.slice(2).filter((key): key is string => typeof key === "string" && key !== "event" && key !== "outputs");
  let base = (keys.slice(-2).join("_") || "VALUE").toUpperCase().replace(/[^A-Z0-9_]/g, "_");
  if (RESERVED.test(base)) base = `V_${base}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}_${String(n)}`)) return `${base}_${String(n)}`;
}

const keysAt = (doc: unknown, at: readonly Key[]): string[] => {
  const value = getIn(doc, at);
  return isRecord(value) ? Object.keys(value) : [];
};

/**
 * This function moves each unsafe value of a script to `env` of its step. The script then reads the variable, and
 * the shell does not read the value as code. The same value gets one variable. A new name is not a name of `env` of
 * the job or of the workflow, thus the move hides no value.
 *
 * @param doc - The workflow document.
 * @param at - The JSON path of the script, as the problem of `scriptInjections` gives it.
 * @returns The new document, or the reason of a refusal.
 */
export function moveToEnv(doc: unknown, at: readonly Key[]): EditResult {
  const place = scriptPlaces(doc).find((item) => samePath(item.at, at));
  if (place === undefined) return { ok: false, why: "This path is not a script of a step." };
  const language = place.language;
  if (typeof language !== "string") return { ok: false, why: language.why };
  const stepAt = at.slice(0, at.indexOf("steps") + 2);
  const envAt = [...stepAt, "value", "env"];
  const env: Rec = { ...(isRecord(getIn(doc, envAt)) ? (getIn(doc, envAt) as Rec) : {}) };
  const byDoc = new Map<string, string>();
  for (const [name, value] of Object.entries(env)) byDoc.set(JSON.stringify(value), name);
  const taken = new Set([...Object.keys(env), ...keysAt(doc, [...at.slice(0, 4), "env"]), ...keysAt(doc, ["value", "env"])]);
  let before = "";
  let refused: string | undefined;
  const replace = (part: unknown): unknown => {
    const refs = unsafeRefs(part);
    if (refs.length === 0) {
      before += "\u0000";
      return part;
    }
    const quote = openQuote(language, before);
    const key = JSON.stringify(part);
    const name = byDoc.get(key) ?? variableName(refs[0] as unknown[], taken);
    const code = typeof quote === "string" ? readAt(language, quote, name) : undefined;
    if (code === undefined) {
      refused ??= typeof quote === "string" ? "The value is in a quote that does not read variables. Close the quote around the value first." : quote.why;
      return part;
    }
    if (!byDoc.has(key)) {
      taken.add(name);
      byDoc.set(key, name);
      env[name] = part;
    }
    before += "\u0000";
    return code;
  };
  const script = place.script;
  let next: unknown;
  if (isRecord(script) && (script as Rec)["type"] === "template" && Array.isArray((script as Rec)["value"])) {
    const parts = ((script as Rec)["value"] as unknown[]).map((part) => {
      if (typeof part !== "string") return replace(part);
      before += part;
      return part;
    });
    next = parts.every((part) => typeof part === "string") ? parts.join("") : { type: "template", value: parts };
  } else next = replace(script);
  if (refused !== undefined) return { ok: false, why: refused };
  if (next === script) return { ok: true, doc };
  return { ok: true, doc: setIn(setIn(doc, at, next), envAt, env) };
}
