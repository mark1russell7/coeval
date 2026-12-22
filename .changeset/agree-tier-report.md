---
"@mark1russell7/coeval": patch
---

The ok result of `agree` lists the tiers that it compared, waived and skipped, in the fields of the new type `TierReport`. The new option `complete` refuses a waived or a skipped tier. `agree` also reads the host observer after a waived tier, thus the next tier does not disagree for that reason. This is a PATCH before 1.0.0: a new option and new fields.
