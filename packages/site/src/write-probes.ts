/**
 * This script writes the probes of the site check, with the text of `axe-core` in each one. The build starts it after
 * `astro build`. The files are not in the folder of the site, thus the deploy does not have them.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { joinProbes, PROBE_FOLDER, PROBES } from "./lib/probes.ts";

const source = (file: string): string => readFileSync(new URL(file, import.meta.url), "utf8");
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const folder = new URL(`../../../${PROBE_FOLDER}/`, import.meta.url);

mkdirSync(folder, { recursive: true });
for (const [name, file] of Object.entries(PROBES)) {
  writeFileSync(new URL(`${name}.js`, folder), joinProbes(axe, [...(file === undefined ? [] : [source(file)]), source("axe-probe.ts")]));
}
process.stdout.write(`probes: wrote ${Object.keys(PROBES).join(", ")} into ${fileURLToPath(folder)}\n`);
