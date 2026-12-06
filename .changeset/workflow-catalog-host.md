---
"@mark1russell7/workflow": patch
---

The catalog reader keeps two optional text fields of each manifest entry (W34, D230). `package` is the package that defines the procedure. `host` is the host that runs it. `checkWorkflow` takes the new option `hosts`. A step that calls a procedure of a host outside that list gets the warning `procedure-host` with the name of the host.
