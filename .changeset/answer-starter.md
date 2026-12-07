---
"@mark1russell7/workflow-github": patch
---

The gallery has the starter "Answer from your documents", in the new task "Answer" (D243). It reads the text files of a folder and ranks their passages with BM25 for a question. Then a language model answers, with a citation for each fact. The sample catalog has the procedures `text.load` and `text.search`.
