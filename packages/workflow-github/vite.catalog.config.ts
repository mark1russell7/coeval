import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The build of the entry /catalog: one ES module for a host of components. The component records name it as `/shared/workflow-github/catalog.js`.
 * The module holds React and each package that the mounts use, so it has no import. It has the same style sheet as the module of /builder, inside the code.
 * The build of /builder empties the folder first, so this build keeps the folder.
 */
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "build",
    emptyOutDir: false,
    sourcemap: false,
    minify: true,
    rolldownOptions: { output: { minify: true } },
    lib: { entry: "src/catalog/index.tsx", formats: ["es"], fileName: () => "catalog.js" },
  },
});
