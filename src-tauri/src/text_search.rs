//! Literal search and replace over local UTF-8 text files.
//!
//! The renderer drives a match-at-a-time wizard, so this module owns three
//! things: finding matches with enough context to render, rewriting one file
//! atomically, and an undo/redo history of the writes it made. All paths are
//! validated through [`crate::webdav`]'s containment helpers before any I/O.

use std::collections::BTreeSet;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use crate::webdav;

/// Largest file the wizard will read. Bigger files are reported as skipped
/// rather than half-scanned: a truncated match list would make "replace all"
/// silently incomplete.
pub const MAX_TEXT_FILE_BYTES: u64 = 2 * 1024 * 1024;

/// Safety caps so a huge tree cannot turn one search into an unbounded IPC
/// payload. Hitting either one sets `truncated` on the response.
pub const MAX_SEARCH_FILES: usize = 4_000;
pub const MAX_TOTAL_MATCHES: usize = 5_000;
pub const MAX_KEYWORD_CHARS: usize = 1_024;

/// The editor highlights every match at once, which is capped separately from
/// the search response so one pathological file cannot flood the IPC payload.
pub const MAX_EDITOR_SPANS: usize = MAX_TOTAL_MATCHES;

/// History bounds. A record is kept whole even when it alone exceeds the byte
/// cap, so the most recent edit is always undoable.
pub const MAX_HISTORY_ENTRIES: usize = 100;
pub const MAX_HISTORY_BYTES: usize = 64 * 1024 * 1024;

const CONTEXT_UTF16_UNITS: usize = 160;
const BINARY_PROBE_BYTES: usize = 8 * 1024;

/// Extensions the wizard treats as text before the UTF-8 sniff runs. The list
/// is intentionally about authoring formats; opaque blobs with these
/// extensions are still rejected by the sniff.
const TEXT_EXTENSIONS: &[&str] = &[
    "html", "htm", "xhtml", "txt", "text", "md", "markdown", "rst", "adoc",
    "css", "scss", "sass", "less", "js", "mjs", "cjs", "jsx", "ts", "tsx",
    "vue", "svelte", "astro", "json", "jsonc", "json5", "xml", "xsl", "xslt",
    "svg", "csv", "tsv", "yml", "yaml", "toml", "ini", "cfg", "conf", "env",
    "log", "tex", "sql", "sh", "bash", "zsh", "fish", "py", "rb", "go", "rs",
    "java", "kt", "kts", "c", "h", "cc", "cpp", "cxx", "hpp", "cs", "php",
    "graphql", "gql", "properties", "plist", "manifest", "gitignore",
    "gitattributes", "editorconfig",
];

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextMatch {
    /// 1-based line number.
    pub line: usize,
    /// 1-based column measured in UTF-16 code units, matching a JS textarea.
    pub column: usize,
    /// UTF-16 offset of the match in the whole file.
    pub start: usize,
    /// UTF-16 offset one past the match in the whole file.
    pub end: usize,
    pub before: String,
    pub matched: String,
    pub after: String,
    pub clipped_before: bool,
    pub clipped_after: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFileMatches {
    pub path: String,
    pub size: u64,
    pub mtime: Option<u64>,
    pub matches: Vec<TextMatch>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextSearchResponse {
    pub files: Vec<TextFileMatches>,
    pub total_matches: usize,
    pub scanned_files: usize,
    pub skipped_binary: usize,
    pub skipped_large: usize,
    pub truncated: bool,
}

/// UTF-16 span of one match. The editor highlights these; it does not need the
/// context strings, so this stays cheap even for a match-dense file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchSpan {
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFileContent {
    pub path: String,
    pub content: String,
    pub size: u64,
    pub mtime: Option<u64>,
    /// The occurrence the editor asked for. One match is enough to place the
    /// preselection, and returning the whole list would rebuild every context
    /// string for a file that can hold thousands of matches.
    #[serde(rename = "match")]
    pub selected: Option<TextMatch>,
    /// Every match in the file, capped at [`MAX_EDITOR_SPANS`].
    pub spans: Vec<MatchSpan>,
    /// True when the file held more spans than the cap.
    pub spans_truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceOutcome {
    pub path: String,
    pub replaced: usize,
    /// Matches still present in this file after the write.
    pub matches: Vec<TextMatch>,
    pub can_undo: bool,
    pub can_redo: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileReplaceCount {
    pub path: String,
    pub replaced: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MassReplaceOutcome {
    pub files: Vec<FileReplaceCount>,
    pub total_replaced: usize,
    pub changed_files: usize,
    pub can_undo: bool,
    pub can_redo: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryStatus {
    pub can_undo: bool,
    pub can_redo: bool,
    pub undo_label: Option<String>,
    pub redo_label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryOutcome {
    /// "undo" or "redo".
    pub action: String,
    pub label: String,
    pub files: Vec<String>,
    pub can_undo: bool,
    pub can_redo: bool,
}

/// One file's before/after pair inside a history record.
#[derive(Debug, Clone)]
pub struct FileEdit {
    pub root: PathBuf,
    pub rel_path: String,
    pub before: String,
    pub after: String,
}

impl FileEdit {
    fn bytes(&self) -> usize {
        self.before.len() + self.after.len()
    }
}

#[derive(Debug, Clone)]
pub struct EditRecord {
    pub label: String,
    pub files: Vec<FileEdit>,
}

impl EditRecord {
    fn bytes(&self) -> usize {
        self.files.iter().map(FileEdit::bytes).sum()
    }
}

/// Backend-owned undo/redo stacks. The renderer only names the operation; the
/// exact bytes it wrote are kept here, so Ctrl+Z is not a second search.
#[derive(Debug, Default)]
pub struct EditHistory {
    undo: Vec<EditRecord>,
    redo: Vec<EditRecord>,
    bytes: usize,
}

#[derive(Clone, Default)]
pub struct TextEditState {
    pub history: Arc<Mutex<EditHistory>>,
}

/// What a bounded read produced.
#[derive(Debug)]
pub enum TextRead {
    Text(String),
    Binary,
    TooLarge,
}

pub fn is_text_extension(rel_path: &str) -> bool {
    let name = rel_path.rsplit('/').next().unwrap_or(rel_path);
    let Some((_, extension)) = name.rsplit_once('.') else {
        return false;
    };
    let extension = extension.to_ascii_lowercase();
    TEXT_EXTENSIONS.iter().any(|candidate| *candidate == extension)
}

/// NUL in the first few KiB is the cheap git heuristic; invalid UTF-8 catches
/// most remaining binaries (compressed archives, images, media containers).
pub fn decode_text(bytes: &[u8]) -> Option<String> {
    let probe = &bytes[..bytes.len().min(BINARY_PROBE_BYTES)];
    if probe.contains(&0) {
        return None;
    }
    String::from_utf8(bytes.to_vec()).ok()
}

/// Opens a file for reading without following a symlink at the final path, so
/// the check before the open cannot be defeated by swapping the name.
fn open_no_follow(path: &Path) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    options.open(path)
}

pub fn read_text_path(path: &Path) -> Result<TextRead, String> {
    let meta = fs::symlink_metadata(path)
        .map_err(|e| format!("Could not inspect {}: {e}", path.display()))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!("{} is not a regular file.", path.display()));
    }
    if meta.len() > MAX_TEXT_FILE_BYTES {
        return Ok(TextRead::TooLarge);
    }
    // Read through a cap as well: the metadata check above races a file that
    // grows between stat and read.
    let mut file = open_no_follow(path)
        .map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    let mut bytes = Vec::new();
    file.take(MAX_TEXT_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    if bytes.len() as u64 > MAX_TEXT_FILE_BYTES {
        return Ok(TextRead::TooLarge);
    }
    Ok(match decode_text(&bytes) {
        Some(text) => TextRead::Text(text),
        None => TextRead::Binary,
    })
}

/// Byte spans of literal, non-overlapping matches, sorted and merged.
pub fn find_match_byte_spans(text: &str, needle: &str, match_case: bool) -> Vec<(usize, usize)> {
    if needle.is_empty() {
        return Vec::new();
    }
    let mut spans: Vec<(usize, usize)> = if match_case {
        text.match_indices(needle)
            .map(|(start, found)| (start, start + found.len()))
            .collect()
    } else {
        case_insensitive_spans(text, needle)
    };
    spans.sort_unstable();
    let mut merged: Vec<(usize, usize)> = Vec::with_capacity(spans.len());
    for (start, end) in spans {
        if end <= start {
            continue;
        }
        match merged.last_mut() {
            Some((_, last_end)) if start < *last_end => {
                *last_end = (*last_end).max(end);
            }
            _ => merged.push((start, end)),
        }
    }
    merged
}

/// Case-insensitive matching over a lowercased copy, with a per-character map
/// back to the original so offsets survive Unicode case folding.
fn case_insensitive_spans(text: &str, needle: &str) -> Vec<(usize, usize)> {
    let needle_lower = needle.to_lowercase();
    if needle_lower.is_empty() {
        return Vec::new();
    }
    // Fast path for the overwhelmingly common ASCII case: no lowercased copy
    // or character map to build, just a byte window.
    if text.is_ascii() && needle.is_ascii() {
        let haystack = text.as_bytes();
        let needle_bytes = needle.as_bytes();
        let width = needle_bytes.len();
        let mut spans = Vec::new();
        let mut index = 0;
        while index + width <= haystack.len() {
            if haystack[index..index + width].eq_ignore_ascii_case(needle_bytes) {
                spans.push((index, index + width));
                index += width;
            } else {
                index += 1;
            }
        }
        return spans;
    }
    let mut lower = String::with_capacity(text.len());
    let mut lower_char_starts = Vec::new();
    let mut original = Vec::new();
    for (start, ch) in text.char_indices() {
        let end = start + ch.len_utf8();
        for lower_char in ch.to_lowercase() {
            lower_char_starts.push(lower.len());
            lower.push(lower_char);
            original.push((start, end));
        }
    }
    let mut spans = Vec::new();
    for (lower_start, found) in lower.match_indices(needle_lower.as_str()) {
        let lower_end = lower_start + found.len();
        let first = lower_char_starts.partition_point(|&start| start < lower_start);
        let Some(last) = lower_char_starts
            .partition_point(|&start| start < lower_end)
            .checked_sub(1)
        else {
            continue;
        };
        if lower_char_starts.get(first) != Some(&lower_start)
            || first >= original.len()
            || last >= original.len()
        {
            continue;
        }
        let start = original[first].0;
        let end = original[last].1;
        if end > start {
            spans.push((start, end));
        }
    }
    spans
}

/// Converts sorted, non-overlapping byte spans into UTF-16 offsets in one pass.
fn utf16_spans(text: &str, byte_spans: &[(usize, usize)]) -> Vec<(usize, usize)> {
    let mut out = Vec::with_capacity(byte_spans.len());
    let mut last_byte = 0;
    let mut utf16 = 0;
    for &(start, end) in byte_spans {
        if start < last_byte || end > text.len() || start >= end {
            continue;
        }
        utf16 += text[last_byte..start].encode_utf16().count();
        let match_start = utf16;
        let match_len = text[start..end].encode_utf16().count();
        utf16 += match_len;
        last_byte = end;
        out.push((match_start, match_start + match_len));
    }
    out
}

fn line_metrics(text: &str) -> (Vec<usize>, Vec<usize>) {
    let mut byte_starts = vec![0];
    let mut utf16_starts = vec![0];
    let mut utf16 = 0;
    for (index, ch) in text.char_indices() {
        utf16 += ch.len_utf16();
        if ch == '\n' {
            byte_starts.push(index + 1);
            utf16_starts.push(utf16);
        }
    }
    (byte_starts, utf16_starts)
}

/// Keeps the last `max_units` UTF-16 units. Iterates from the end and stops as
/// soon as the budget is full, so one very long line with many matches stays
/// linear instead of re-counting the whole prefix per match.
fn clip_left(text: &str, max_units: usize) -> (String, bool) {
    let mut units = 0;
    let mut start = text.len();
    for (index, ch) in text.char_indices().rev() {
        let width = ch.len_utf16();
        if units + width > max_units {
            return (text[start..].to_string(), true);
        }
        units += width;
        start = index;
    }
    (text[start..].to_string(), false)
}

/// Reads forward from just after a match, stopping at the end of its line or
/// when the context budget is full. `true` means the budget cut the line short.
fn clip_after(text: &str, max_units: usize) -> (String, bool) {
    let mut units = 0;
    let mut end = 0;
    for (index, ch) in text.char_indices() {
        if ch == '\n' {
            let line_end = if index > 0 && text.as_bytes()[index - 1] == b'\r' {
                index - 1
            } else {
                index
            };
            return (text[..line_end].to_string(), false);
        }
        let width = ch.len_utf16();
        if units + width > max_units {
            return (text[..index].to_string(), true);
        }
        units += width;
        end = index + ch.len_utf8();
    }
    (text[..end].to_string(), false)
}


/// Finds every literal match and the single-line context the wizard renders.
pub fn search_text(text: &str, needle: &str, match_case: bool) -> Vec<TextMatch> {
    search_text_limited(text, needle, match_case, usize::MAX).0
}

/// Like [`search_text`], but stops after `limit` matches and reports whether
/// the file had more. The whole-response cap is applied here so one huge file
/// cannot build an unbounded list of context strings before being truncated.
pub fn search_text_limited(
    text: &str,
    needle: &str,
    match_case: bool,
    limit: usize,
) -> (Vec<TextMatch>, bool) {
    let mut byte_spans = find_match_byte_spans(text, needle, match_case);
    if byte_spans.is_empty() {
        return (Vec::new(), false);
    }
    let truncated = byte_spans.len() > limit;
    byte_spans.truncate(limit);
    if byte_spans.is_empty() {
        return (Vec::new(), true);
    }
    let utf16 = utf16_spans(text, &byte_spans);
    let (line_starts, line_utf16_starts) = line_metrics(text);
    let mut out = Vec::with_capacity(byte_spans.len());
    for (&(start, end), &(utf16_start, utf16_end)) in byte_spans.iter().zip(utf16.iter()) {
        out.push(build_match(
            text,
            &line_starts,
            &line_utf16_starts,
            start,
            end,
            utf16_start,
            utf16_end,
        ));
    }
    (out, truncated)
}

/// The match at `occurrence` in file order, building context for that one
/// match only. The editor needs a single preselection; returning the whole
/// list would duplicate the work the search response already capped.
pub fn nth_match(
    text: &str,
    needle: &str,
    match_case: bool,
    occurrence: usize,
) -> Option<TextMatch> {
    let spans = find_match_byte_spans(text, needle, match_case);
    let &(start, end) = spans.get(occurrence)?;
    let utf16_start = text[..start].encode_utf16().count();
    let utf16_end = utf16_start + text[start..end].encode_utf16().count();
    let (line_starts, line_utf16_starts) = line_metrics(text);
    Some(build_match(
        text,
        &line_starts,
        &line_utf16_starts,
        start,
        end,
        utf16_start,
        utf16_end,
    ))
}

fn build_match(
    text: &str,
    line_starts: &[usize],
    line_utf16_starts: &[usize],
    start: usize,
    end: usize,
    utf16_start: usize,
    utf16_end: usize,
) -> TextMatch {
    let line_index = line_starts
        .partition_point(|&line_start| line_start <= start)
        .saturating_sub(1);
    let line_start = line_starts[line_index];
    let before_source = &text[line_start..start];
    let (before, clipped_before) = clip_left(before_source, CONTEXT_UTF16_UNITS);
    let (after, clipped_after) = clip_after(&text[end..], CONTEXT_UTF16_UNITS);
    TextMatch {
        line: line_index + 1,
        column: utf16_start - line_utf16_starts[line_index] + 1,
        start: utf16_start,
        end: utf16_end,
        before,
        matched: text[start..end].to_string(),
        after,
        clipped_before,
        clipped_after,
    }
}

/// Replaces exactly one match; `None` means the occurrence disappeared since
/// the search that produced it.
pub fn replace_occurrence(
    text: &str,
    needle: &str,
    replacement: &str,
    match_case: bool,
    occurrence: usize,
) -> Option<String> {
    let spans = find_match_byte_spans(text, needle, match_case);
    let (start, end) = *spans.get(occurrence)?;
    let mut out = String::with_capacity(text.len() + replacement.len());
    out.push_str(&text[..start]);
    out.push_str(replacement);
    out.push_str(&text[end..]);
    Some(out)
}

/// Replaces every match and returns the new text plus the number replaced.
pub fn replace_all_in_text(
    text: &str,
    needle: &str,
    replacement: &str,
    match_case: bool,
) -> (String, usize) {
    let spans = find_match_byte_spans(text, needle, match_case);
    if spans.is_empty() {
        return (text.to_string(), 0);
    }
    let mut out = String::with_capacity(text.len() + spans.len() * replacement.len());
    let mut last = 0;
    for &(start, end) in &spans {
        out.push_str(&text[last..start]);
        out.push_str(replacement);
        last = end;
    }
    out.push_str(&text[last..]);
    (out, spans.len())
}

fn validate_search(search: &str) -> Result<(), String> {
    if search.is_empty() {
        return Err("Enter a keyword to search for.".to_string());
    }
    if search.chars().count() > MAX_KEYWORD_CHARS {
        return Err(format!(
            "The keyword is longer than {MAX_KEYWORD_CHARS} characters."
        ));
    }
    Ok(())
}

/// Scans the local working copy for literal matches. The walk skips excluded
/// folders and symlinks (via `webdav`), then this layer keeps text extensions
/// and rejects binary or oversized bodies.
pub fn search_local_text_files(
    root: &Path,
    keyword: &str,
    match_case: bool,
    exclude_folders: &[String],
) -> Result<TextSearchResponse, String> {
    validate_search(keyword)?;
    let candidates = webdav::collect_local_files_with_mtime_excluding(root, exclude_folders, None);
    let mut files = Vec::new();
    let mut total_matches = 0usize;
    let mut scanned_files = 0usize;
    let mut skipped_binary = 0usize;
    let mut skipped_large = 0usize;
    let mut truncated = false;

    for (path, rel_path, size, mtime) in candidates {
        if !is_text_extension(&rel_path) {
            continue;
        }
        if scanned_files >= MAX_SEARCH_FILES {
            truncated = true;
            break;
        }
        if size > MAX_TEXT_FILE_BYTES {
            skipped_large += 1;
            continue;
        }
        if total_matches >= MAX_TOTAL_MATCHES {
            truncated = true;
            break;
        }
        let text = match read_text_path(&path) {
            Ok(TextRead::Text(text)) => text,
            Ok(TextRead::Binary) => {
                skipped_binary += 1;
                continue;
            }
            Ok(TextRead::TooLarge) => {
                skipped_large += 1;
                continue;
            }
            // A file the walk saw but cannot read (permissions, a race with a
            // delete) must not abort the whole search.
            Err(_) => continue,
        };
        scanned_files += 1;
        let remaining = MAX_TOTAL_MATCHES - total_matches;
        let (matches, file_truncated) =
            search_text_limited(&text, keyword, match_case, remaining);
        if matches.is_empty() {
            continue;
        }
        total_matches += matches.len();
        files.push(TextFileMatches {
            path: rel_path,
            size,
            mtime,
            matches,
        });
        if file_truncated {
            truncated = true;
            break;
        }
    }

    Ok(TextSearchResponse {
        files,
        total_matches,
        scanned_files,
        skipped_binary,
        skipped_large,
        truncated,
    })
}

pub fn read_text_file_at(
    root: &Path,
    rel_path: &str,
    search: &str,
    match_case: bool,
    occurrence: usize,
) -> Result<TextFileContent, String> {
    if !is_text_extension(rel_path) || !webdav::is_safe_relative_path(rel_path) {
        return Err("Invalid file path.".to_string());
    }
    validate_search(search)?;
    let path = webdav::safe_join_path(root, rel_path)?;
    let meta = fs::symlink_metadata(&path)
        .map_err(|e| format!("Could not inspect {rel_path}: {e}"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!("{rel_path} is not a regular file."));
    }
    if meta.len() > MAX_TEXT_FILE_BYTES {
        return Err(format!(
            "{rel_path} is larger than {} bytes and cannot be edited here.",
            MAX_TEXT_FILE_BYTES
        ));
    }
    let text = match read_text_path(&path)? {
        TextRead::Text(text) => text,
        TextRead::Binary => return Err(format!("{rel_path} is not UTF-8 text.")),
        TextRead::TooLarge => {
            return Err(format!(
                "{rel_path} is larger than {} bytes and cannot be edited here.",
                MAX_TEXT_FILE_BYTES
            ))
        }
    };
    let selected = nth_match(&text, search, match_case, occurrence)
        .ok_or_else(|| "That match no longer exists. Search again.".to_string())?;
    let byte_spans = find_match_byte_spans(&text, search, match_case);
    let spans_truncated = byte_spans.len() > MAX_EDITOR_SPANS;
    let spans = utf16_spans(&text, &byte_spans[..byte_spans.len().min(MAX_EDITOR_SPANS)])
        .into_iter()
        .map(|(start, end)| MatchSpan { start, end })
        .collect();
    Ok(TextFileContent {
        path: rel_path.to_string(),
        content: text,
        size: meta.len(),
        mtime: webdav::get_metadata_mtime(&meta),
        selected: Some(selected),
        spans,
        spans_truncated,
    })
}

/// Deletes one regular text file from the local working copy. Removing a file
/// is not part of the undo history, so the renderer confirms before calling;
/// symlinks, directories, and non-text extensions are refused so a stale
/// renderer path cannot delete something the wizard never showed.
pub fn delete_text_file_at(root: &Path, rel_path: &str) -> Result<(), String> {
    if !is_text_extension(rel_path) || !webdav::is_safe_relative_path(rel_path) {
        return Err("Invalid file path.".to_string());
    }
    let path = webdav::safe_join_path(root, rel_path)?;
    let meta = fs::symlink_metadata(&path)
        .map_err(|e| format!("Could not inspect {rel_path}: {e}"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!("{rel_path} is not a regular file."));
    }
    fs::remove_file(&path).map_err(|e| format!("Could not delete {rel_path}: {e}"))
}

#[derive(Debug)]
pub struct SingleReplace {
    pub outcome: ReplaceOutcome,
    pub edit: Option<FileEdit>,
}

pub fn replace_occurrence_in_file(
    root: &Path,
    rel_path: &str,
    search: &str,
    replacement: &str,
    match_case: bool,
    occurrence: usize,
    expected: &str,
) -> Result<SingleReplace, String> {
    validate_search(search)?;
    if !is_text_extension(rel_path) || !webdav::is_safe_relative_path(rel_path) {
        return Err("Invalid file path.".to_string());
    }
    let path = webdav::safe_join_path(root, rel_path)?;
    let meta = fs::symlink_metadata(&path)
        .map_err(|e| format!("Could not inspect {rel_path}: {e}"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!("{rel_path} is not a regular file."));
    }
    if meta.len() > MAX_TEXT_FILE_BYTES {
        return Err(format!("{rel_path} is too large to edit."));
    }
    let text = match read_text_path(&path)? {
        TextRead::Text(text) => text,
        TextRead::Binary => return Err(format!("{rel_path} is not UTF-8 text.")),
        TextRead::TooLarge => return Err(format!("{rel_path} is too large to edit.")),
    };
    let spans = find_match_byte_spans(&text, search, match_case);
    if occurrence >= spans.len() {
        return Err("That match no longer exists. Search again.".to_string());
    }
    let (start, end) = spans[occurrence];
    if &text[start..end] != expected {
        return Err("That match changed on disk. Search again.".to_string());
    }
    let mut new_text = String::with_capacity(text.len() + replacement.len());
    new_text.push_str(&text[..start]);
    new_text.push_str(replacement);
    new_text.push_str(&text[end..]);
    let changed = new_text != text;
    if changed {
        write_text_atomic(&path, &new_text)?;
    }
    let matches = search_text(&new_text, search, match_case);
    Ok(SingleReplace {
        outcome: ReplaceOutcome {
            path: rel_path.to_string(),
            replaced: if changed { 1 } else { 0 },
            matches,
            can_undo: false,
            can_redo: false,
        },
        edit: changed.then(|| FileEdit {
            root: root.to_path_buf(),
            rel_path: rel_path.to_string(),
            before: text,
            after: new_text,
        }),
    })
}

#[derive(Debug)]
pub struct MassReplace {
    pub outcome: MassReplaceOutcome,
    pub edits: Vec<FileEdit>,
}

/// Replaces every match in the exact file list the search returned. Writes are
/// applied one file at a time; a failed write rolls the earlier files back so a
/// batch never leaves a half-applied tree.
pub fn replace_all_in_files(
    root: &Path,
    rel_paths: &[String],
    search: &str,
    replacement: &str,
    match_case: bool,
) -> Result<MassReplace, String> {
    validate_search(search)?;
    let mut unique = BTreeSet::new();
    for rel_path in rel_paths {
        if !is_text_extension(rel_path) || !webdav::is_safe_relative_path(rel_path) {
            return Err("Invalid file path.".to_string());
        }
        unique.insert(rel_path.clone());
    }
    if unique.len() > MAX_SEARCH_FILES {
        return Err("Too many files to replace at once.".to_string());
    }

    let mut edits: Vec<FileEdit> = Vec::new();
    let mut counts = Vec::new();
    let mut total_replaced = 0usize;

    for rel_path in unique {
        let path = webdav::safe_join_path(root, &rel_path)?;
        let meta = match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() => meta,
            Ok(_) => continue,
            Err(_) => continue,
        };
        if meta.len() > MAX_TEXT_FILE_BYTES {
            continue;
        }
        let text = match read_text_path(&path) {
            Ok(TextRead::Text(text)) => text,
            Ok(TextRead::Binary) | Ok(TextRead::TooLarge) => continue,
            Err(_) => continue,
        };
        let (new_text, replaced) = replace_all_in_text(&text, search, replacement, match_case);
        if replaced == 0 || new_text == text {
            continue;
        }
        if let Err(error) = write_text_atomic(&path, &new_text) {
            for edit in edits.iter().rev() {
                let _ = apply_expected(&edit.root, &edit.rel_path, &edit.after, &edit.before);
            }
            return Err(error);
        }
        total_replaced += replaced;
        counts.push(FileReplaceCount {
            path: rel_path.clone(),
            replaced,
        });
        edits.push(FileEdit {
            root: root.to_path_buf(),
            rel_path,
            before: text,
            after: new_text,
        });
    }

    Ok(MassReplace {
        outcome: MassReplaceOutcome {
            changed_files: edits.len(),
            files: counts,
            total_replaced,
            can_undo: false,
            can_redo: false,
        },
        edits,
    })
}

impl EditHistory {
    pub fn status(&self) -> HistoryStatus {
        HistoryStatus {
            can_undo: !self.undo.is_empty(),
            can_redo: !self.redo.is_empty(),
            undo_label: self.undo.last().map(|record| record.label.clone()),
            redo_label: self.redo.last().map(|record| record.label.clone()),
        }
    }

    pub fn record(&mut self, record: EditRecord) {
        if record.files.is_empty() {
            return;
        }
        let redo_bytes: usize = self.redo.iter().map(EditRecord::bytes).sum();
        self.bytes = self.bytes.saturating_sub(redo_bytes);
        self.redo.clear();
        self.bytes += record.bytes();
        self.undo.push(record);
        while self.undo.len() > MAX_HISTORY_ENTRIES
            || (self.bytes > MAX_HISTORY_BYTES && self.undo.len() > 1)
        {
            let removed = self.undo.remove(0);
            self.bytes = self.bytes.saturating_sub(removed.bytes());
        }
    }

    pub fn undo(&mut self) -> Result<Option<HistoryOutcome>, String> {
        let Some(record) = self.undo.pop() else {
            return Ok(None);
        };
        let mut applied: Vec<usize> = Vec::new();
        for (index, edit) in record.files.iter().enumerate().rev() {
            if let Err(error) =
                apply_expected(&edit.root, &edit.rel_path, &edit.after, &edit.before)
            {
                for &done in applied.iter().rev() {
                    let edit = &record.files[done];
                    let _ = apply_expected(&edit.root, &edit.rel_path, &edit.before, &edit.after);
                }
                self.undo.push(record);
                return Err(error);
            }
            applied.push(index);
        }
        let files = record
            .files
            .iter()
            .map(|edit| edit.rel_path.clone())
            .collect();
        let label = record.label.clone();
        self.redo.push(record);
        Ok(Some(HistoryOutcome {
            action: "undo".to_string(),
            label,
            files,
            can_undo: !self.undo.is_empty(),
            can_redo: !self.redo.is_empty(),
        }))
    }

    pub fn redo(&mut self) -> Result<Option<HistoryOutcome>, String> {
        let Some(record) = self.redo.pop() else {
            return Ok(None);
        };
        let mut applied: Vec<usize> = Vec::new();
        for (index, edit) in record.files.iter().enumerate() {
            if let Err(error) =
                apply_expected(&edit.root, &edit.rel_path, &edit.before, &edit.after)
            {
                for &done in applied.iter().rev() {
                    let edit = &record.files[done];
                    let _ = apply_expected(&edit.root, &edit.rel_path, &edit.after, &edit.before);
                }
                self.redo.push(record);
                return Err(error);
            }
            applied.push(index);
        }
        let files = record
            .files
            .iter()
            .map(|edit| edit.rel_path.clone())
            .collect();
        let label = record.label.clone();
        self.undo.push(record);
        Ok(Some(HistoryOutcome {
            action: "redo".to_string(),
            label,
            files,
            can_undo: !self.undo.is_empty(),
            can_redo: !self.redo.is_empty(),
        }))
    }
}

fn apply_expected(root: &Path, rel_path: &str, expected: &str, replacement: &str) -> Result<(), String> {
    let path = webdav::safe_join_path(root, rel_path)?;
    let meta = fs::symlink_metadata(&path)
        .map_err(|e| format!("Could not inspect {rel_path}: {e}"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!("{rel_path} is no longer a regular file."));
    }
    if meta.len() as usize != expected.len() {
        return Err(format!(
            "{rel_path} changed on disk since this edit. Refresh before undoing."
        ));
    }
    // Read through the handle that was opened without following a symlink,
    // and compare bytes directly: a same-length rewrite is still caught.
    let mut bytes = Vec::with_capacity(expected.len());
    open_no_follow(&path)
        .map_err(|e| format!("Could not read {rel_path}: {e}"))?
        .take(expected.len() as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Could not read {rel_path}: {e}"))?;
    if bytes != expected.as_bytes() {
        return Err(format!(
            "{rel_path} changed on disk since this edit. Refresh before undoing."
        ));
    }
    write_text_atomic(&path, replacement)
}

/// Writes through a unique sibling temp file and renames over the target, so a
/// failed write never truncates the only copy. The file's permission bits
/// are preserved.
fn write_text_atomic(path: &Path, content: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("{} has no parent directory.", path.display()))?;
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(format!(
                "Refusing to replace {}: not a regular file.",
                path.display()
            ));
        }
    }

    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let mut temp_path: Option<PathBuf> = None;
    for _ in 0..64 {
        // Unpredictable, target-independent sibling name: the noise mixes the
        // clock, pid, OS-seeded hashing, and a counter, and `create_new` makes
        // the path ours before any byte is written.
        let mut noise = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos() as u64)
            .unwrap_or(0);
        noise ^= noise << 13;
        noise ^= noise >> 7;
        noise ^= noise << 17;
        noise ^= std::process::id() as u64;
        noise ^= {
            use std::hash::{BuildHasher, Hasher};
            std::collections::hash_map::RandomState::new()
                .build_hasher()
                .finish()
        };
        noise ^= COUNTER
            .fetch_add(1, Ordering::Relaxed)
            .wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let candidate = parent.join(format!(".scs-edit-{noise:016x}.tmp"));
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        match options.open(&candidate) {
            Ok(mut file) => {
                let result: std::io::Result<()> = (|| {
                    file.write_all(content.as_bytes())?;
                    file.sync_all()
                })();
                if let Err(error) = result {
                    drop(file);
                    let _ = fs::remove_file(&candidate);
                    return Err(format!("Could not write {}: {error}", path.display()));
                }
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    // Handle-based, so a path swapped onto the temp after
                    // creation cannot redirect the chmod. Preserve the whole
                    // permission triplet: an edit must not silently drop group
                    // or other access the file had before.
                    if let Ok(prior) = fs::symlink_metadata(path) {
                        if prior.is_file() {
                            let mode =
                                fs::Permissions::from_mode(prior.permissions().mode() & 0o777);
                            if let Err(error) = file.set_permissions(mode) {
                                drop(file);
                                let _ = fs::remove_file(&candidate);
                                return Err(format!(
                                    "Could not preserve permissions on {}: {error}",
                                    path.display()
                                ));
                            }
                        }
                    }
                }
                drop(file);
                temp_path = Some(candidate);
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(format!(
                    "Could not create a temporary file next to {}: {error}",
                    path.display()
                ))
            }
        }
    }
    let temp_path = temp_path.ok_or_else(|| {
        format!(
            "Could not create a temporary file next to {}.",
            path.display()
        )
    })?;

    if let Err(error) = fs::rename(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(format!("Could not replace {}: {error}", path.display()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "scs-text-search-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn write_file(root: &Path, rel_path: &str, contents: &str) {
        let path = root.join(rel_path);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, contents).unwrap();
    }

    #[test]
    fn text_extension_allowlist_is_case_insensitive() {
        assert!(is_text_extension("index.HTML"));
        assert!(is_text_extension("notes.txt"));
        assert!(is_text_extension("nested/style.css"));
        assert!(!is_text_extension("photo.png"));
        assert!(!is_text_extension("archive.tar.gz"));
        assert!(!is_text_extension("README"));
    }

    #[test]
    fn decode_rejects_binary_and_invalid_utf8() {
        assert!(decode_text(b"plain text").is_some());
        assert!(decode_text(b"nul\0byte").is_none());
        assert!(decode_text(&[0xff, 0xfe, 0x00]).is_none());
    }

    #[test]
    fn case_sensitive_search_finds_exact_case_only() {
        let text = "Hello hello HELLO";
        let matches = search_text(text, "hello", true);
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].matched, "hello");
        assert_eq!(matches[0].line, 1);
        assert_eq!(matches[0].column, 7);
    }

    #[test]
    fn case_insensitive_search_finds_every_spelling() {
        let text = "Hello hello HELLO";
        let matches = search_text(text, "hello", false);
        assert_eq!(matches.len(), 3);
    }

    #[test]
    fn match_offsets_are_utf16() {
        let text = "😀 hello";
        let matches = search_text(text, "hello", true);
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].start, 3);
        assert_eq!(matches[0].end, 8);
        assert_eq!(matches[0].column, 4);
        assert_eq!(matches[0].before, "😀 ");
    }

    #[test]
    fn long_line_context_is_clipped() {
        let text = format!("{}needle{}", "x".repeat(500), "y".repeat(500));
        let matches = search_text(&text, "needle", true);
        assert_eq!(matches.len(), 1);
        assert!(matches[0].clipped_before);
        assert!(matches[0].clipped_after);
        assert!(matches[0].before.encode_utf16().count() <= CONTEXT_UTF16_UNITS);
        assert!(matches[0].after.encode_utf16().count() <= CONTEXT_UTF16_UNITS);
    }

    #[test]
    fn replace_occurrence_changes_only_that_match() {
        let text = "one two one";
        let replaced = replace_occurrence(text, "one", "ONE", true, 1).unwrap();
        assert_eq!(replaced, "one two ONE");
        assert!(replace_occurrence(text, "one", "ONE", true, 2).is_none());
    }

    #[test]
    fn replace_all_counts_and_preserves_utf8() {
        let (text, count) = replace_all_in_text("a😀a", "a", "b", true);
        assert_eq!(count, 2);
        assert_eq!(text, "b😀b");
    }

    #[test]
    fn replace_preserves_crlf() {
        let (text, count) = replace_all_in_text("a\r\nb\r\n", "a", "x", true);
        assert_eq!(count, 1);
        assert_eq!(text, "x\r\nb\r\n");
    }

    #[test]
    fn limited_search_reports_truncation_without_building_the_rest() {
        let text = "a".repeat(MAX_TOTAL_MATCHES + 10);
        let (matches, truncated) =
            search_text_limited(&text, "a", true, MAX_TOTAL_MATCHES);
        assert_eq!(matches.len(), MAX_TOTAL_MATCHES);
        assert!(truncated);
        assert_eq!(matches.last().map(|m| m.start), Some(MAX_TOTAL_MATCHES - 1));

        let (all, truncated) = search_text_limited(&text, "a", true, usize::MAX);
        assert_eq!(all.len(), MAX_TOTAL_MATCHES + 10);
        assert!(!truncated);
    }

    #[test]
    fn nth_match_returns_only_the_requested_occurrence() {
        let text = "one two one";
        let first = nth_match(text, "one", true, 0).unwrap();
        assert_eq!((first.start, first.column), (0, 1));
        let second = nth_match(text, "one", true, 1).unwrap();
        assert_eq!((second.start, second.column), (8, 9));
        assert!(nth_match(text, "one", true, 2).is_none());
    }

    #[test]
    fn read_text_file_lists_every_match_span() {
        let root = temp_root("read-spans");
        write_file(&root, "file.txt", "one two one");
        let content = read_text_file_at(&root, "file.txt", "one", true, 0).unwrap();
        assert_eq!(
            content.spans,
            vec![
                MatchSpan { start: 0, end: 3 },
                MatchSpan { start: 8, end: 11 },
            ]
        );
        assert!(!content.spans_truncated);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn delete_text_file_removes_a_regular_text_file() {
        let root = temp_root("delete");
        write_file(&root, "nested/gone.html", "<p>hi</p>");
        delete_text_file_at(&root, "nested/gone.html").unwrap();
        assert!(!root.join("nested/gone.html").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn delete_text_file_rejects_unsafe_paths_and_non_text_files() {
        let root = temp_root("delete-invalid");
        write_file(&root, "keep.txt", "keep");
        write_file(&root, "photo.png", "keep");
        assert!(delete_text_file_at(&root, "../keep.txt").is_err());
        assert!(delete_text_file_at(&root, "photo.png").is_err());
        assert!(delete_text_file_at(&root, "missing.txt").is_err());
        assert!(root.join("keep.txt").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn delete_text_file_refuses_symlinks() {
        use std::os::unix::fs::symlink;
        let root = temp_root("delete-link");
        write_file(&root, "real/target.txt", "keep");
        symlink(root.join("real/target.txt"), root.join("link.txt")).unwrap();
        let error = delete_text_file_at(&root, "link.txt").unwrap_err();
        assert!(error.contains("not a regular file"));
        assert!(root.join("real/target.txt").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn read_text_file_returns_the_requested_match_only() {
        let root = temp_root("read-match");
        write_file(&root, "file.txt", "one two one");
        let content = read_text_file_at(&root, "file.txt", "one", true, 1).unwrap();
        let selected = content.selected.unwrap();
        assert_eq!(selected.start, 8);
        assert_eq!(selected.matched, "one");
        let error = read_text_file_at(&root, "file.txt", "one", true, 2).unwrap_err();
        assert!(error.contains("no longer exists"));
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn replace_preserves_the_file_mode() {
        use std::os::unix::fs::PermissionsExt;
        let root = temp_root("mode");
        write_file(&root, "file.txt", "one");
        let path = root.join("file.txt");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        replace_occurrence_in_file(&root, "file.txt", "one", "ONE", true, 0, "one").unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o640);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn empty_keyword_is_rejected() {
        let root = temp_root("empty-keyword");
        let error = search_local_text_files(&root, "", false, &[]).unwrap_err();
        assert!(error.contains("keyword"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn search_walks_text_files_and_skips_binary() {
        let root = temp_root("walk");
        write_file(&root, "a.html", "Hello world hello");
        write_file(&root, "nested/b.txt", "hello");
        write_file(&root, "bin.html", "hello\0binary");
        write_file(&root, "photo.png", "hello");

        let response = search_local_text_files(&root, "hello", false, &[]).unwrap();
        assert_eq!(response.total_matches, 3);
        assert_eq!(response.scanned_files, 2);
        assert_eq!(response.skipped_binary, 1);
        assert_eq!(response.files.len(), 2);
        assert_eq!(response.files[0].path, "a.html");
        assert_eq!(response.files[1].path, "nested/b.txt");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn search_stops_at_the_total_match_cap() {
        let root = temp_root("total-cap");
        write_file(&root, "many.txt", &"a".repeat(MAX_TOTAL_MATCHES + 10));

        let response = search_local_text_files(&root, "a", true, &[]).unwrap();
        assert_eq!(response.total_matches, MAX_TOTAL_MATCHES);
        assert_eq!(response.files.len(), 1);
        assert_eq!(response.files[0].matches.len(), MAX_TOTAL_MATCHES);
        assert!(response.truncated);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn search_skips_oversized_text_files() {
        let root = temp_root("oversized");
        fs::write(
            root.join("big.txt"),
            vec![b'a'; MAX_TEXT_FILE_BYTES as usize + 1],
        )
        .unwrap();

        let response = search_local_text_files(&root, "a", true, &[]).unwrap();
        assert_eq!(response.skipped_large, 1);
        assert_eq!(response.scanned_files, 0);
        assert_eq!(response.total_matches, 0);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn excluded_folder_is_not_searched() {
        let root = temp_root("excluded");
        write_file(&root, "keep.txt", "needle");
        write_file(&root, "vendor/skip.txt", "needle");

        let response =
            search_local_text_files(&root, "needle", true, &["vendor".to_string()]).unwrap();
        assert_eq!(response.total_matches, 1);
        assert_eq!(response.files[0].path, "keep.txt");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn history_undo_redo_roundtrip() {
        let root = temp_root("history");
        write_file(&root, "file.txt", "one two one");

        let single =
            replace_occurrence_in_file(&root, "file.txt", "one", "ONE", true, 0, "one").unwrap();
        assert_eq!(single.outcome.replaced, 1);
        let edit = single.edit.unwrap();
        assert_eq!(fs::read_to_string(root.join("file.txt")).unwrap(), "ONE two one");

        let mut history = EditHistory::default();
        history.record(EditRecord {
            label: "replace in file.txt".to_string(),
            files: vec![edit],
        });
        assert!(history.status().can_undo);
        assert!(!history.status().can_redo);

        let undone = history.undo().unwrap().unwrap();
        assert_eq!(undone.action, "undo");
        assert_eq!(fs::read_to_string(root.join("file.txt")).unwrap(), "one two one");
        assert!(history.status().can_redo);

        let redone = history.redo().unwrap().unwrap();
        assert_eq!(redone.action, "redo");
        assert_eq!(fs::read_to_string(root.join("file.txt")).unwrap(), "ONE two one");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn history_refuses_to_overwrite_external_changes() {
        let root = temp_root("history-external");
        write_file(&root, "file.txt", "one");

        let single =
            replace_occurrence_in_file(&root, "file.txt", "one", "ONE", true, 0, "one").unwrap();
        let mut history = EditHistory::default();
        history.record(EditRecord {
            label: "replace in file.txt".to_string(),
            files: vec![single.edit.unwrap()],
        });
        fs::write(root.join("file.txt"), "edited elsewhere").unwrap();

        let error = history.undo().unwrap_err();
        assert!(error.contains("changed on disk"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn replace_refuses_a_stale_match() {
        let root = temp_root("stale-match");
        write_file(&root, "file.txt", "one two one");

        let error =
            replace_occurrence_in_file(&root, "file.txt", "one", "ONE", true, 0, "two")
                .unwrap_err();
        assert!(error.contains("changed on disk"));
        assert_eq!(fs::read_to_string(root.join("file.txt")).unwrap(), "one two one");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn mass_replace_writes_every_file() {
        let root = temp_root("mass");
        write_file(&root, "a.txt", "cat cat");
        write_file(&root, "b.html", "<p>cat</p>");

        let mass = replace_all_in_files(
            &root,
            &["a.txt".to_string(), "b.html".to_string()],
            "cat",
            "dog",
            true,
        )
        .unwrap();
        assert_eq!(mass.outcome.total_replaced, 3);
        assert_eq!(mass.outcome.changed_files, 2);
        assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), "dog dog");
        assert_eq!(
            fs::read_to_string(root.join("b.html")).unwrap(),
            "<p>dog</p>"
        );
        let _ = fs::remove_dir_all(root);
    }
}
