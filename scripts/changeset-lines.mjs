// This script lints each changeset as Changesets writes it into a changelog. The changelog line starts with a commit
// hash, and the hash is one more word of the first sentence. A sentence of 25 words in a changeset is thus 26 words in
// the changelog of the versions pull request, and that pull request fails the linter.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { lintText, loadConfig } from "@mark1russell7/ste-lint";

const root = process.cwd();
const config = loadConfig({ cwd: root });
const folder = join(root, ".changeset");
let errors = 0;
for (const name of readdirSync(folder).filter((file) => file.endsWith(".md") && file !== "README.md")) {
  const text = readFileSync(join(folder, name), "utf8");
  const body = text.replace(/^---\n[\s\S]*?\n---\n/u, "").trim();
  if (body === "") continue;
  const [first = "", ...rest] = body.split("\n");
  const line = ["- 0123abc: " + first, ...rest.map((one) => (one === "" ? "" : "  " + one))].join("\n");
  const findings = lintText(`# Changelog\n\n## 0.0.0\n\n### Patch Changes\n\n${line}\n`, "CHANGELOG.md", config).filter((finding) => finding.severity === "error");
  errors += findings.length;
  for (const finding of findings) process.stdout.write(`.changeset/${name} (as a changelog line): ${finding.message} (${finding.ruleId})\n`);
}
if (errors > 0) {
  process.stderr.write(`${String(errors)} error(s) in the changesets as changelog lines.\n`);
  process.exitCode = 1;
}
