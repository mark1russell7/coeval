import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The build of the builder as one module and one style sheet, for a host page that mounts it. The module holds
 * React, so the host needs no other script.
 */
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "dist-builder",
    emptyOutDir: true,
    cssCodeSplit: false,
    sourcemap: false,
    minify: true,
    rolldownOptions: { output: { minify: true } },
    lib: { entry: "src/builder-entry.tsx", formats: ["es"], fileName: () => "builder.js", cssFileName: "builder" },
  },
});
