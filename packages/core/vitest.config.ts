import { defineConfig } from "vitest/config";
import { RuleReporter } from "./vitest.rules.ts";
import { ShareReporter } from "./vitest.share.ts";

export default defineConfig({
  test: {
    // A test with no assertion fails, thus a test that passed also asserted (D312).
    expect: { requireAssertions: true },
    include: ["src/**/*.{test,spec}.{ts,tsx}", "bench/**/*.test.ts"],
    // The reporters of the default config, the share of the timeout of each test in CI (K207, D96), and the gate of
    // the rules (D312).
    reporters: ["default", ...(process.env["GITHUB_ACTIONS"] === "true" ? ["github-actions"] : []), new ShareReporter(), new RuleReporter()],
  },
});
