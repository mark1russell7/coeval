/** The pages of the guide in the order of the sidebar. The sidebar and the glyph key read this list. */
export const GUIDE = [
  "documents",
  "syntax",
  "kinds",
  "ladder",
  "evaluation",
  "names",
  "choices",
  "effects",
  "replay",
  "versions",
  "conformance",
  "context",
  "paths",
  "direction",
  "derive-and-run",
  "schedules",
  "shapes",
] as const;

/** A page of the guide, by the name of its file. */
export type GuidePage = (typeof GUIDE)[number];
