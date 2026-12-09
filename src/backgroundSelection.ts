/**
 * Manual background selection, decoupled from React so it can be unit tested.
 *
 * The app randomly picks a background on load. This module lets a user pin one
 * instead, which is how the screenshots of every background are produced and how
 * anyone can preview a wallpaper:
 *
 * - devtools: `localStorage.setItem("scs.background", "3"); location.reload()`
 * - live, no reload: `location.hash = "#bg=3"`
 * - keyboard: `b` selects the next background, `Shift+B` the previous one
 *
 * A hash wins over the stored value so a live devtools change takes effect
 * immediately, and an invalid hash falls back to the stored value instead of
 * clearing the selection.
 */

/** One background entry from `images.json`. */
export interface BackgroundImage {
  url: string;
  width: number;
  height: number;
  opacity?: number;
}

/** localStorage key read at startup and by the `b` shortcut. */
export const BACKGROUND_STORAGE_KEY = "scs.background";

/** URL hash parameter used for live switching: `#bg=3`. */
export const BACKGROUND_HASH_PARAM = "bg";

function coerceIndex(value: string, count: number): number | null {
  if (!/^\d+$/.test(value)) return null;
  const index = Number(value);
  return index >= 0 && index < count ? index : null;
}

/**
 * Parses an explicit selection: a 0-based index (`3`), the hash form (`#bg=3`),
 * a bare hash index (`#3`), an exact image URL, or `url:<url>`. Returns null for
 * anything else so callers fall back to the random background.
 */
export function parseBackgroundIndex(
  raw: string | null | undefined,
  images: readonly BackgroundImage[],
): number | null {
  if (!raw) return null;
  const value = raw.trim();
  if (!value) return null;

  const fromUrl = images.findIndex((img) => img.url === value);
  if (fromUrl >= 0) return fromUrl;
  if (value.startsWith("url:")) {
    const urlIndex = images.findIndex((img) => img.url === value.slice("url:".length));
    return urlIndex >= 0 ? urlIndex : null;
  }

  let candidate = value;
  if (candidate.startsWith("#")) candidate = candidate.slice(1);
  if (candidate.startsWith(`${BACKGROUND_HASH_PARAM}=`)) {
    candidate = candidate.slice(BACKGROUND_HASH_PARAM.length + 1);
  }
  return coerceIndex(candidate, images.length);
}

/** Resolves the effective manual selection; the hash wins over the stored value. */
export function resolveBackgroundIndex(
  storageRaw: string | null | undefined,
  hash: string | null | undefined,
  images: readonly BackgroundImage[],
): number | null {
  const fromHash = parseBackgroundIndex(hash, images);
  if (fromHash !== null) return fromHash;
  return parseBackgroundIndex(storageRaw, images);
}

/**
 * Next/previous index for the keyboard shortcut. Nothing selected starts before
 * the first image so stepping forward selects it; modulo keeps a stale index in
 * range and wraps both directions.
 */
export function stepBackgroundIndex(current: number | null, count: number, step: number): number {
  if (count <= 0) return 0;
  const start = current === null ? (step >= 0 ? -1 : 0) : current;
  return (((start + step) % count) + count) % count;
}
