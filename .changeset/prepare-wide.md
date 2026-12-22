---
"@mark1russell7/coeval": patch
---

`prepare` takes linear time for a function with many parameters. The test of a list with different items (`distinct`) uses a set for its texts and numbers. It goes after the test of the shape of each item, thus a list with both faults gives the reason of the shape.

PATCH: this change is a correction of speed, and it adds no export.
