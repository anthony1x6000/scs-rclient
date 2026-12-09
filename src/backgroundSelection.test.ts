import { describe, expect, it } from "vitest";
import {
  parseBackgroundIndex,
  resolveBackgroundIndex,
  stepBackgroundIndex,
  type BackgroundImage,
} from "./backgroundSelection";

const IMAGES: readonly BackgroundImage[] = [
  { url: "https://example.com/a.jpg", width: 1600, height: 1200 },
  { url: "https://example.com/b.jpg", width: 1920, height: 1080 },
  { url: "https://example.com/c.jpg", width: 2560, height: 1920 },
];

describe("parseBackgroundIndex", () => {
  it("accepts plain zero-based indexes", () => {
    expect(parseBackgroundIndex("0", IMAGES)).toBe(0);
    expect(parseBackgroundIndex("2", IMAGES)).toBe(2);
  });

  it("accepts the forms a devtools console or URL hash produces", () => {
    expect(parseBackgroundIndex(" bg=1 ", IMAGES)).toBe(1);
    expect(parseBackgroundIndex("#bg=2", IMAGES)).toBe(2);
    expect(parseBackgroundIndex("#1", IMAGES)).toBe(1);
    expect(parseBackgroundIndex("url:https://example.com/b.jpg", IMAGES)).toBe(1);
  });

  it("accepts an exact image URL", () => {
    expect(parseBackgroundIndex("https://example.com/c.jpg", IMAGES)).toBe(2);
    expect(parseBackgroundIndex("https://example.com/unknown.jpg", IMAGES)).toBeNull();
  });

  it("rejects out-of-range, fractional, and garbage values", () => {
    for (const raw of ["3", "-1", "1.5", "abc", "", "   ", null, undefined]) {
      expect(parseBackgroundIndex(raw, IMAGES), `raw ${String(raw)}`).toBeNull();
    }
  });
});

describe("resolveBackgroundIndex", () => {
  it("prefers the hash over the stored value so devtools can switch live", () => {
    expect(resolveBackgroundIndex("0", "#bg=2", IMAGES)).toBe(2);
    expect(resolveBackgroundIndex("1", null, IMAGES)).toBe(1);
    expect(resolveBackgroundIndex(null, "#bg=2", IMAGES)).toBe(2);
    expect(resolveBackgroundIndex(null, null, IMAGES)).toBeNull();
  });

  it("ignores an invalid hash and falls back to a valid stored value", () => {
    expect(resolveBackgroundIndex("1", "#bg=99", IMAGES)).toBe(1);
    expect(resolveBackgroundIndex("abc", "#bg=99", IMAGES)).toBeNull();
  });
});

describe("stepBackgroundIndex", () => {
  it("starts at the first image when nothing is selected", () => {
    expect(stepBackgroundIndex(null, 3, 1)).toBe(0);
    expect(stepBackgroundIndex(null, 3, -1)).toBe(2);
  });

  it("wraps in both directions", () => {
    expect(stepBackgroundIndex(2, 3, 1)).toBe(0);
    expect(stepBackgroundIndex(0, 3, -1)).toBe(2);
    expect(stepBackgroundIndex(1, 3, 1)).toBe(2);
  });

  it("clamps a stale index into range", () => {
    expect(stepBackgroundIndex(9, 3, 1)).toBe(1);
    expect(stepBackgroundIndex(-4, 3, 1)).toBe(2);
  });

  it("returns 0 for an empty image list", () => {
    expect(stepBackgroundIndex(0, 0, 1)).toBe(0);
  });
});
