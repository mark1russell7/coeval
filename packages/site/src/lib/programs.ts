import type { Json } from "@mark1russell7/coeval";

/** A document of the examples, with a label for a picker. */
export interface Program {
  readonly id: string;
  readonly label: string;
  readonly doc: Json;
  readonly names?: Readonly<Record<string, Json>>;
  readonly caps?: readonly string[];
}

/** Two plus three times four. The bare numbers get their type from the lists of add and multiply. */
export const ADD: Json = { type: "add", value: [2, { type: "multiply", value: [3, 4] }] };

/** Three steps with names. The second step reads the first step, and the third step logs the second. */
export const NAMES: Json = {
  type: "seq",
  value: [
    { type: "add", value: [1, 2], name: "a" },
    { type: "multiply", value: [{ type: "ref", value: ["names", "a"] }, 10], name: "b" },
    { type: "log", value: [{ type: "ref", value: ["names", "b"] }] },
  ],
};

/** A condition. Only the selected branch is evaluated, thus the log of the other branch does not happen. */
export const CHOICE: Json = {
  type: "if",
  value: {
    test: { type: "greater", value: [{ type: "ref", value: ["names", "size"] }, 10] },
    then: { type: "text", value: "big" },
    else: { type: "log", value: ["small"] },
  },
};

/** Three effects in a sequence. They happen in the written order. */
export const EFFECTS: Json = {
  type: "seq",
  value: [
    { type: "log", value: ["start"] },
    { type: "write", value: { key: "total", value: { type: "add", value: [2, 3] } }, name: "total" },
    { type: "log", value: [{ type: "ref", value: ["names", "total"] }] },
  ],
};

/** An effect inside pure. pure gives its part no capability, thus the log fails with #CAP!. */
export const PURE: Json = { type: "pure", value: [{ type: "log", value: ["hello"] }] };

/** A reference to a name that the context does not have. */
export const MISSING: Json = { type: "add", value: [{ type: "ref", value: ["names", "price"] }, 2] };

/** The documents of the page Documents: one value of each kind of data, each in its own envelope. */
export const VALUES = {
  number: { type: "number", value: 42 },
  text: { type: "text", value: "Notes" },
  bool: { type: "bool", value: true },
  list: { type: "list", value: [{ type: "number", value: 1 }, { type: "number", value: 2 }] },
} as const satisfies Readonly<Record<string, Json>>;

/** A sum of two bare numbers and one number with its own envelope. The list of `add` declares the type of the bare numbers. */
export const DECLARED: Json = { type: "add", value: [2, 3, { type: "number", value: 4 }] };

/** A reference to the name of a later step. The name does not exist when the first step starts. */
export const LATER: Json = {
  type: "seq",
  value: [
    { type: "ref", value: ["names", "later"] },
    { type: "number", value: 1, name: "later" },
  ],
};

/** A tree of nodes. A box reads the width of its parent, and the inner box reads the nearest panel. */
export const TREE: Json = {
  type: "panel",
  value: {
    width: 300,
    children: {
      type: "list",
      value: [
        {
          type: "box",
          value: {
            width: { type: "add", value: [{ type: "ref", value: ["self", "parent", "width"] }, -20] },
            children: {
              type: "list",
              value: [
                {
                  type: "box",
                  value: {
                    width: { type: "ref", value: ["self", "parent", { type: "nearest", value: { type: "panel" } }, "width"] },
                  },
                },
              ],
            },
          },
        },
      ],
    },
  },
};

/** A type that is a path: the alias math.product of the kind multiply. */
export const ALIAS: Json = { type: ["math", "product"], value: [6, 7] };

/** The programs of the playground, in the order of its menu. */
export const PROGRAMS: readonly Program[] = [
  { id: "add", label: "Arithmetic", doc: ADD },
  { id: "names", label: "Names", doc: NAMES },
  { id: "choice", label: "A choice", doc: CHOICE, names: { size: 12 } },
  { id: "effects", label: "Effects", doc: EFFECTS },
  { id: "pure", label: "No capability", doc: PURE },
  { id: "missing", label: "A missing name", doc: MISSING },
  { id: "tree", label: "A tree", doc: TREE },
  { id: "alias", label: "A type as a path", doc: ALIAS },
];

/** The result that a page states for a document: a value, or the code of an error. */
export type Stated = { readonly value: Json } | { readonly code: string };

/** A document of a guide page, with the result that the page states. */
export interface PageDocument {
  /** The page, as the name of its file in `learn`. */
  readonly page: string;
  /** The name of the constant of this file that holds the document. */
  readonly name: string;
  readonly doc: Json;
  readonly names?: Readonly<Record<string, Json>>;
  readonly result: Stated;
  /** A sentence of the page that states the result, or a part of the sentence. */
  readonly says: string;
  /** The effects that the evaluation causes, by the name of their kind. The default is no effect. */
  readonly effects?: readonly string[];
}

/** Each document that a guide page draws, with the result that the page states. A test evaluates each one. */
export const PAGE_DOCUMENTS: readonly PageDocument[] = [
  { page: "documents", name: "VALUES.number", doc: VALUES.number, result: { value: 42 }, says: "it does not change the value" },
  { page: "documents", name: "VALUES.text", doc: VALUES.text, result: { value: "Notes" }, says: "it does not change the value" },
  { page: "documents", name: "VALUES.bool", doc: VALUES.bool, result: { value: true }, says: "it does not change the value" },
  { page: "documents", name: "VALUES.list", doc: VALUES.list, result: { value: [1, 2] }, says: "it does not change the value" },
  { page: "documents", name: "DECLARED", doc: DECLARED, result: { value: 9 }, says: "The list of `add` gives them the type `number`." },
  { page: "evaluation", name: "ADD", doc: ADD, result: { value: 14 }, says: "The evaluation of 2 plus 3 times 4" },
  { page: "evaluation", name: "MISSING", doc: MISSING, result: { code: "#NAME?" }, says: "The context has no name price, thus the reference gives #NAME?." },
  { page: "names", name: "NAMES", doc: NAMES, result: { value: 30 }, says: "Step 3 reads b and logs it.", effects: ["log"] },
  { page: "names", name: "LATER", doc: LATER, result: { code: "#NAME?" }, says: "thus the result is #NAME?." },
  { page: "choices", name: "CHOICE", doc: CHOICE, names: { size: 12 }, result: { value: "big" }, says: "The test gives true. The evaluator of if evaluates then, and it does not evaluate else. No log happens." },
  { page: "choices", name: "CHOICE", doc: CHOICE, names: { size: 4 }, result: { value: "small" }, says: "The evaluator of if evaluates else, and the log happens.", effects: ["log"] },
  { page: "effects", name: "EFFECTS", doc: EFFECTS, result: { value: { key: "total", value: 5 } }, says: "The first log, the write and the last log happen in the written order.", effects: ["log", "write", "log"] },
  { page: "effects", name: "PURE", doc: PURE, result: { code: "#CAP!" }, says: "The log asks for its effect and gets #CAP!." },
];
