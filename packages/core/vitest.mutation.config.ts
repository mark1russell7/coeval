import { configDefaults, defineConfig } from "vitest/config";

/**
 * The Vitest config of the mutation lane (`mutation.json` at the root, D276). Stryker starts the tests in a copy of this
 * folder, and it changes the text of each source file that it mutates. The lane does not start the tests that read the
 * source as text or that read files outside this folder. The field `notRead` of the lane gives the reason of each one.
 * It has no reporter of the rules, because a mutant starts only some of the tests.
 */
export default defineConfig({
  test: {
    expect: { requireAssertions: true },
    include: ["src/**/*.test.ts", "bench/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "src/invariants.test.ts", "src/semantics.test.ts"],
  },
});
