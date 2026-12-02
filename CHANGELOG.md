# Changelog

## Console Bar Fills the Pane Width

- **Full-Width Control Row**: Pause follow, Clear, Copy, Open folder, Search & replace, and the exclusion/extension controls now stretch so the row spans the console pane, ending where the progress strip and console output do instead of at the last button's content.
- **Wrapping Still Fills**: Buttons wrap by a shared minimum width and then share the free space of their own row, so a narrow window still fills edge to edge instead of leaving a leftover button and empty space on the right.
- **Tests**: Vitest renders the console and asserts every control stays inside the fill-width row.

## Subdirectory Clear and Mount Sync

- **Clear All**: Settings now has a Clear All button that removes every saved subdirectory and clears the current selection and bulk ticks, so the next action starts from an empty list.
- **Sync to Mount**: Sync to mount re-checks each saved subdirectory against the local mount directory and drops the ones that no longer exist on disk. It only removes — a folder on disk that was never saved is not added — and it reports the outcome ("Removed N", or "Already in sync").
- **Selection Follows**: A cleared or synced-away folder is unselected in the same write, and the folder dropdown refreshes immediately instead of showing entries the mount no longer has.
- **Backend**: The new `retain_existing_local_subdirs` command resolves the mount dir with the same containment rules as transfers, rejects absolute/traversal/backslash entries, and requires each kept entry to still be a directory.
- **Tests**: Vitest covers the kept/removed partition (order, missing mount, no imports from disk); Rust unit tests cover existing, nested, file-not-a-directory, escaping, and missing-mount entries.

## One Horizontal Edge For The Whole Window

- **AppFrame Owns The Inset**: The window body now wraps its stacked rows in a single frame that carries the second padding step. Action buttons, the transfer strip, the console buttons and output, inline exclusion panels, the directory picker, and the credential row all begin at the same x on both sides instead of each row deciding for itself.
- **Rows Stop Insetting Themselves**: The action list, console rows, inline panels, directory row, and the transfer strip dropped their own outer horizontal padding or margin, so the edge exists in one place and cannot drift row by row.
- **Documented Contract**: `docs/ui-layout.md` states the rule — the frame owns the edge, rows only pad inside their own box — with the progress-strip regression as the worked example.
- **Tests**: Vitest renders the frame and asserts it carries the horizontal inset and keeps its rows inside.

## Progress Strip Fits the Window

- **Aligned With the Rest of the UI**: The transfer strip above the console used to start at the window gutter while every neighbouring row — action buttons, console output, directory picker — is inset one step further, so the bar and its border stuck out on both sides. It now carries the same horizontal inset and lines up with them. The finished/failed strip gets the same treatment.

## Review Changes: Content First

- **Timestamp-Only Rows Are Hidden**: Review Changes no longer lists a file just because its local modification time differs from the drive's. A same-size file is exactly what a re-download, checkout, or file copy rewrites, so the old comparison flagged the whole working copy as modified while the bytes matched. Added, removed, and resized files still appear.
- **Check Metadata Toggle**: A **Check metadata** button next to **Refresh** turns timestamp comparison back on, and shows the Metadata filter chip with it. It is off every time the review opens.
- **Hidden Rows Are Counted**: When rows were suppressed, a note says how many files differ only by timestamp and how to list them, and the empty list reads “No content changes” instead of “No changes”.
- **Tests**: Vitest covers the metadata policy (hidden by default, kept when enabled, input untouched) on top of the existing change-kind classification.

## Search and Replace Polish

- **Delete File In Place**: The file name in the results header and in the editor header now carries a **Delete file** button. It asks for confirmation, then removes the file from the local working copy and drops it from the result list. A delete is not a text edit, so the dialog says plainly that Ctrl+Z cannot bring it back.
- **Positions Read `9:9`**: Line and column collapse into one compact label, `line:column`, rendered in a gutter to the left of the match snippet and in the results header instead of "line 9, column 9".
- **Every Match Highlighted**: Edit selection now renders the file with all occurrences of the keyword highlighted, the pre-selected one in a stronger amber, and the match scrolled into view. Dragging a wider sentence, Enter, and Alt+M behave as before, and Ctrl+A selects just the file instead of the whole dialog.
- **Flat Shortcut Buttons**: The footer buttons are one square button each — `Enter | Replace`, `Alt+S | Skip` — instead of a key chip nested inside a second box.
- **Delete Guards**: The backend refuses traversal paths, symlinks, directories, and non-text extensions before unlinking, mirroring the read and replace checks.
- **Tests**: Rust covers span assembly and the delete guards; Vitest covers the `line:column` label, per-line gutter labels, highlight segmentation, and pruning the result set after a delete.

## Search and Replace in the Local Working Copy

- **Toolbar Entry**: "Search & replace" sits in the console button row next to Pause follow, Clear, Copy, and the extension filters. It opens a modal scoped to the selected subdirectory of the local mount.
- **Text Files Only**: The scan walks the local working copy, skips excluded folders and symlinks, keeps an allowlist of authoring extensions (html, txt, md, css, js, json, xml, csv, …), then rejects anything with NUL bytes or invalid UTF-8. Files over 2 MiB are reported as skipped instead of half-scanned.
- **Match-at-a-Time Wizard**: The keyword box has Ignore case / Match case buttons. Results show the file path, line/column, and a highlighted context line; the replacement box is prefilled with the keyword, selected, and focused.
- **Shortcuts**: Enter replaces the current occurrence and advances, Alt+S skips, Alt+B goes back, Alt+E opens the full file with the match preselected so a larger sentence can be selected, Alt+M opens a stacked search window seeded with the selection, and Alt+Enter mass-replaces every match after a count confirmation.
- **Undo/Redo**: Every single replace and every mass replace is recorded in backend history; Ctrl+Z and Ctrl+Y (or Ctrl+Shift+Z) restore the exact before/after bytes, and an edit refuses to undo over a file that changed on disk.
- **Safe Writes**: Replaces go through a unique sibling temp file and an atomic rename that preserves the file's permission bits; reads open with `O_NOFOLLOW` so a symlink swapped in after the check cannot redirect them. All paths are revalidated with the existing containment helpers.
- **Tests**: Rust unit tests cover matching (including UTF-16 offsets and case folding), context clipping, CRLF preservation, walking/skipping, single and mass replace, and undo/redo refusal on external edits. Vitest covers flattening, navigation clamping, selection extraction, and result-set updates.

## Review Changes: Upload Perspective

- **Green Means Upload**: Review Changes now classifies each row by what it means for the working copy, not by what the drive did. A file that exists only in the working copy is **Added** (green `+`, "New · will upload"), so a new local file reads as the upload that creates it instead of the old red "Removed remotely", which only meant the drive does not have it yet.
- **Remote-Only Rows Say So**: A row that exists only on the drive is **Removed** and labeled "Remote only · no local copy"; there is nothing local to upload, and only a mirror sync would delete it.
- **Side Bars Follow Suit**: The local bar counts the working copy's new (green) and modified (amber) files, and the remote bar counts modified (amber) and remote-only (red) files, so a file that only exists locally no longer shows up on the remote side.
- **Diffs Read in Upload Direction**: The remote copy is the diff's old side and the local copy the new side, so green lines are what the upload writes. The metadata cards order Remote (current) → Local (upload) to match.
- **Tests**: Rust covers a local-only file classifying as `Added`; Vitest covers the side-bar split, segment colors and order, the upload-direction diff, and the new labels.

## Review Change Filters, Word Diff, and Change Jumps

- **Filter by Change Kind**: The review view has an All / Content / Metadata switch above the side bars. Added or removed files, and modified files whose size differs, count as content; a modified file with the same size but a newer timestamp counts as metadata. The switch carries per-bucket counts, and the file lists, side bars, and header summary follow the visible rows.
- **Jump Between Changes**: A ↑/↓ control in the preview header (also Alt+↑ and Alt+↓) moves to the previous or next run of added and removed lines, wraps at both ends, and shows a position counter such as "2 / 7". No control is shown when the file has no line changes.
- **Word-Level Highlights**: When a removed and added line differ by only part of their words, the edited words are highlighted in place — red with a strikethrough on the old line, green on the new line — instead of relying on the line tint alone. Pairs that share less than half their words stay whole-line.
- **Themed Scrollbars**: The local and remote file lists and the diff pane now use the app's thin translucent scrollbar instead of the native one.
- **Tests**: Vitest covers content-vs-metadata classification and filtering, word token diffing and row pairing, changed-block detection, and wrapped block navigation.

## Seasonal Snowfall

- **Faint Snow Behind the UI**: From November 20th through December 31st the background renders thirty slow, drifting snowflakes at roughly 10% opacity, above the background photo and grain but behind every control, so the layer reads as texture instead of decoration.
- **Off the Rest of the Year**: The snowfall is skipped entirely outside the season, never blocks input, and holds the flakes still instead of animating them when the operating system asks for reduced motion.
- **Tests**: Vitest covers both season edges (November 19/20 and December 31/January 1) and the flake geometry bounds for opacity, size, fall duration, and sway.

## Rust Memory-Safety Hardening

- **Hostile Metadata Is Rejected, Not Trusted**: Server `getlastmodified` values are length-bounded before parsing, numeric fields are range-checked, and calendar arithmetic is checked, so an oversized or multi-byte-crafted date yields no timestamp instead of panicking. Server-advertised sizes and modification times saturate rather than overflow, so one hostile listing cannot crash listing, review, or transfer totals.
- **Listing Cache Fails Closed**: The cache is read under a byte cap before deserialization, and an entry holding an oversized, over-deep, cross-origin, credential-bearing, or otherwise unrepresentable item is treated as a cache miss instead of a partial listing. A download whose remote modification time is out of range logs a warning and keeps the file's own timestamp.
- **Worker Crashes Become Errors**: A panic in a progress callback or in a worker controller is reported as a failed operation; the app no longer aborts, and a partial transfer is never reported as success.
- **Compile-Time Guards**: The WebDAV transport and listing modules forbid unsafe code, and unsafe operations inside an `unsafe fn` are denied crate-wide.
- **Tests and CI**: Regression tests cover extreme dates, multi-byte timezone offsets, hostile sizes and timestamps, oversized and poisoned cache entries, and progress-callback panics. Rust unit tests with overflow checks now run on Linux and Windows, and the Copyparty job runs every Rust unit and integration test instead of a fixed subset.

## Review Changes

- **Compare Is Now a Review View**: The old "Compare Local vs Remote" action is now "Review Changes" and opens a review instead of writing size differences to the console.
- **Two Side Bars**: The left bar is the local working copy and the right bar is the remote drive. Each is segmented by modified/removed or modified/added counts, with a matching scrollable file list showing a status glyph, path, and size.
- **Diff Preview**: Clicking a row fetches both sides lazily and renders a line-numbered unified diff (red removed, green added). Binary files and files over 512 KiB show side-by-side size and modification time instead.
- **Same Scope as Transfers**: The scan applies the active folder exclusions and extension filter, so the review lists exactly what Download or Upload would consider. Review is disabled while a bulk folder selection is active.
- **Backend Safety**: The preview command revalidates traversal, re-pins the stored origin, and caps each side at 512 KiB; the review scan uses its own cancel flag and never writes to the working copy.
- **Tests**: Rust unit tests cover added/removed/modified classification, HTTP-date skew, sorting, and text/binary/too-large previews; Vitest covers status grouping, bar segments, mtime formatting, the LCS diff, and the line cap.

## Live Transfer Progress

- **Progress Strip Above the Console**: Every upload, download, and preview now streams a `webdav-progress` event with the phase, active folder, completed/total files, bytes done/total, and the current file. A thin strip above the console shows an indeterminate scan pulse, a live bar, and the active path instead of leaving a long transfer indistinguishable from a hang.
- **Downloads Count Bytes, Uploads Count Files**: Downloads emit per-MiB byte progress, so one large file visibly advances the bar. Uploads emit per-file completion from the worker pool, plus an authoritative final snapshot after every worker stops (parallel completion order cannot rewind the counts).
- **Terminal Feedback**: A finished run stays visible for five seconds; a failed one stays for twelve with a red strip. Bulk runs label the active folder on every event.
- **Tests**: The Vitest suite covers byte formatting, file-vs-byte ratio selection, the indeterminate scan state, and count clamping. A live Copyparty/D2L test asserts the final upload/download snapshots and active file names.

## Empty Remote Folder Downloads

- **An Empty Folder Still Arrives as a Folder**: Downloading a subdirectory that exists on the drive but holds no files now creates the matching `<mount>/<SUBDIR>` folder locally, empty, and says so in the console (`Remote folder has no files; created empty local folder …`). Previously the scan found nothing to copy and created nothing, so an emptied or brand-new remote folder looked like the download had never run.
- **Real Transfers Only**: Applies to Download, both Backup variants (under `backups/<date>/<SUBDIR>`), checksum downloads, and every folder of a bulk run. Preview Download (dry run) still writes nothing to disk and only reports that there are no files.
- **Tests**: A new integration test (`empty_remote_download`) serves a WebDAV collection that exists with no files and asserts the local subdirectory appears empty, and that the dry run leaves the disk untouched.

## Scrollable Subdir Dropdown

- **Native Scrollbar Instead of Paging**: The ‹ / › pager buttons and page dots are gone. The folder list is one native scrollable list with a thin themed scrollbar, so the wheel, trackpad, touch, and the scrollbar thumb all move the same list.
- **Arrow Keys Scroll Into View**: ↑/↓ move the row highlight and scroll the highlighted row into view, so the list actually follows keyboard navigation. PgUp/PgDn move roughly a viewport of rows (with one row of overlap), and Ctrl+Home/Ctrl+End jump to the first/last match. Typing a new filter restarts the list at the top.
- **Dead Paging Removed**: The wheel/touch paging handlers, auto page-jump effect, and off-page "jump there" hint are deleted. The footer now shows just the item count and a scroll hint.

## Committing a Subdirectory From the Top Field

- **Enter Commits the Typed Name**: The big field above the dropdown is no longer just a filter. Press Enter and the typed folder becomes the current working subdirectory: an exact match in the saved list is selected, and a name that does not exist yet is appended to the list and selected. The commit overrides both the previous single subdirectory and any ticked bulk selection, clearing the ticks.
- **Explicit Highlights Still Win for Partial Filters**: When the typed text is only a partial filter, a row highlighted with ↑/↓ (or hover) is still what Enter selects; the typed name is only created when nothing is highlighted.
- **Inline Validation**: Blank or unsafe names (for example `../up`) show a red message under the big field and leave the menu open, using the same rules as the bottom add-input.

## Extension Whitelist / Blacklist

- **Filter by File Type**: Two new buttons in the console toolbar — "Whitelist extension" and "Blacklist extension" — open an editor where you type a comma-separated list (`.html,.txt`; the dot is optional and matching is case-insensitive). A whitelist transfers only the listed file types; a blacklist skips them. Files without an extension (e.g. `LICENSE`) never pass a whitelist and never match a blacklist.
- **Per-Dir or Global**: Each editor has "Confirm for this dir" (saves a list for the currently selected subdirectory only) and "Confirm for all dirs" (saves the default for every subdirectory). Confirming an empty box clears that scope. A per-dir list replaces the global one for that folder, and a whitelist beats a blacklist in the same scope; the panel shows both scopes plus which mode is actually in effect.
- **Applies Everywhere, Both Sides**: The filter gates every action (upload, download, previews, backup, compare, list, overwrite) on the local walk and the remote scan alike, so filtered files are never transferred in either direction, and the remote listing cache is bypassed while a filter is active. Bulk runs resolve each ticked folder's own list, so they stay compatible with multi-folder selection.
- **Tests**: Rust unit tests cover normalization and verdicts, live Copyparty e2e tests prove whitelist/blacklist put/get behavior against the simulated D2L endpoint, and a Vitest suite pins CSV parsing and the per-dir/global resolution rules.

## Bulk Folder Presets

- **Auto-Saved Bulk Presets**: Every bulk action run saves the ticked folder set as a preset. Identical sets dedupe (the run just refreshes that preset as most recent), the list stays ordered most-recent-first, and it is capped at 20 presets, evicting the oldest past the cap.
- **Presets in the Subdir Dropdown**: Saved presets appear inside the subdirectory dropdown in their own section below the folder list, behind a subtle divider. Each is labeled "N folders · first-member" (same-label collisions get " (2)", " (3)" suffixes), most recent first.
- **Hover Shows Every Member**: Hovering a preset shows a native tooltip listing all of its member dirs, one per line — including stale members that no longer exist in the folder list.
- **Click Re-Ticks, × Deletes**: Clicking a preset ticks its still-existing members as the bulk selection and closes the dropdown — no action fires and the regular single selection is untouched, exactly like manual ticking; stale members simply stay listed in the tooltip. The red × next to a preset deletes it.
- **Search Filters Presets Too**: The dropdown's top search field matches presets by label or member dir, case-insensitively, alongside the regular folders.
- **Frontend Unit Tests**: The preset logic (dedupe, cap, recency order, labels, tooltips, filtering) is covered by the Vitest unit suite.

## Bulk Subfolder Actions

- **Multi-Select Subfolders**: The subdirectory dropdown now shows a checkbox on every row. Ticking two or more folders switches the whole action grid into bulk mode — every button (Upload, Download, previews, Compare, List, Backup, Overwrite) relabels with the folder count (e.g. "Upload · 7 folders") and runs the action on each ticked folder sequentially, in list order. Clicking a row's name still single-selects that folder and clears the ticks.
- **Quick Add at the Bottom of the Dropdown**: A new input field at the bottom of the open dropdown adds subfolders — press Enter and the folder is appended to the list (or found if it already exists) and pre-ticked for bulk selection, and the input clears so the next one can be typed immediately. The top field keeps filtering the folder list.
- **Bulk Run Semantics**: Each folder gets a `=== [2/7] folder ===` header in the console log; a failing folder is logged and the run continues, ending with a summary line ("Bulk finished: 5 ok, 2 failed (css, img)."). Cancel stops the current folder's operation and skips the rest, which the summary reports as skipped. Overwrite keeps its double-press confirm, worded with the folder count.
- **Persistent Selection**: The ticked folders (and window title, which shows "scs-rclient: 7 folders" in bulk mode) survive app restarts, stored alongside the existing subdirectory settings.
- **Frontend Unit Tests**: The repo now has a Vitest suite (`pnpm test:unit`) for the bulk selection/runner logic, wired into CI as the "Frontend Unit Tests (Vitest)" check.

## Live Thread Changes

- **Settings Apply Mid-Operation**: Changing the Settings "Threads" value while a scan or upload is running now resizes its worker pool immediately instead of waiting for the next operation. Pools dispatch up to the live limit and re-check it as each worker claims work, so raising the value adds workers right away and lowering it stops new work from being dispatched (requests already in flight finish normally).

## Timeout Resilience

- **Retried Transient Requests**: Every WebDAV request (PROPFIND, MKCOL, PUT, GET, DELETE) now retries up to `REQUEST_MAX_ATTEMPTS` (3) times with a growing delay when it fails with a transient transport error — a timeout, connection reset, or truncated body. Permanent failures (bad credentials, 403, local disk errors) are not retried.
- **Timeouts No Longer Abort the Whole Action**: A request that still fails after every retry skips only its own item. `put`/`sync` continue uploading the remaining files, `get` removes the partial download and moves on, and the recursive scan skips the unlisted subfolder — warning loudly and listing every skipped directory in the final summary — instead of failing the entire operation. Only the root listing remains fatal, since there is nothing to traverse without it.
- **Verbose Retry Diagnostics**: Each retry prints the operation, attempt number, elapsed time, whether the error was a timeout/connect/body failure, and the full reqwest source chain, plus when a request recovers or gives up.

## Concurrent Uploads

- **Parallel PUT/Sync Uploads**: `put` and `sync` now upload files through a worker pool sized by the Settings "Threads" value (the same concurrency setting already used for remote scanning), instead of uploading files one at a time. The pool mirrors the scan design (atomic work cursor, mpsc log funneling, panic recovery) and serializes remote-cache updates behind a mutex because `update_remote_cache_item` performs a read-modify-write of the cache file. Per-file error semantics: MKCOL/open/HTTP-status failures are logged and skipped; a transport failure is retried (see Timeout Resilience above) and skipped once its retries are exhausted.

## WebDAV Security Hardening

- **Symlink Traversal Prevention**: `collect_local_files_with_mtime` skips symlinks and enforces canonical path containment checks under the root source directory to prevent arbitrary file disclosure.
- **Path Traversal Protection**: WebDAV downloads and item path resolutions sanitize and reject relative path sequences (`..`, `.`, leading slashes, backslashes). Download destinations enforce canonical containment under the target directory before writing.
- **SSRF and Protocol Validation**: Added `validate_webdav_url` blocking private RFC 1918 IPs, loopback, link-local / cloud metadata (e.g. 169.254.169.254), and carrier-grade NAT in production, while requiring HTTPS.
- **Streamed I/O & File Size Limits**: Added configurable maximum file size limit (`MAX_WEBDAV_FILE_SIZE_BYTES`, default 500 MB). Uploads and downloads stream without buffering complete file contents into RAM.
- **Safe Remote Parent Directory Creation**: `ensure_remote_parent_dirs` validates target URLs and safely handles `MKCOL` HTTP statuses without ignoring unexpected failures.
- **WebdavItem Builder API**: Added `WebdavItem::new(href, is_dir, size)` and `.with_mtime(...)` builder methods and `Default` implementation for backwards compatibility.
- **File Time Preservation Diagnostics**: Preserving remote modification timestamps on downloaded files now logs diagnostic warnings on failure rather than ignoring errors silently.
- **Deterministic Integration Tests**: E2E tests use `FileTimes` to adjust timestamps explicitly rather than relying on brittle sleep intervals in CI.
- **Local Mount Containment**: `run_webdav_action` strictly enforces `join_contained` for `subdir` under the mount directory and rejects traversal errors instead of falling back to raw path join.
