/**
 * The accessibility probe of a page of this site. It runs each rule of `axe-core`, with the contrast of the colors, one
 * time in the light theme and one time in the dark theme. The site check runs it at each width. A failed check stops the
 * deploy.
 *
 * `write-probes.ts` puts the text of `axe-core` before this file, and it puts the probe of the page between the two. Thus
 * the rules examine the page after the reader selected each button. `axe-probe.test.tsx` does the same on a test page.
 */
import type { AxeResults, NodeResult, Result } from "axe-core";

// The site check gives these helpers to the probe, and the text of `axe-core` gives `axe`.
declare const check: (name: string, ok: unknown, detail?: unknown) => boolean;
declare const wait: (ms: number) => Promise<void>;
declare const axe: { readonly run: (root: Document) => Promise<AxeResults> };

/** The rules that a page always has a text for. A page with no result of them was not examined. */
const NECESSARY = ["color-contrast", "document-title", "html-has-lang"];

/** This function tells if a rule stopped after an error of its own. Such a rule examined nothing. */
const stopped = (result: Result): boolean => result.nodes.some((node) => [...node.any, ...node.all, ...node.none].some((one) => one.id === "error-occurred"));

/** This function gives the place of an element, the start of its HTML and what is wrong with it. */
const place = (node: NodeResult): string =>
  `${node.target.join(" ")} ${node.html.slice(0, 160)} (${[...node.any, ...node.all, ...node.none].map((one) => one.message).join(" ")})`;

const page = document.documentElement;
const before = page.getAttribute("data-theme");
// A color that moves to its new value has no fixed contrast.
const still = document.createElement("style");
still.textContent = "*, *::before, *::after { transition: none !important; }";
document.head.append(still);

for (const theme of ["light", "dark"]) {
  page.setAttribute("data-theme", theme);
  // The longest animation of the figures takes 220 ms.
  await wait(400);
  const results = await axe.run(document);
  for (const fault of results.violations) {
    check(`accessibility, ${theme}: ${fault.id}`, false, `${fault.help}, ${String(fault.nodes.length)} times: ${fault.nodes.slice(0, 6).map(place).join(" | ")}`);
  }
  check(`accessibility, ${theme}: the page obeys each rule`, results.violations.length === 0, results.violations.map((fault) => fault.id).join(", "));
  const examined = new Set([...results.passes, ...results.violations, ...results.incomplete].map((result) => result.id));
  const lost = [...NECESSARY.filter((id) => !examined.has(id)), ...results.incomplete.filter(stopped).map((result) => result.id)];
  check(`accessibility, ${theme}: each rule runs to its end`, lost.length === 0, lost.join(", "));
}

still.remove();
if (before === null) page.removeAttribute("data-theme");
else page.setAttribute("data-theme", before);

export {};
