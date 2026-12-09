/** Ceiling for the background image over the black base, so the backdrop stays dark behind the UI. */
export const MAX_IMAGE_LAYER_OPACITY = 0.5;

/** Opacity for the background image layer: the image's own value, capped at the maximum. */
export function imageLayerOpacity(image: { opacity?: number } | undefined): number {
  return Math.min(image?.opacity ?? 1, MAX_IMAGE_LAYER_OPACITY);
}
