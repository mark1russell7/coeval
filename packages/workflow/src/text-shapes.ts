/**
 * The shapes of a value that a person types as a text (D406). A form of a workflow has a text control for each field. A
 * shape reads the text of the control into the value of the document, or it gives the reason of a refusal.
 *
 * - An empty text takes the field out. An empty list of a record with free names stays an empty list.
 * - The core has the shapes of the plain values. A host adds the shapes of its own texts, for example the text of an
 *   expression, through `OperationContext`.
 */
import { err, ok, type Result } from "@mark1russell7/optional";

/** The place of a typed text: the document before the change, and the value of the place. */
export interface TextPlace {
  readonly doc: unknown;
  /** The value of the place before the change, or `undefined` for a new field. */
  readonly now: unknown;
  /** The place is an entry of a record where a person gives the names, for example a variable. */
  readonly entry: boolean;
}

/** The read of a typed text: its value, or the reason of the refusal for a person. The value `undefined` takes the field out. */
export type TextRead = (text: string, place: TextPlace) => Result<unknown, string>;

/** The shapes of typed texts, by their name. */
export type TextShapes = Readonly<Record<string, TextRead>>;

/** A decimal number as a person types it. `Number` also reads `0x10` and `0b11`, and then the value is not the typed text. */
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu;
const isDecimal = (text: string): boolean => DECIMAL.test(text.trim()) && Number.isFinite(Number(text));

const NONE: Result<unknown, string> = ok(undefined);
const isEmpty = (text: string): boolean => text.trim() === "";
const keeps = (what: string): Result<unknown, string> => err(`This text is not ${what}, so the workflow keeps the last value.`);

/** This function reads a text as JSON. A number that is too large for JSON is an error, because no file can hold it. */
function jsonOf(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown) => {
    if (typeof value === "number" && !Number.isFinite(value)) throw new RangeError("The number is too large.");
    return value;
  });
}

/** This function reads one item of a list. A number, `true` and `false` keep their type, and each other item is a text. */
function itemOf(text: string): unknown {
  try {
    const value = jsonOf(text);
    return typeof value === "number" || typeof value === "boolean" ? value : text;
  } catch {
    return text;
  }
}

/**
 * The shapes of the core:
 *
 * - `text`: the text itself.
 * - `number`: a finite number in the decimal form.
 * - `boolean`: the text `true` or `false`.
 * - `list`: plain values with a comma between two values.
 * - `json`: a value as JSON.
 */
export const TEXT_SHAPES: Readonly<Record<"text" | "number" | "boolean" | "list" | "json", TextRead>> = {
  text: (text) => (isEmpty(text) ? NONE : ok(text)),
  number: (text) => (isEmpty(text) ? NONE : isDecimal(text) ? ok(Number(text)) : keeps("a number")),
  boolean: (text) => (isEmpty(text) ? NONE : text === "true" || text === "false" ? ok(text === "true") : keeps("true or false")),
  list: (text, { entry }) => {
    if (isEmpty(text) && !entry) return NONE;
    return ok(text.split(",").map((part) => part.trim()).filter((part) => part !== "").map(itemOf));
  },
  json: (text) => {
    if (isEmpty(text)) return NONE;
    try {
      return ok(jsonOf(text));
    } catch {
      return keeps("JSON yet");
    }
  },
};

/**
 * This function reads a typed text by the name of its shape. A shape of the host comes before a shape of the core with the
 * same name.
 *
 * @param shape - The name of the shape.
 * @param text - The text that a person typed.
 * @param place - The place of the text in the document.
 * @param shapes - The shapes of the host.
 * @returns The value, or the reason of the refusal.
 */
export function readTextShape(shape: string, text: string, place: TextPlace, shapes: TextShapes = {}): Result<unknown, string> {
  const tables: readonly TextShapes[] = [shapes, TEXT_SHAPES];
  const read = tables.find((one) => Object.hasOwn(one, shape))?.[shape];
  return read === undefined ? err(`No shape has the name ${shape}.`) : read(text, place);
}
