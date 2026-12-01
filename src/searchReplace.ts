/**
 * Pure helpers for the search-and-replace wizard: flattening the backend's
 * per-file match lists into a single navigable sequence, clamping navigation,
 * extracting a selection as the next search term, and applying a single-file
 * replace outcome to the cached result set.
 */

export interface TextMatch {
  line: number;
  column: number;
  start: number;
  end: number;
  before: string;
  matched: string;
  after: string;
  clippedBefore: boolean;
  clippedAfter: boolean;
}

export interface TextFileMatches {
  path: string;
  size: number;
  mtime: number | null;
  matches: TextMatch[];
}

export interface TextSearchResponse {
  files: TextFileMatches[];
  totalMatches: number;
  scannedFiles: number;
  skippedBinary: number;
  skippedLarge: number;
  truncated: boolean;
}

export interface MatchSpan {
  start: number;
  end: number;
}

export interface TextFileContent {
  path: string;
  content: string;
  size: number;
  mtime: number | null;
  /** The occurrence the editor should preselect. */
  match: TextMatch | null;
  /** Every match in the file, so the editor can highlight all of them. */
  spans: MatchSpan[];
  /** True when the backend capped `spans` for a very match-dense file. */
  spansTruncated: boolean;
}

export interface ReplaceOutcome {
  path: string;
  replaced: number;
  matches: TextMatch[];
  canUndo: boolean;
  canRedo: boolean;
}

export interface FileReplaceCount {
  path: string;
  replaced: number;
}

export interface MassReplaceOutcome {
  files: FileReplaceCount[];
  totalReplaced: number;
  changedFiles: number;
  canUndo: boolean;
  canRedo: boolean;
}

export interface HistoryStatus {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}

export interface HistoryOutcome {
  action: "undo" | "redo";
  label: string;
  files: string[];
  canUndo: boolean;
  canRedo: boolean;
}

export interface FlatMatch {
  path: string;
  fileIndex: number;
  matchIndex: number;
  globalIndex: number;
  match: TextMatch;
}

export function flattenMatches(files: readonly TextFileMatches[]): FlatMatch[] {
  const flat: FlatMatch[] = [];
  files.forEach((file, fileIndex) => {
    file.matches.forEach((match, matchIndex) => {
      flat.push({
        path: file.path,
        fileIndex,
        matchIndex,
        globalIndex: flat.length,
        match,
      });
    });
  });
  return flat;
}

export function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.max(0, Math.min(index, length - 1));
}

/** Moves one match in `direction`, stopping at the ends instead of wrapping. */
export function stepIndex(index: number, length: number, direction: 1 | -1): number {
  return clampIndex(index + direction, length);
}

/**
 * Trims the highlighted textarea range and returns null when it is empty.
 * Reversed drags are normalized.
 */
export function selectionSearchTerm(
  content: string,
  selectionStart: number,
  selectionEnd: number,
): string | null {
  const from = Math.max(0, Math.min(selectionStart, selectionEnd));
  const to = Math.min(content.length, Math.max(selectionStart, selectionEnd));
  const term = content.slice(from, to).trim();
  return term.length > 0 ? term : null;
}

/**
 * Compact label for a position, e.g. `9:9` for line 9 column 9. The wizard
 * shows it in the match gutter and the results header.
 */
export function formatLineColumn(line: number, column: number): string {
  return `${line}:${column}`;
}

export interface HighlightSegment {
  text: string;
  kind: "plain" | "match" | "active";
}

/**
 * Splits the editor content into plain and highlighted runs. `spans` is
 * backend-ordered and non-overlapping; `activeStart` marks the preselected
 * match so it can be drawn differently from the rest.
 */
export function highlightSegments(
  content: string,
  spans: readonly MatchSpan[],
  activeStart: number | null,
): HighlightSegment[] {
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const span of spans) {
    const start = Math.max(span.start, cursor);
    const end = Math.min(span.end, content.length);
    if (end <= start) continue;
    if (start > cursor) {
      segments.push({ text: content.slice(cursor, start), kind: "plain" });
    }
    segments.push({
      text: content.slice(start, end),
      kind: span.start === activeStart ? "active" : "match",
    });
    cursor = end;
  }
  if (cursor < content.length) {
    segments.push({ text: content.slice(cursor), kind: "plain" });
  }
  return segments;
}

export function massReplaceLabel(totalMatches: number, fileCount: number): string {
  const matches = totalMatches === 1 ? "1 match" : `${totalMatches} matches`;
  const files = fileCount === 1 ? "1 file" : `${fileCount} files`;
  return `Replace ${matches} in ${files}?`;
}

/**
 * Applies one file's post-replace match list to the cached results. Files with
 * no remaining matches disappear; the total is recomputed from the rows so the
 * header and mass-replace confirmation never drift.
 */
export function updateResultsAfterReplace(
  results: TextSearchResponse,
  outcome: ReplaceOutcome,
): TextSearchResponse {
  const files = results.files
    .map((file) => (file.path === outcome.path ? { ...file, matches: outcome.matches } : file))
    .filter((file) => file.matches.length > 0);
  return {
    ...results,
    files,
    totalMatches: files.reduce((sum, file) => sum + file.matches.length, 0),
  };
}

/**
 * Applies a file deletion to the cached results: the row disappears and the
 * total is recomputed so the header and mass-replace confirmation stay honest.
 */
export function removeFileFromResults(
  results: TextSearchResponse,
  path: string,
): TextSearchResponse {
  const files = results.files.filter((file) => file.path !== path);
  return {
    ...results,
    files,
    totalMatches: files.reduce((sum, file) => sum + file.matches.length, 0),
  };
}

/**
 * How many matches the replacement inserted at the active position. Zero means
 * the replaced occurrence is gone and the same index now points at the next
 * old match; a positive count means the replacement itself contains the
 * keyword, so navigation must step past the inserted matches.
 */
export function insertedMatchesAfterReplace(
  previousFileMatches: number,
  outcome: ReplaceOutcome,
): number {
  return Math.max(0, outcome.matches.length - Math.max(previousFileMatches - 1, 0));
}
