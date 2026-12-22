---
"@mark1russell7/coeval": minor
---

`prepare` compiles a closed pure part that a document holds at many places two times at most, and `decodeValue` decodes it two times at most. Before, the time doubled with each level of such a chain. A shared part with a free name counts work for each place. Past a limit, the plan fails with `#WORK!` (D345). The limit is the larger one of `maxWork` and `WORK_LIMIT`. MINOR, because the result changes for a document past the limit.
