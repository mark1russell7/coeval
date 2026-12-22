---
"@mark1russell7/workflow-runner": patch
---

`sweepBlobs` removes the blobs that no run record names (D365). An append that stops between its blob and its entry leaves such a blob. The sweep waits for a grace time, one day by default, and gives its state as data for the next sweep. A runner in another process can append during a sweep. For that, give a blob store with the method `has`: `blobRecords` then looks for each blob after the entry.

PATCH: new exports, and an optional method of the blob port.
