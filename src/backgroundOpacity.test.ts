import { describe, expect, it } from "vitest";
import { MAX_IMAGE_LAYER_OPACITY, imageLayerOpacity } from "./backgroundOpacity";

describe("imageLayerOpacity", () => {
  it("caps the background image at 50% so the backdrop reads darker", () => {
    expect(MAX_IMAGE_LAYER_OPACITY).toBe(0.5);
    expect(imageLayerOpacity({ opacity: 0.8 })).toBe(0.5);
    expect(imageLayerOpacity({ opacity: 0.6 })).toBe(0.5);
    expect(imageLayerOpacity({ opacity: 0.5 })).toBe(0.5);
  });

  it("keeps a per-image opacity that is already below the cap", () => {
    expect(imageLayerOpacity({ opacity: 0.3 })).toBe(0.3);
  });

  it("uses the cap when an image has no opacity or no image is active", () => {
    expect(imageLayerOpacity({})).toBe(0.5);
    expect(imageLayerOpacity(undefined)).toBe(0.5);
  });
});
