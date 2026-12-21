---
"@mark1russell7/coeval": minor
---

A replay of the entry `/versions` can start at a checkpoint, so a document with many versions reads fast. A checkpoint document holds the whole document at one version.
`replayAt` takes a list of checkpoints as an optional parameter, and it applies only the versions after the nearest one. `isCheckpointVersion` and `nearestCheckpoint` tell a host which checkpoints to make and which versions to load. `checkpointDrift` compares a checkpoint with the versions. `readCheckpoint` checks the stored document.

MINOR: `ReplayProblem` has the new kind `checkpoint`, and a reader that knows each kind must read it. Before 1.0.0, a breaking change is a MINOR.
