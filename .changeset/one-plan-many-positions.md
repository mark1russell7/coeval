---
"@mark1russell7/coeval": minor
---

`plan.evaluateEach(positions, context, options)` evaluates one plan at many positions, for example in each row of a sheet column. The root `self` is the position, and the results are those of one `evaluate` for each position. `agree` compares it as the default tier `each`. MINOR: a new method on the interface `Plan`. An object that implements `Plan` needs the method.
