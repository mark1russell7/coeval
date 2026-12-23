# @mark1russell7/coeval-syntax

## 0.1.2

### Patch Changes

- 50d9d8a: The declarations of the build mark each exported name with `export`, because the new version of the build tool prints them so. The API is the same.

## 0.1.1

### Patch Changes

- 7cd163f: A syntax profile can describe a formula language of tables. The new options are `caseless`, `refs.unicode`, `refs.quotes: "brackets"`, `refs.call` and `literals.numbers: "loose"`. The new function `parseSpans` gives a document with the place of each part. `spanAt` finds the text of the part at the place of an `EvalError`. PATCH: before 1.0.0, a feature is a PATCH.

## 0.1.0

### Minor Changes

- 8b9d193: The first version: the syntax kit of coeval (`parse`, `print`, `checkSyntax`, `STD_SYNTAX`) and the reader of GitHub expressions (entry `/github`), with no dependencies.
  
  MINOR: a new package starts at 0.1.0.
