---
"@mark1russell7/coeval": patch
---

A signature of an operation can have type variables in `vars`. The check of types finds them from the arguments, thus it knows the parameter types of a function argument, for example for `map` (D350).
