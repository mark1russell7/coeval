---
"@mark1russell7/workflow-github": patch
---

The guard of script injection reads more places that run text. It reads the code inputs of known actions. It finds a write of an unsafe value to `GITHUB_ENV`, `GITHUB_OUTPUT` or `GITHUB_PATH`. It finds a checkout of the head of a pull request in a workflow with the secrets of the repository.
