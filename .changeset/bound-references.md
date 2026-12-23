---
"@mark1russell7/coeval": minor
---

`verifyReads` finds each change behind a reference in bound data (D210). A reference in the data resolves in the context of its reader.

- The path of each reference is its own read after the read that follows it. Before, the evaluation kept each whole root, thus a change of an unread name discarded the result.
- A free read in the context of a kind that follows a reference is not free, and its whole root stays. Before, `verifyReads` resolved it in the context at the root, and `durable.evaluate` kept a stale result.
- A read whose new resolution follows a new reference is changed. `ReadsCheck.followed` tells this. A read in the context at the root that followed a reference has the mark `followed` (`Read.followed`).
- A closure over a binding with a reference in its data keeps each whole root. Before, it kept no read.
- A part folds when its references reach only names that the part binds.

MINOR: before 1.0.0, a breaking change increases MINOR. No export changes, but a list of reads can have other entries.
