/** The roles of the controls that get their name from their text. */
const NAMED_BY_TEXT = 'button, a[href], summary, [role="button"], [role="link"], [role="tab"], [role="treeitem"], [role="option"], [role="menuitem"]';

/** This function gives the words of a text, as the rule `label-content-name-mismatch` of `axe-core` compares them. */
const words = (text: string): string => ` ${text.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, " ").trim()} `;

/**
 * This function gives each control with a name that does not hold the text of the control. A voice command says the text on
 * the screen, thus it does not find such a control. `axe-core` has a rule for this fault, and the rule needs a layout.
 * This function needs none, thus a test in a DOM with no browser can find the fault.
 *
 * @param box - The element that holds the controls.
 * @returns A line for each fault: the name and the text.
 */
export function labelFaults(box: Element): readonly string[] {
  return [...box.querySelectorAll(NAMED_BY_TEXT)].flatMap((control) => {
    const label = control.getAttribute("aria-label");
    const text = words(control.textContent);
    return label === null || text.trim() === "" || words(label).includes(text) ? [] : [`${label} | ${control.textContent}`];
  });
}
