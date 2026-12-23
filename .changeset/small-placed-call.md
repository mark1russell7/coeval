---
"@mark1russell7/coeval": patch
---

The function that calls the evaluator of each document is smaller, thus V8 can put it into its caller early. Its paths for an error and for an exception are functions of their own. No result changes. PATCH: no export changes.
