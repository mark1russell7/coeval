// The site of coeval: the ideas, each with a live diagram. GitHub Pages serves it at /coeval/.
import react from "@astrojs/react";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";

const base = process.env["SITE_BASE"] ?? "/coeval";

export default defineConfig({
  site: "https://mark1russell7.github.io",
  base,
  trailingSlash: "ignore",
  integrations: [
    starlight({
      title: "coeval",
      description:
        "coeval: a base for declarative languages. A document gets its meaning from a question. Its kind names the evaluator, and a ladder finds it.",
      logo: { src: "./src/assets/mark.svg", replacesTitle: false },
      favicon: "/favicon.svg",
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/mark1russell7/coeval" }],
      editLink: { baseUrl: "https://github.com/mark1russell7/coeval/edit/main/packages/site/" },
      customCss: [
        "@fontsource-variable/atkinson-hyperlegible-next",
        "@fontsource-variable/atkinson-hyperlegible-mono",
        "@mark1russell7/site-pages/scroll-cue.css",
        "./src/styles/tokens.css",
        "./src/styles/theme.css",
        "./src/styles/diagrams.css",
        "./src/styles/glyphs.css",
      ],
      // A long line of code wraps, thus a code block does not go out of view on a phone.
      expressiveCode: { defaultProps: { wrap: true } },
      components: { Hero: "./src/components/Hero.astro" },
      sidebar: [
        { label: "Start", items: [{ label: "Home", link: "/" }, "start/model"] },
        {
          label: "Learn, one glyph at a time",
          items: [
            "learn/documents",
            "learn/syntax",
            "learn/kinds",
            "learn/ladder",
            "learn/evaluation",
            "learn/names",
            "learn/choices",
            "learn/effects",
            "learn/replay",
            "learn/versions",
            "learn/conformance",
            "learn/context",
            "learn/paths",
            "learn/direction",
            "learn/derive-and-run",
            "learn/schedules",
            "learn/shapes",
          ],
        },
        { label: "Build", items: ["composition", "playground", "workflows"] },
        {
          label: "Design",
          items: [
            "design/decisions",
            "design/research",
            "design/lineage",
            { label: "Roadmap", link: "https://github.com/mark1russell7/coeval/blob/main/docs/ROADMAP.md" },
          ],
        },
        { label: "Project", items: [{ label: "Status", link: "https://mark1russell7.github.io/coeval/status/" }, { label: "Releases", link: "https://mark1russell7.github.io/coeval/releases/" }] },
      ],
    }),
    react(),
  ],
});
