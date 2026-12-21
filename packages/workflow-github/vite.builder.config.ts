import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** The style sheet of the builder. The module holds its text, and the package also gives it as the file `builder.css`. */
const SHEET = new URL("./src/builder/builder.css", import.meta.url);

/** This plugin writes the sheet to the build as `builder.css`, with no change, for a host that links the file. */
function sheetFile(): Plugin {
  return {
    name: "builder-sheet",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "builder.css", source: readFileSync(SHEET, "utf8") });
    },
  };
}

/**
 * The build of the entry /builder: one ES module for a host page that mounts it. The module holds React and each
 * package that the builder uses, so it has no import. This build empties the folder. `vite.catalog.config.ts` and `tsdown` then add the other files.
 */
export default defineConfig({
  plugins: [react(), sheetFile()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "build",
    emptyOutDir: true,
    sourcemap: false,
    minify: true,
    rolldownOptions: { output: { minify: true } },
    lib: { entry: "src/builder/index.tsx", formats: ["es"], fileName: () => "builder.js" },
  },
});
