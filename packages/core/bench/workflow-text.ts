import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** The patch of the workflow files that waits for a person with the right to change them. It goes away when the patch is in. */
const PATCH = join(ROOT, "notes", "workflow-changes.patch");
const WORKFLOWS = join(ROOT, ".github", "workflows");

/**
 * This function gives the text of a file after the hunks of its patch. A hunk that the file already has changes nothing.
 *
 * @param text - The text of the file.
 * @param patch - The patch of one or more files, in the format of `git diff`.
 * @param path - The path of the file in the patch.
 * @returns The text with each hunk of that file.
 * @throws {Error} A hunk fits neither the old text nor the new text.
 */
export function patched(text: string, patch: string, path: string): string {
  const own = patch.split(/^diff --git /m).find((part) => part.startsWith(`a/${path} b/${path}\n`));
  const hunks = own?.split(/^@@ .*\n/m).slice(1) ?? [];
  return hunks.reduce((now, hunk) => {
    const lines = hunk.replace(/\n$/, "").split("\n");
    const side = (other: string): string => lines.filter((line) => !line.startsWith(other)).map((line) => `${line.slice(1)}\n`).join("");
    const [before, after] = [side("+"), side("-")];
    if (now.includes(after)) return now;
    if (!now.includes(before)) throw new Error(`A hunk of the patch does not fit ${path}.`);
    return now.replace(before, () => after);
  }, text);
}

/** This function gives the text of a workflow of this repository as CI starts it, with no patch. */
export function workflowInCi(name: string): string {
  return readFileSync(join(WORKFLOWS, name), "utf8");
}

/** This function gives the text of a workflow of this repository, with the patch that waits under `notes/`. */
export function workflowText(name: string): string {
  const text = workflowInCi(name);
  return existsSync(PATCH) ? patched(text, readFileSync(PATCH, "utf8"), `.github/workflows/${name}`) : text;
}
