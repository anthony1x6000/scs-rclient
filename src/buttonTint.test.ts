import { describe, expect, it } from "vitest";

// A standalone (bordered) button sits on the photo background or a modal
// panel, so a transparent fill lets it vanish into the backdrop. Secondary
// buttons therefore carry a black tint, kept lighter (a smaller opacity)
// than the primary action buttons' `bg-gray-800/25` fill so the primary
// actions stay the most prominent. Text boxes are not buttons and keep
// their own fills; borderless glyph/row buttons inside already-tinted
// containers (dropdown rows, list rows, chevrons) are out of scope.
const UI_SOURCES = import.meta.glob(["./**/*.tsx"], {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;

/** The `className` value of the opening tag starting at `buttonStart`. */
function classNameText(source: string, buttonStart: number): string {
  const start = source.indexOf("className=", buttonStart);
  if (start === -1) return "";
  const i = start + "className=".length;
  if (source[i] === '"') {
    const end = source.indexOf('"', i + 1);
    return source.slice(i + 1, end === -1 ? undefined : end);
  }
  if (source[i] === "{") {
    let depth = 0;
    for (let j = i; j < source.length; j += 1) {
      if (source[j] === "{") depth += 1;
      else if (source[j] === "}") {
        depth -= 1;
        if (depth === 0) return source.slice(i, j + 1);
      }
    }
  }
  return "";
}

/** Follows `className={NAME}` / `className={NAME(...)}` to its same-file definition. */
function resolveDefined(source: string, text: string): string {
  const match = text.match(/^\{\s*([A-Za-z_$][\w$]*)/);
  if (!match) return text;
  const name = match[1];
  const constDef = source.indexOf(`const ${name} =`);
  if (constDef >= 0) {
    const end = source.indexOf(";", constDef);
    return `${text}\n${source.slice(constDef, end === -1 ? undefined : end)}`;
  }
  const fnDef = source.indexOf(`function ${name}(`);
  if (fnDef >= 0) {
    const end = source.indexOf("\n}\n", fnDef);
    return `${text}\n${source.slice(fnDef, end === -1 ? fnDef + 700 : end)}`;
  }
  return text;
}

interface BorderedButton {
  where: string;
  resolved: string;
}

function borderedButtons(): BorderedButton[] {
  const found: BorderedButton[] = [];
  for (const [file, source] of Object.entries(UI_SOURCES)) {
    let at = source.indexOf("<button");
    while (at >= 0) {
      const resolved = resolveDefined(source, classNameText(source, at));
      const tokens = resolved.split(/[\s"`]+/).filter(Boolean);
      if (tokens.includes("border")) {
        const line = source.slice(0, at).split("\n").length;
        found.push({ where: `${file.slice(2)}:${line}`, resolved });
      }
      at = source.indexOf("<button", at + 1);
    }
  }
  return found;
}

describe("button tint", () => {
  it("gives every bordered button a translucent fill, never bg-transparent", () => {
    const violations: string[] = [];
    for (const button of borderedButtons()) {
      const tokens = button.resolved.split(/[\s"`]+/).filter(Boolean);
      const hasFill = tokens.some((token) => /^bg-[a-z0-9-]+\/\d+$/.test(token));
      if (tokens.includes("bg-transparent") || !hasFill) {
        violations.push(`${button.where}: ${button.resolved.trim()}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("tints secondary buttons black, lighter than the primary buttons' 25% fill", () => {
    const buttons = borderedButtons();
    // The primary actions keep their existing fill as the reference opacity.
    expect(buttons.some((b) => b.resolved.includes("bg-gray-800/25"))).toBe(true);

    const blackTints = buttons.flatMap((b) =>
      [...b.resolved.matchAll(/(?:^|[\s"`])bg-black\/(\d+)/g)].map((m) => Number(m[1])),
    );
    expect(blackTints.length).toBeGreaterThan(0);
    for (const tint of blackTints) {
      expect(tint).toBeGreaterThanOrEqual(1);
      expect(tint).toBeLessThan(25);
    }
  });

  it("leaves room for descenders in the subdirectory display", () => {
    // The closed display is a truncate (overflow-hidden) text-5xl button and
    // the open editor is the same-size input; at the default 1.0 line-height
    // the font's descenders spill past the line box and get clipped (the
    // bottom of "g" in a folder name). Both need the taller line box.
    const dropdown = UI_SOURCES["./components/Dropdown.tsx"] ?? "";
    const displays = dropdown.match(/text-5xl[^"]*/g) ?? [];
    expect(displays.length).toBeGreaterThanOrEqual(2);
    for (const display of displays) {
      expect(display).toContain("leading-[1.2]");
    }
  });

  it("layers snowfall above the background image layer, outside its opacity", () => {
    const snowfall = UI_SOURCES["./components/Snowfall.tsx"] ?? "";
    const wrapper = UI_SOURCES["./BackgroundWrapper.tsx"] ?? "";
    // The image layer sits at z-0 with the capped opacity on its own style;
    // snowfall carries a higher z-index so that opacity never dims it.
    expect(wrapper).toContain("z-0 bg-cover");
    expect(wrapper).toContain("imageLayerOpacity");
    expect(snowfall).toContain("z-[1]");
    expect(snowfall).not.toContain("z-0");
  });
});
