import { defineConfig } from "tsdown";

// The build of the package for npm in build/. The workspace uses the source.
// vite.builder.config.ts builds the module of the entry /builder first, and it empties the folder. Thus no part of this build empties it.
// The first part is the main entry and two entries of plain data with no React: the records of /catalog, and /starters: ES modules and their declarations.
// The second and the third part give only the declarations of the entries /builder and /catalog. vite.catalog.config.ts builds the module of /catalog.
export default defineConfig([
  {
    entry: { index: "src/index.ts", "catalog-records": "src/catalog/records.ts", starters: "src/starters.ts" },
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
    // The types of React stay out of the bundle: rolldown finds no named export in the CommonJS form of @types/react.
    deps: { dts: { neverBundle: ["react"] } },
    dts: { dtsOnly: true },
  },
  {
    // A part of its own, so the declarations of /catalog and of /builder share no chunk, and the declarations of /builder stay in builder.d.ts.
    entry: { catalog: "src/catalog/index.tsx" },
    outDir: "build",
    format: "esm",
    platform: "browser",
    clean: false,
    // The types of React stay out of the bundle: rolldown finds no named export in the CommonJS form of @types/react.
    deps: { dts: { neverBundle: ["react"] } },
    dts: { dtsOnly: true },
  },
]);
