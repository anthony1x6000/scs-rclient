import { describe, expect, it } from "vitest";
import {
  clampIndex,
  flattenMatches,
  formatLineColumn,
  highlightSegments,
  insertedMatchesAfterReplace,
  massReplaceLabel,
  removeFileFromResults,
  selectionSearchTerm,
  stepIndex,
  updateResultsAfterReplace,
  type ReplaceOutcome,
  type TextFileMatches,
  type TextMatch,
  type TextSearchResponse,
} from "./searchReplace";

function match(start: number, matched: string): TextMatch {
  return {
    line: 1,
    column: start + 1,
    start,
    end: start + matched.length,
    before: "",
    matched,
    after: "",
    clippedBefore: false,
    clippedAfter: false,
  };
}

function file(path: string, matches: TextMatch[]): TextFileMatches {
  return { path, size: 10, mtime: null, matches };
}

function results(files: TextFileMatches[]): TextSearchResponse {
  return {
    files,
    totalMatches: files.reduce((sum, entry) => sum + entry.matches.length, 0),
    scannedFiles: files.length,
    skippedBinary: 0,
    skippedLarge: 0,
    truncated: false,
  };
}

describe("flattenMatches", () => {
  it("walks files and matches in order with stable global indices", () => {
    const flat = flattenMatches([file("a.txt", [match(0, "one"), match(4, "one")]), file("b.txt", [match(2, "one")])]);
    expect(flat.map((entry) => [entry.path, entry.fileIndex, entry.matchIndex, entry.globalIndex])).toEqual([
      ["a.txt", 0, 0, 0],
      ["a.txt", 0, 1, 1],
      ["b.txt", 1, 0, 2],
    ]);
  });
});

describe("navigation", () => {
  it("clamps at both ends instead of wrapping", () => {
    expect(clampIndex(-3, 4)).toBe(0);
    expect(clampIndex(9, 4)).toBe(3);
    expect(clampIndex(2, 0)).toBe(0);
    expect(stepIndex(3, 4, 1)).toBe(3);
    expect(stepIndex(0, 4, -1)).toBe(0);
    expect(stepIndex(1, 4, 1)).toBe(2);
  });
});

describe("selectionSearchTerm", () => {
  it("trims and normalizes reversed selections", () => {
    expect(selectionSearchTerm("hello world", 6, 11)).toBe("world");
    expect(selectionSearchTerm("hello world", 11, 6)).toBe("world");
    expect(selectionSearchTerm("hello world", 5, 6)).toBeNull();
    expect(selectionSearchTerm("hello world", 0, 5)).toBe("hello");
  });
});

describe("massReplaceLabel", () => {
  it("pluralizes both counts", () => {
    expect(massReplaceLabel(1, 1)).toBe("Replace 1 match in 1 file?");
    expect(massReplaceLabel(4, 2)).toBe("Replace 4 matches in 2 files?");
  });
});

describe("updateResultsAfterReplace", () => {
  it("drops emptied files and recomputes the total", () => {
    const outcome: ReplaceOutcome = {
      path: "a.txt",
      replaced: 1,
      matches: [],
      canUndo: true,
      canRedo: false,
    };
    const next = updateResultsAfterReplace(results([file("a.txt", [match(0, "one")]), file("b.txt", [match(0, "one")])]), outcome);
    expect(next.files.map((entry) => entry.path)).toEqual(["b.txt"]);
    expect(next.totalMatches).toBe(1);
  });

  it("keeps remaining matches in the edited file", () => {
    const outcome: ReplaceOutcome = {
      path: "a.txt",
      replaced: 1,
      matches: [match(3, "one")],
      canUndo: true,
      canRedo: false,
    };
    const next = updateResultsAfterReplace(results([file("a.txt", [match(0, "one"), match(3, "one")])]), outcome);
    expect(next.files[0]?.matches ?? []).toHaveLength(1);
    expect(next.totalMatches).toBe(1);
  });
});

describe("insertedMatchesAfterReplace", () => {
  it("is zero for an ordinary replacement", () => {
    expect(
      insertedMatchesAfterReplace(3, { path: "a", replaced: 1, matches: [match(0, "x"), match(2, "x")], canUndo: true, canRedo: false }),
    ).toBe(0);
  });

  it("counts keyword occurrences the replacement introduced", () => {
    expect(
      insertedMatchesAfterReplace(2, { path: "a", replaced: 1, matches: [match(0, "aa"), match(2, "aa")], canUndo: true, canRedo: false }),
    ).toBe(1);
  });
});

describe("formatLineColumn", () => {
  it("renders line:column the way the wizard labels a match", () => {
    expect(formatLineColumn(9, 9)).toBe("9:9");
    expect(formatLineColumn(1, 42)).toBe("1:42");
  });
});

describe("removeFileFromResults", () => {
  it("drops the deleted file and recomputes the total", () => {
    const next = removeFileFromResults(
      results([file("a.txt", [match(0, "one"), match(4, "one")]), file("b.txt", [match(0, "one")])]),
      "a.txt",
    );
    expect(next.files.map((entry) => entry.path)).toEqual(["b.txt"]);
    expect(next.totalMatches).toBe(1);
  });

  it("leaves the response alone when the path is unknown", () => {
    const before = results([file("a.txt", [match(0, "one")])]);
    expect(removeFileFromResults(before, "missing.txt").totalMatches).toBe(1);
  });
});

describe("highlightSegments", () => {
  it("reconstructs the content and marks the active match", () => {
    const segments = highlightSegments("one two one", [{ start: 0, end: 3 }, { start: 8, end: 11 }], 8);
    expect(segments).toEqual([
      { text: "one", kind: "match" },
      { text: " two ", kind: "plain" },
      { text: "one", kind: "active" },
    ]);
    expect(segments.map((segment) => segment.text).join("")).toBe("one two one");
  });

  it("keeps every match highlighted when none is active", () => {
    const segments = highlightSegments("aXbXc", [{ start: 1, end: 2 }, { start: 3, end: 4 }], null);
    expect(segments.map((segment) => segment.kind)).toEqual(["plain", "match", "plain", "match", "plain"]);
  });

  it("ignores spans outside the content", () => {
    expect(highlightSegments("abc", [{ start: 2, end: 9 }], null)).toEqual([
      { text: "ab", kind: "plain" },
      { text: "c", kind: "match" },
    ]);
  });
});
