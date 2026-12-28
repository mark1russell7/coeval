---
"@mark1russell7/coeval": minor
---

`domainModule` writes the module of a domain from its definition as data, and the module carries a content id. `domainContentId` gives the id: a hash of the definition. Two installed copies of one module thus merge, and two versions are a conflict that names both ids. When only one of two equal domains has an id, the merge keeps the domain with the id. Thus a domain with no id does not hide a conflict of two ids. MINOR: a merge can give a conflict that it did not give before, and before 1.0.0 such a change is a MINOR.
