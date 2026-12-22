import { defineConfig } from "tsdown";

// The build of the package for npm. It puts the code of the kernel and of the GitHub add-on into build/, so the package has
// no dependencies (D321). The empty `onlyBundle` fails the build when a package of node_modules gets into the output.
const SOURCES = ["@mark1russell7/coeval", "@mark1russell7/workflow-github"];

export default defineConfig({
  entry: ["src/index.ts", "src/github.ts"],
  outDir: "build",
  format: "esm",
  platform: "neutral",
  sourcemap: true,
  publint: true,
  deps: { alwaysBundle: SOURCES, onlyBundle: [] },
});
