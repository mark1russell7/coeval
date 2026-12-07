---
"@mark1russell7/workflow": patch
"@mark1russell7/workflow-github": patch
---

A workflow keeps the hashes of its catalogs in the field `catalogs`. The functions `catalogHash` and `startsHash` compute them from the facts of the check. The check gives the warning `catalog-changed` for an old hash. The function `catalogDiff` gives the changes of each procedure. The builder shows the changes for the open workflow after a load of a catalog, and a save writes the new hashes.
