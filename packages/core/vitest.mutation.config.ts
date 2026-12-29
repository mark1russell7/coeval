import { configDefaults, defineConfig } from "vitest/config";

/**
 * The Vitest config of the mutation lane (`mutation.json` at the root, D312). Stryker starts the tests in a copy of this
 * folder, and it changes the text of each source file that it mutates. The lane does not start the tests that read the
 * source as text or that read files outside this folder. It also does not start a test of the size of the bytecode.
 * The field `notRead` of the lane gives the reason of each one. The usual test run starts each of these tests.
 * It has no reporter of the rules, because a mutant starts only some of the tests.
 */
export default defineConfig({
  test: {
    expect: { requireAssertions: true },
    include: ["src/**/*.test.ts", "bench/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "bench/inline.test.ts", "bench/ladder.test.ts", "src/invariants.test.ts", "src/property-awaits.test.ts", "src/semantics.test.ts"],
  },
});
