import { describe, expect, it } from "vitest";

// The UI is light-weight everywhere: no element may render bold. These patterns
// catch Tailwind bold utilities (500 and above), bold-by-default HTML elements,
// and inline weight declarations so a regression fails here instead of shipping.
const BOLD_UTILITY =
  /\bfont-(medium|semibold|bold|extrabold|black)\b|fontWeight\s*[:=]\s*\{?\s*["']?(?:bolder|bold|[5-9]00)\b|font-weight:\s*(?:bolder|bold|[5-9]00)\b/;
const BOLD_ELEMENT = /<(?:strong|b|th)\b/;

const UI_SOURCES = import.meta.glob(["./**/*.tsx", "./**/*.css"], {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;

describe("light-weight UI", () => {
  it("never marks text bold", () => {
    const violations: string[] = [];

    for (const [file, source] of Object.entries(UI_SOURCES)) {
      source.split("\n").forEach((line, index) => {
        if (BOLD_UTILITY.test(line) || BOLD_ELEMENT.test(line)) {
          violations.push(`${file.slice(2)}:${index + 1}: ${line.trim()}`);
        }
      });
    }

    expect(violations).toEqual([]);
  });
});
