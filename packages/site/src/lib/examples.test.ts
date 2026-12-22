import { describe, expect, it } from "vitest";
import { ask, fromJson } from "@mark1russell7/coeval";
import { LADDER_EXAMPLES, LADDER_WORLD, VERBS, ladderExample } from "./examples.ts";

/** This function gives the rung and the evaluator that answer a verb, or the reason of no answer. */
function answerOf(id: string, verb: string): string {
  const { doc, container } = ladderExample(id);
  const answer = ask(LADDER_WORLD, fromJson(doc) ?? {}, verb, container === undefined ? {} : { declaredType: container.kind });
  return answer.rung === undefined ? String(answer.error) : `${answer.rung} ${String(answer.evaluator)}`;
}

describe("the documents of the ladder diagram", () => {
  it("get their answer for each verb from the rung that the page describes", () => {
    const found = Object.fromEntries(LADDER_EXAMPLES.map((item) => [item.id, VERBS.map((verb) => answerOf(item.id, verb))]));
    expect(found).toEqual({
      // The verbs, in this order: view, eval, check, run.
      rule: ["kind rule.view", "kind rule.eval", "default schema.check", "no-answer"],
      card: ["kind card.view", "no-answer", "kind card.check", "no-answer"],
      sequence: ["default json.view", "no-answer", "kind sequence.check", "kind sequence.run"],
      plain: ["default json.view", "no-answer", "default schema.check", "no-answer"],
      typo: ["unknown-kind", "unknown-kind", "unknown-kind", "unknown-kind"],
    });
  });

  it("gives the first document for an unknown ID", () => {
    expect(ladderExample("nothing").id).toBe("rule");
    expect(ladderExample("typo").label).toBe("A typo");
  });
});
