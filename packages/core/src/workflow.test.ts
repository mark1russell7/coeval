import { describe, expect, it } from "vitest";
import { patched } from "./workflow.test-support.ts";

const PATCH = `diff --git a/w/a.yml b/w/a.yml
index 1..2 100644
--- a/w/a.yml
+++ b/w/a.yml
@@ -1,3 +1,3 @@ name
 one
-two
+TWO
 three
@@ -5,2 +5,3 @@
 five
+between
 six
diff --git a/w/b.yml b/w/b.yml
--- a/w/b.yml
+++ b/w/b.yml
@@ -1 +1 @@
-b
+B
`;
const OLD = "one\ntwo\nthree\nfour\nfive\nsix\n";
const NEW = "one\nTWO\nthree\nfour\nfive\nbetween\nsix\n";

describe("the patch of the workflows", () => {
  it("gives the new text of its own file, one time or two times", () => {
    expect(patched(OLD, PATCH, "w/a.yml")).toBe(NEW);
    expect(patched(NEW, PATCH, "w/a.yml")).toBe(NEW);
    expect(patched("b\n", PATCH, "w/b.yml")).toBe("B\n");
    expect(patched(OLD, PATCH, "w/c.yml")).toBe(OLD);
  });

  it("refuses a file that the patch does not fit", () => {
    expect(() => patched("one\n2\nthree\n", PATCH, "w/a.yml")).toThrow("A hunk of the patch does not fit w/a.yml.");
  });
});
