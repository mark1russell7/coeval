---
"@mark1russell7/coeval": patch
---

A split of a value into its parts allocates less memory. `splitParts` makes no helper functions at each call, and a value that is one part gets a path with no walk. With Node 26, a split of one part allocates 240 bytes in place of 1,040. A split of a record with three named fields allocates 1,850 bytes in place of 3,720. `prepare` of a formula with five documents allocates approximately 11 % less. `prepare` also takes less time in its first calls, because the engine does not compile the code of a split again. The parts and the results do not change.
