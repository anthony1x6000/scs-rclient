export interface SubdirSyncResult {
  kept: string[];
  removed: string[];
}

/**
 * Splits the saved list by whether the mount still holds each entry.
 * Stored order is preserved on both sides, and a mount entry the user never
 * saved is ignored — a sync removes stale folders, it never adds new ones.
 */
export function partitionSubdirsByExistence(
  stored: readonly string[],
  existing: readonly string[],
): SubdirSyncResult {
  const found = new Set(existing);
  const kept: string[] = [];
  const removed: string[] = [];
  for (const entry of stored) {
    if (found.has(entry)) kept.push(entry);
    else removed.push(entry);
  }
  return { kept, removed };
}
