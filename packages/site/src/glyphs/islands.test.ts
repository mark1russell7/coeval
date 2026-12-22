import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isIsland } from "./Island.tsx";

const DOCS = new URL("../content/docs/", import.meta.url);

/** Each component that a page starts in the browser, with the file of its import. */
function startedByPages(): readonly { readonly page: string; readonly name: string; readonly file: string | undefined }[] {
  return readdirSync(DOCS, { recursive: true, encoding: "utf8" })
    .filter((page) => page.endsWith(".mdx"))
    .flatMap((page) => {
      const text = readFileSync(new URL(page, DOCS), "utf8");
      return [...text.matchAll(/<([A-Z]\w*)(?=[^<>]*(?:=>[^<>]*)*\sclient:)/g)].map(([, name = ""]) => ({
        page,
        name,
        file: new RegExp(`^import ${name} from "(?:\\.\\./)+([^"]+)";`, "m").exec(text)?.[1],
      }));
    });
}

describe("the components that a page starts in the browser", () => {
  it("are islands, thus an error in one does not leave an empty page", async () => {
    const started = startedByPages();
    const count = readdirSync(DOCS, { recursive: true, encoding: "utf8" })
      .filter((page) => page.endsWith(".mdx"))
      .reduce((sum, page) => sum + (readFileSync(new URL(page, DOCS), "utf8").match(/\sclient:(?:load|visible|idle|only)/g)?.length ?? 0), 0);
    expect(started).toHaveLength(count);
    for (const { page, name, file } of started) {
      expect(file, `${page}: the import of ${name}`).toBeDefined();
      const module = (await import(/* @vite-ignore */ new URL(`../${file ?? ""}`, import.meta.url).href)) as { readonly default: unknown };
      expect({ page, name, island: isIsland(module.default) }).toEqual({ page, name, island: true });
    }
  });
});
