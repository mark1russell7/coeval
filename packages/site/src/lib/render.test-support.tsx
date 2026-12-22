import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished } from "vitest";

/** A component on a test page, with the actions of a reader. */
export interface Page {
  readonly box: HTMLElement;
  /** This function gives the first element of a selector. It throws when there is none. */
  readonly one: <E extends Element = HTMLElement>(selector: string) => E;
  readonly all: (selector: string) => readonly HTMLElement[];
  /** This function gives the button, the link or the label with this text. It throws when there is none. */
  readonly named: (text: string) => HTMLElement;
  readonly click: (target: Element) => void;
  readonly write: (target: Element, value: string) => void;
  readonly press: (target: Element, key: string) => void;
  /** This function renders another element in the place of the first one. */
  readonly render: (element: ReactElement) => void;
}

/**
 * This function renders a component on a test page, and it removes the component at the end of the test.
 *
 * @param element - The element.
 * @returns The page.
 */
export function render(element: ReactElement): Page {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() => root.render(element));
  onTestFinished(() => {
    act(() => root.unmount());
    box.remove();
  });
  const one = <E extends Element = HTMLElement>(selector: string): E => {
    const found = box.querySelector<E>(selector);
    if (found === null) throw new Error(`The page has no ${selector}.`);
    return found;
  };
  const all = (selector: string): readonly HTMLElement[] => [...box.querySelectorAll<HTMLElement>(selector)];
  return {
    box,
    one,
    all,
    named: (text) => {
      const found = all("button, a, label, summary").find((item) => item.textContent?.trim() === text);
      if (found === undefined) throw new Error(`The page has no control with the text ${text}.`);
      return found;
    },
    click: (target) => act(() => (target as HTMLElement).click()),
    write: (target, value) =>
      act(() => {
        const type = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement : target instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
        // React reads the value through the setter of the prototype.
        Object.getOwnPropertyDescriptor(type.prototype, "value")?.set?.call(target, value);
        target.dispatchEvent(new Event(target instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
      }),
    press: (target, key) => act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))),
    render: (next) => act(() => root.render(next)),
  };
}
