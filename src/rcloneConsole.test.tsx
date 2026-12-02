import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import RcloneConsole from "./components/RcloneConsole";

/**
 * The fill-width layout lives in `App.css` as `.console-button-bar > button`,
 * so the bar element has to stay the direct parent of every control. Moving a
 * button out of it silently drops that button back to content width.
 */
describe("RcloneConsole control bar", () => {
  it("keeps every control in the fill-width row", () => {
    const html = renderToStaticMarkup(
      <RcloneConsole
        logs=""
        onClear={() => {}}
        onOpenFolder={() => {}}
        onSearchReplace={() => {}}
      />,
    );

    expect(html).toContain('class="console-button-bar ');
    // Pause follow, Clear, Copy, Open folder, Search & replace, Exclude
    // folder, Exclude folder select, Whitelist, Blacklist.
    expect(html.match(/<button/g) ?? []).toHaveLength(9);
  });
});
