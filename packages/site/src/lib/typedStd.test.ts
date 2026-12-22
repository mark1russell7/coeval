import { describe, expect, it } from "vitest";
import { STD_CAPS, STD_EVALUATORS, evaluate, makeContext } from "@mark1russell7/coeval";
import { SITE_MACHINE } from "../glyphs/Explorer.tsx";
import { PROGRAMS } from "./programs.ts";
import { TYPED_EVALUATORS } from "./typedStd.ts";

describe("the evaluators of the site", () => {
  it("have the names of the standard evaluators, and a rule on six of them", () => {
    expect(Object.keys(TYPED_EVALUATORS).sort()).toEqual(Object.keys(STD_EVALUATORS).sort());
    const ruled = Object.keys(TYPED_EVALUATORS).filter((name) => TYPED_EVALUATORS[name] !== STD_EVALUATORS[name]);
    expect(ruled.sort()).toEqual(["data.bool", "data.number", "data.text", "math.add", "math.greater", "math.multiply"]);
    for (const name of ruled) expect(TYPED_EVALUATORS[name], name).toHaveProperty("type.synth");
  });

  it("give each document the result of the standard evaluators", () => {
    const plain = { ...SITE_MACHINE, evaluators: { ...SITE_MACHINE.evaluators, ...STD_EVALUATORS } };
    for (const { id, doc, names } of PROGRAMS) {
      const context = () => makeContext(names ?? {}, STD_CAPS);
      expect(evaluate(SITE_MACHINE, doc, context()).result, id).toEqual(evaluate(plain, doc, context()).result);
    }
  });
});
