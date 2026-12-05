import { defineConfig } from "tsdown";

// The build of the package for npm in build/. The workspace uses the source.
// vite.builder.config.ts builds the module of the entry /builder first, and it empties the folder. Thus no part of this build empties it.
// The first part is the main entry: one ES module and its declarations. The second part gives only the declarations of the entry /builder.
export default defineConfig([
  {
    entry: ["src/index.ts"],
    outDir: "build",
    format: "esm",
    platform: "neutral",
    sourcemap: true,
    clean: false,
    publint: true,
  },
  {
    entry: { builder: "src/builder/index.tsx" },
    outDir: "build",
    format: "esm",
    platform: "browser",
    clean: false,
    dts: { dtsOnly: true },
  },
]);
