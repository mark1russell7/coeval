/**
 * The probe of a page of the guide. The site check of the Pages workflow starts it in a browser at each width, before the
 * deploy. A failed check stops the deploy. The site check also fails a page with an error in its console.
 *
 * The probe starts each figure of the page, and it selects each button of the figure one time. After each step the
 * figure is there, and its text has no value that a program forgot to write. The probe also examines the keyboard and
 * the names of the controls. `axe-probe.ts` runs after it, with the rules of accessibility and the contrast of the colors.
 *
 * `write-probes.ts` removes the types and the `export` line, and the site check starts the result as the body of an async
 * function. `guide-probe.test.tsx` does the same on a test page.
 */

// The site check gives these helpers to the probe.
declare const check: (name: string, ok: unknown, detail?: unknown) => boolean;
declare const until: <T>(fn: () => T | Promise<T>, ms?: number) => Promise<T>;
declare const wait: (ms: number) => Promise<void>;
declare const $$: (selector: string) => Element[];

const FOCUS = 'a[href], button, input, select, textarea, summary, [tabindex="0"]';
const CONTROLS = 'button, input, select, textarea, [role="button"], [role="tree"], [role="treeitem"], [role="region"]';

/** This function gives the start of the HTML of an element, for the detail of a check. */
const short = (element: Element | undefined): string => element?.outerHTML.slice(0, 160) ?? "";

/** This function gives the text of a card of a tree, without the text of its parts. */
const cardText = (card: Element): string => {
  const own = card.cloneNode(true) as Element;
  for (const parts of own.querySelectorAll('[role="group"]')) parts.remove();
  return own.textContent;
};

/** This function gives the name of a control, as a screen reader finds it. */
const nameOf = (control: Element): string =>
  [
    control.getAttribute("aria-label"),
    ...(control.getAttribute("aria-labelledby") ?? "").split(" ").map((id) => (id === "" ? "" : document.getElementById(id)?.textContent)),
    control.closest("label")?.textContent,
    control.id === "" ? "" : document.querySelector(`label[for="${CSS.escape(control.id)}"]`)?.textContent,
    control.matches('button, [role="button"]') ? control.textContent : control.matches('[role="treeitem"]') ? cardText(control) : "",
  ]
    .join(" ")
    .trim();

/** This function tells if an element scrolls sideways and no key can scroll it. */
const isTrap = (element: Element): boolean => {
  if (element.scrollWidth <= element.clientWidth + 1 || element.closest('[aria-hidden="true"]') !== null) return false;
  const overflow = getComputedStyle(element).overflowX;
  return (overflow === "auto" || overflow === "scroll") && !element.matches(FOCUS) && element.querySelector(FOCUS) === null;
};

const islands = $$("astro-island");
for (const [index, island] of islands.entries()) {
  island.scrollIntoView();
  // The page removes the attribute `ssr` when the figure starts.
  const started = await until(() => !island.hasAttribute("ssr"), 5000);
  const label = island.querySelector("figure[aria-label]")?.getAttribute("aria-label") ?? `figure ${String(index + 1)}`;
  if (!check(`${label}: it starts`, started, short(island))) continue;

  /** This function gives the fault that the figure shows, or an empty text. */
  const fault = (): string => {
    if (island.querySelector("figure") === null) return "the figure is not there";
    if (island.querySelector(".cv-stopped") !== null) return "the figure stopped after an error";
    return /\bundefined\b|\bNaN\b|\[object Object\]/.exec(island.querySelector("figure")?.textContent ?? "")?.[0] ?? "";
  };

  let bad = fault();
  let pressed = 0;
  // A button can add buttons and remove them. The loop reads the list again, and the count stops an endless list.
  const done = new Set<Element>();
  while (bad === "" && pressed < 80) {
    const next = [...island.querySelectorAll("button")].find((button) => !done.has(button) && !button.disabled);
    if (next === undefined) break;
    done.add(next);
    const text = nameOf(next);
    next.click();
    await wait(20);
    pressed += 1;
    const now = fault();
    if (now !== "") bad = `${now}, after the button ${text}`;
  }
  check(`${label}: each of its buttons works`, bad === "", bad);

  const unnamed = [...island.querySelectorAll(CONTROLS)].filter((control) => nameOf(control) === "");
  check(`${label}: each control has a name`, unnamed.length === 0, short(unnamed[0]));
  const nested = [...island.querySelectorAll('button button, button [tabindex], [role="button"] button, [role="button"] [role="button"]')];
  check(`${label}: no control is in a button`, nested.length === 0, short(nested[0]));
  const traps = [...island.querySelectorAll("*")].filter(isTrap);
  check(`${label}: the keyboard can scroll each box`, traps.length === 0, short(traps[0]));
}
check("the probe examined each figure of the page", islands.length > 0 || $$("figure").length === 0, islands.length);

export {};
