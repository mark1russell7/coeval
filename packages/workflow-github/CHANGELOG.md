# @mark1russell7/workflow-github

## 0.1.1

### Patch Changes

- b53e81b: The entry `/builder`: the workflow builder for a host page (W25, D229). `mountBuilder` mounts it in an element, and its answer has `update`. The module holds React, so it has no import. The sheet `builder.css` has no palette: the host page gives each color in `BUILDER_COLORS` as a CSS custom property.
- Updated dependencies [83c3880]
- Updated dependencies [4375234]
  - @mark1russell7/workflow@0.2.0

## 0.1.0

### Minor Changes

- 3bd5266: The first release of the workflow language and of its GitHub add-on (W7, D223, D224). `@mark1russell7/workflow` gives the workflow documents, their checks and their edits. `@mark1russell7/workflow-github` reads and writes GitHub Actions YAML, and finds a script injection.

### Patch Changes

- Updated dependencies [3bd5266]
  - @mark1russell7/workflow@0.1.0
