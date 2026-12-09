import { normalizeSubdir } from "./utils/rclone";

/** Which side of an extension filter a transfer sits on. */
export type ExtensionFilterMode = "whitelist" | "blacklist";

/** Effective filter handed to the backend for one folder's action. */
export interface ExtensionFilter {
  mode: ExtensionFilterMode;
  extensions: string[];
}

/** Everything persisted for extension filters, both scopes and both modes. */
export interface ExtensionFilterState {
  perDirWhitelist: Record<string, string[]>;
  perDirBlacklist: Record<string, string[]>;
  globalWhitelist: string[];
  globalBlacklist: string[];
}

/** Upper bounds mirroring the Rust-side normalization so UI and backend agree. */
export const MAX_EXTENSIONS = 64;
export const MAX_EXTENSION_LENGTH = 64;

/**
 * Normalizes one extension entry: trimmed, leading dots dropped (`.html` and `html`
 * are the same), lowercased. Only plain alphanumeric entries survive, so an entry
 * can never smuggle separators, whitespace, or glob syntax. Returns null otherwise.
 */
export function normalizeExtensionEntry(raw: string): string | null {
  const stripped = raw.trim().replace(/^\.+/, "");
  if (!stripped || stripped.length > MAX_EXTENSION_LENGTH) return null;
  if (!/^[a-z0-9]+$/i.test(stripped)) return null;
  return stripped.toLowerCase();
}

/**
 * Parses CSV input (`.html,.txt`) into normalized extensions plus the tokens that
 * were rejected, so the UI can name them instead of silently dropping them.
 * Duplicates collapse and the kept list stops at MAX_EXTENSIONS.
 */
export function parseExtensionCsv(raw: string): { extensions: string[]; invalid: string[] } {
  const seen = new Set<string>();
  const extensions: string[] = [];
  const invalid: string[] = [];
  for (const token of raw.split(",")) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const normalized = normalizeExtensionEntry(trimmed);
    if (!normalized) {
      invalid.push(trimmed);
      continue;
    }
    if (seen.has(normalized) || extensions.length >= MAX_EXTENSIONS) continue;
    seen.add(normalized);
    extensions.push(normalized);
  }
  return { extensions, invalid };
}

/** Joins a normalized list back into CSV form for display and prefill. */
export function formatExtensionCsv(extensions: readonly string[]): string {
  return extensions.join(",");
}

/** Sanitizes stored lists: strings only, invalid entries dropped, deduped, capped. */
export function normalizeExtensionList(raw: readonly unknown[]): string[] {
  const { extensions } = raw
    .filter((entry): entry is string => typeof entry === "string")
    .reduce(
      (acc: { extensions: string[]; seen: Set<string> }, entry) => {
        const normalized = normalizeExtensionEntry(entry);
        if (normalized && !acc.seen.has(normalized) && acc.extensions.length < MAX_EXTENSIONS) {
          acc.seen.add(normalized);
          acc.extensions.push(normalized);
        }
        return acc;
      },
      { extensions: [], seen: new Set<string>() },
    );
  return extensions;
}

/** Map key for per-dir filters: the same normalization the folder picker applies. */
export function subdirKey(subdir: string | null | undefined): string | null {
  if (!subdir) return null;
  try {
    const key = normalizeSubdir(subdir);
    return key || null;
  } catch {
    return null;
  }
}

/**
 * Sanitizes a stored per-dir map: valid subdir keys, valid lists. An empty list
 * is kept as an explicit clear: it means "no filter for this folder", which
 * overrides the all-dirs list instead of silently inheriting it.
 */
export function sanitizeExtensionMap(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return Object.create(null) as Record<string, string[]>;
  }
  // Null prototype so a folder literally named "__proto__" stays an own property
  // instead of silently landing on (and being lost via) the Object prototype.
  const sanitized: Record<string, string[]> = Object.create(null);
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const normalizedKey = subdirKey(key);
    if (!normalizedKey || !Array.isArray(value)) continue;
    sanitized[normalizedKey] = normalizeExtensionList(value);
  }
  return sanitized;
}

/** True when the map holds an entry for `key`, including an explicit clear (`[]`). */
function hasFilterFor(map: Record<string, string[]>, key: string | null): boolean {
  return key !== null && Object.prototype.hasOwnProperty.call(map, key);
}

/**
 * Resolves the filter that governs `subdir`. A folder with its own answer of
 * either kind replaces the global lists for that folder entirely; a whitelist
 * beats a blacklist within the same scope. Null when nothing applies.
 *
 * A per-dir entry that is present but empty is an explicit clear: the folder
 * has its own answer, "no filter of that mode", so the all-dirs lists are not
 * consulted either. Clearing a whitelist here therefore means no whitelist —
 * never a silent fallback that keeps filtering the upload.
 *
 * Per-dir lists match exactly one folder — a list saved for `course/a` does not
 * apply to `course/a/b`; the nested folder resolves its own list or the global
 * one. Bulk runs call this per folder, so each ticked folder gets its own answer.
 */
export function resolveExtensionFilter(
  subdir: string | null | undefined,
  state: ExtensionFilterState,
): ExtensionFilter | null {
  const key = subdirKey(subdir);
  const dirWhitelist = key && hasFilterFor(state.perDirWhitelist, key)
    ? state.perDirWhitelist[key]
    : undefined;
  const dirBlacklist = key && hasFilterFor(state.perDirBlacklist, key)
    ? state.perDirBlacklist[key]
    : undefined;

  if (dirWhitelist !== undefined || dirBlacklist !== undefined) {
    if (dirWhitelist !== undefined && dirWhitelist.length > 0) {
      return { mode: "whitelist", extensions: dirWhitelist };
    }
    if (dirBlacklist !== undefined && dirBlacklist.length > 0) {
      return { mode: "blacklist", extensions: dirBlacklist };
    }
    return null;
  }
  if (state.globalWhitelist.length > 0) {
    return { mode: "whitelist", extensions: state.globalWhitelist };
  }
  if (state.globalBlacklist.length > 0) {
    return { mode: "blacklist", extensions: state.globalBlacklist };
  }
  return null;
}

