// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { render } from "../lib/render.test-support.tsx";
import { island } from "./Island.tsx";

describe("the islands of the site", () => {
  it("shows the message of an error, and starts again after it", () => {
    // React writes the error to the console. The site check of the browser finds it there.
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let broken = true;
    const Part = ({ label }: { readonly label: string }) => {
      if (broken) throw new Error("The part is bad.");
      return <p className="good">{label}</p>;
    };
    const Island = island(Part, () => {
      broken = false;
    });
    const page = render(<Island label="It works." />);
    expect(page.one('[role="alert"]').textContent).toContain("The part is bad.");
    page.click(page.named("Start again"));
    expect(page.one(".good").textContent).toBe("It works.");
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
