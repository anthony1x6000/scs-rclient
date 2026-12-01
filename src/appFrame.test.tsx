import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import AppFrame from "./components/AppFrame";

describe("AppFrame", () => {
  it("carries the horizontal inset and renders rows inside it", () => {
    const html = renderToStaticMarkup(
      <AppFrame>
        <span>row</span>
      </AppFrame>,
    );
    expect(html).toMatch(/^<div class="[^"]*\bpx-\d/);
    expect(html).toContain("<span>row</span>");
  });
});
