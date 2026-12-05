import { describe, expect, test } from "vitest";
import { nameOf, savedId, secretValuesIn } from "./store.ts";

describe("the store of saved workflows", () => {
  test("a document with the name of a secret passes, and a value of a secret is found", () => {
    const named = { type: "workflow", value: { env: { TOKEN: { type: "ref", value: ["secrets", "NPM_TOKEN"] } } } };
    expect(secretValuesIn(named)).toEqual([]);
    const token = `ghp_${"a".repeat(36)}`;
    const leaked = { type: "workflow", value: { jobs: { main: { steps: [{ with: { token } }] } } } };
    expect(secretValuesIn(leaked)).toEqual([{ at: "/value/jobs/main/steps/0/with/token", kind: "a GitHub token" }]);
    expect(secretValuesIn({ key: "-----BEGIN OPENSSH PRIVATE KEY-----\nabc" })[0]?.kind).toBe("a private key");
  });

  test("an id comes from the name and the time, and a document with no name gets a default name", () => {
    expect(savedId("Deploy the site!", new Date(0))).toBe("deploy-the-site-0");
    expect(savedId("***", new Date(0))).toBe("workflow-0");
    expect(savedId("--a--b--", new Date(0))).toBe("a-b-0");
    expect(savedId(`a${"-".repeat(100_000)}!`, new Date(0))).toBe("a-0");
    expect(nameOf({ value: { name: "  Nightly  " } })).toBe("Nightly");
    expect(nameOf({ value: {} })).toBe("My workflow");
  });
});
