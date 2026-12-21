/**
 * The default colors of a mounted component. The style sheet of the builder has no palette: the host page gives each color.
 * A mount sets a color from this table only when the host gives none, so the host keeps control of its own theme.
 * The values are the light and the dark tokens of the site of the family.
 */

/** The theme of a mounted component. */
export type Theme = "light" | "dark";

/** The default value of each color, by theme. */
export const PALETTE: Readonly<Record<Theme, Readonly<Record<string, string>>>> = {
  light: {
    "--color-surface": "#ffffff",
    "--color-surface-sunken": "#eef1f6",
    "--color-ink": "#151c2e",
    "--color-ink-secondary": "#454f67",
    "--color-ink-muted": "#5f6880",
    "--color-rule": "#d6dbe5",
    "--color-control-border": "#7a8399",
    "--color-accent": "#2346c4",
    "--ce-names": "#2563eb",
    "--ce-run": "#be185d",
    "--ce-derive": "#0e7490",
    "--ce-derive-wash": "#e0f2f6",
    "--ce-caps": "#7c3aed",
    "--ce-focus": "#15803d",
    "--ce-event": "#dc2626",
    "--ce-world": "#a16207",
    "--ce-move": "#475569",
    "--ce-answer-wash": "#e7ecfd",
    "--ce-stop-wash": "#fbe9e6",
  },
  dark: {
    "--color-surface": "#151a2b",
    "--color-surface-sunken": "#1c2236",
    "--color-ink": "#e6e9f3",
    "--color-ink-secondary": "#b3bad0",
    "--color-ink-muted": "#949cb3",
    "--color-rule": "#2b3350",
    "--color-control-border": "#6f7aa3",
    "--color-accent": "#93abff",
    "--ce-names": "#7aa7ff",
    "--ce-run": "#f477b4",
    "--ce-derive": "#38c4e0",
    "--ce-derive-wash": "#0f2d36",
    "--ce-caps": "#b69cff",
    "--ce-focus": "#4ade80",
    "--ce-event": "#ff8a8a",
    "--ce-world": "#f2c14e",
    "--ce-move": "#cbd5e1",
    "--ce-answer-wash": "#1f2a4f",
    "--ce-stop-wash": "#3a1f22",
  },
};
