# The corpus of the round trip

The folder `template/` holds the 29 workflow files of the public template repository `mark1russell7/template`, at the commit `6377ef3`. The tests of the add-on read each file. The import gives no error, the export gives the same text byte for byte, and new text from the document reads back to the same document.

The tests also read the workflow files of this repository, from `.github/workflows/`.

To update the corpus, copy the files of a new commit of the template repository, and change the commit in this file.
