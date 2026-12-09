import { describe, expect, it } from "vitest";
import {
  MAX_EXTENSIONS,
  formatExtensionCsv,
  normalizeExtensionEntry,
  normalizeExtensionList,
  parseExtensionCsv,
  resolveExtensionFilter,
  sanitizeExtensionMap,
  type ExtensionFilterState,
} from "./extensionFilter";

function state(over: Partial<ExtensionFilterState> = {}): ExtensionFilterState {
  return {
    perDirWhitelist: {},
    perDirBlacklist: {},
    globalWhitelist: [],
    globalBlacklist: [],
    ...over,
  };
}

describe("normalizeExtensionEntry", () => {
  it("accepts entries with or without a leading dot, any case, and padding", () => {
    expect(normalizeExtensionEntry(" .HTML ")).toBe("html");
    expect(normalizeExtensionEntry(".docx")).toBe("docx");
    expect(normalizeExtensionEntry("txt")).toBe("txt");
    expect(normalizeExtensionEntry("7Z")).toBe("7z");
  });

  it("rejects empty or invalid entries", () => {
    for (const bad of ["", "   ", "a b", "h/t", "h\\t", "tar.gz", "no-dash", "x".repeat(65)]) {
      expect(normalizeExtensionEntry(bad), `entry "${bad}" must be rejected`).toBeNull();
    }
  });
});

describe("parseExtensionCsv", () => {
  it("parses the placeholder prefill format", () => {
    expect(parseExtensionCsv(".html,.txt")).toEqual({ extensions: ["html", "txt"], invalid: [] });
  });

  it("tolerates spaces, casing, dots, duplicates, and empty tokens", () => {
    expect(parseExtensionCsv(" HTML ,.txt, html ,,   ")).toEqual({
      extensions: ["html", "txt"],
      invalid: [],
    });
  });

  it("collects invalid tokens instead of silently dropping them", () => {
    expect(parseExtensionCsv("html,not one,x/y,.ok")).toEqual({
      extensions: ["html", "ok"],
      invalid: ["not one", "x/y"],
    });
  });

  it("caps the kept list at MAX_EXTENSIONS while preserving order", () => {
    const csv = Array.from({ length: MAX_EXTENSIONS + 5 }, (_, i) => `.e${i}`).join(",");
    const kept = parseExtensionCsv(csv).extensions;
    expect(kept).toHaveLength(MAX_EXTENSIONS);
    expect(kept[0]).toBe("e0");
    expect(kept[MAX_EXTENSIONS - 1]).toBe(`e${MAX_EXTENSIONS - 1}`);
  });
});

describe("formatExtensionCsv", () => {
  it("joins a list back into CSV form", () => {
    expect(formatExtensionCsv(["html", "txt"])).toBe("html,txt");
    expect(formatExtensionCsv([])).toBe("");
  });
});

describe("normalizeExtensionList", () => {
  it("sanitizes stored values: strings only, invalid dropped, deduped, capped", () => {
    expect(
      normalizeExtensionList([".HTML", "html", " txt ", 42, null, "bad one", "x/y"]),
    ).toEqual(["html", "txt"]);
  });
});

describe("resolveExtensionFilter", () => {
  const wl = ["html"];
  const bl = ["bin"];

  it("returns null when nothing is set", () => {
    expect(resolveExtensionFilter("course/a", state())).toBeNull();
    expect(resolveExtensionFilter(null, state())).toBeNull();
  });

  it("an explicitly emptied per-dir list is a clear, not an unset", () => {
    // Clearing a filter for one folder must not fall through to the all-dirs
    // list: otherwise the folder silently keeps filtering and unsent files are
    // never uploaded (the reported bug).
    expect(
      resolveExtensionFilter(
        "course/a",
        state({ perDirWhitelist: { "course/a": [] }, globalWhitelist: wl }),
      ),
    ).toBeNull();
    expect(
      resolveExtensionFilter(
        "course/a",
        state({ perDirBlacklist: { "course/a": [] }, globalBlacklist: bl }),
      ),
    ).toBeNull();
    expect(
      resolveExtensionFilter("course/a", state({ perDirWhitelist: { "course/a": [] } })),
    ).toBeNull();
  });

  it("a per-dir clear replaces the global lists for that folder", () => {
    // The pre-existing rule: a per-dir answer of either kind replaces the
    // all-dirs lists entirely, so a cleared per-dir whitelist must not fall
    // back to an all-dirs blacklist either.
    expect(
      resolveExtensionFilter(
        "course/a",
        state({ perDirWhitelist: { "course/a": [] }, globalBlacklist: bl }),
      ),
    ).toBeNull();
    // Within the same scope the other mode still resolves: clearing the
    // whitelist must not disable a blacklist the user set for this folder.
    expect(
      resolveExtensionFilter(
        "course/a",
        state({ perDirWhitelist: { "course/a": [] }, perDirBlacklist: { "course/a": bl } }),
      ),
    ).toEqual({ mode: "blacklist", extensions: bl });
  });

  it("an absent per-dir entry still inherits the all-dirs list", () => {
    expect(
      resolveExtensionFilter("course/a", state({ globalWhitelist: wl })),
    ).toEqual({ mode: "whitelist", extensions: wl });
  });

  it("whitelist wins over blacklist within the same scope", () => {
    expect(
      resolveExtensionFilter(
        "course/a",
        state({ perDirWhitelist: { "course/a": wl }, perDirBlacklist: { "course/a": bl } }),
      ),
    ).toEqual({ mode: "whitelist", extensions: wl });
    expect(
      resolveExtensionFilter(null, state({ globalWhitelist: wl, globalBlacklist: bl })),
    ).toEqual({ mode: "whitelist", extensions: wl });
  });

  it("a per-dir filter replaces the global filter entirely", () => {
    expect(
      resolveExtensionFilter(
        "course/a",
        state({
          perDirBlacklist: { "course/a": bl },
          globalWhitelist: ["png"],
          globalBlacklist: ["zip"],
        }),
      ),
    ).toEqual({ mode: "blacklist", extensions: bl });
  });

  it("falls back to the global filter for dirs without their own filter", () => {
    expect(
      resolveExtensionFilter("course/b", state({ globalBlacklist: bl })),
    ).toEqual({ mode: "blacklist", extensions: bl });
    expect(
      resolveExtensionFilter(null, state({ globalWhitelist: wl })),
    ).toEqual({ mode: "whitelist", extensions: wl });
  });

  it("normalizes the subdir key before lookup", () => {
    expect(
      resolveExtensionFilter("/course/a/", state({ perDirWhitelist: { "course/a": wl } })),
    ).toEqual({ mode: "whitelist", extensions: wl });
  });
});

describe("sanitizeExtensionMap", () => {
  it("drops invalid keys, keeps valid entries, and preserves explicit clears", () => {
    const sanitized = sanitizeExtensionMap({
      "course/a": [".HTML", "html"],
      "a/../b": ["html"],
      "course/c": [],
      "course/d": "not-a-list",
    });
    expect(Object.keys(sanitized).sort()).toEqual(["course/a", "course/c"]);
    expect(sanitized["course/a"]).toEqual(["html"]);
    expect(sanitized["course/c"]).toEqual([]);
  });

  it("keeps a folder literally named __proto__ as an own key", () => {
    // JSON.parse produces an own "__proto__" property; a plain object literal would
    // not, so this mirrors what actually comes back from the settings store.
    const stored = JSON.parse('{"__proto__": [".html"]}');
    const sanitized = sanitizeExtensionMap(stored);
    expect(Object.prototype.hasOwnProperty.call(sanitized, "__proto__")).toBe(true);
    expect(sanitized["__proto__"]).toEqual(["html"]);
    expect(
      resolveExtensionFilter("__proto__", state({ perDirWhitelist: sanitized })),
    ).toEqual({ mode: "whitelist", extensions: ["html"] });
  });
});

describe("resolveExtensionFilter matrix", () => {
  function expected(
    pw: string[] | undefined,
    gw: string[],
    pb: string[] | undefined,
    gb: string[],
  ) {
    // Any per-dir entry, even a clear, is the folder's own answer and replaces
    // the all-dirs lists entirely.
    if (pw !== undefined || pb !== undefined) {
      if (pw !== undefined && pw.length > 0) return { mode: "whitelist" as const, extensions: pw };
      if (pb !== undefined && pb.length > 0) return { mode: "blacklist" as const, extensions: pb };
      return null;
    }
    if (gw.length > 0) return { mode: "whitelist" as const, extensions: gw };
    if (gb.length > 0) return { mode: "blacklist" as const, extensions: gb };
    return null;
  }

  it("covers every combination of per-dir presence and all-dirs lists", () => {
    const perDirStates = [undefined, [], ["html"]];
    const globalStates = [[], ["txt"], ["html", "txt"]];
    let cases = 0;
    for (const pw of perDirStates) {
      for (const gw of globalStates) {
        for (const pb of perDirStates) {
          for (const gb of globalStates) {
            const resolved = resolveExtensionFilter(
              "course/a",
              state({
                perDirWhitelist: pw === undefined ? {} : { "course/a": pw },
                perDirBlacklist: pb === undefined ? {} : { "course/a": pb },
                globalWhitelist: gw,
                globalBlacklist: gb,
              }),
            );
            const want = expected(pw, gw, pb, gb);
            expect(resolved, JSON.stringify({ pw, gw, pb, gb })).toEqual(want);
            cases += 1;
          }
        }
      }
    }
    expect(cases).toBe(81);
  });
});
