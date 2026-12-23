/** The probes that the site check runs. Each one is the text of `axe-core`, the probe of the page and the accessibility probe. */
import { probeScript } from "@mark1russell7/site-pages";

/**
 * The probes by the name of their file, with the file of the page probe in `src/`. A page with no probe of its own gets the
 * accessibility probe only.
 */
export const PROBES: Readonly<Record<string, string | undefined>> = { guide: "guide-probe.ts", playground: "check-probe.ts", page: undefined };

/** The folder of the built probes, from the root of the repository. The build writes it, and git does not keep it. */
export const PROBE_FOLDER = "packages/site/build/probes";

/**
 * This function gives the text of one built probe. Each part is a block, thus two parts can declare the same name.
 *
 * @param axe - the text of `axe-core`: it sets `window.axe`
 * @param parts - the TypeScript text of each probe, in the order of the run
 */
export function joinProbes(axe: string, parts: readonly string[]): string {
  const blocks = parts.map((part) => {
    const code = probeScript(part);
    if (/^import\s/m.test(code)) throw new Error("a probe has no import at run time: the site check starts it as the body of a function");
    return `{\n${code}\n}`;
  });
  return [axe, ...blocks].join("\n;\n");
}
