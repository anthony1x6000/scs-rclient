import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { excludedFoldersFor, loadAppSettings } from "../settings";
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
  type FlatMatch,
  type HistoryOutcome,
  type HistoryStatus,
  type MassReplaceOutcome,
  type MatchSpan,
  type ReplaceOutcome,
  type TextFileContent,
  type TextMatch,
  type TextSearchResponse,
} from "../searchReplace";

export interface SearchSeed {
  keyword?: string;
  replacement?: string;
}

interface SearchReplaceDialogProps {
  subdir: string;
  targetSubdir: string;
  onClose: () => void;
  seed?: SearchSeed;
}

interface StackEntry extends SearchSeed {
  key: number;
}

interface EditorState {
  path: string;
  content: string;
  start: number;
  end: number;
  /** Every match in the file, so the editor can highlight them all. */
  spans: MatchSpan[];
  spansTruncated: boolean;
}

const EMPTY_HISTORY: HistoryStatus = {
  canUndo: false,
  canRedo: false,
  undoLabel: null,
  redoLabel: null,
};

/**
 * Stacked search-and-replace windows. Alt+M pushes a dialog seeded with the
 * current selection; closing a child reveals the parent with its results and
 * replacement box intact.
 */
export default function SearchReplaceDialog({
  subdir,
  targetSubdir,
  onClose,
  seed,
}: SearchReplaceDialogProps) {
  const nextKey = useRef(1);
  const [stack, setStack] = useState<StackEntry[]>(() => [
    { key: 0, ...(seed ?? {}) },
  ]);

  const push = useCallback((next: SearchSeed) => {
    const key = nextKey.current++;
    setStack((previous) => [...previous, { key, ...next }]);
  }, []);

  const pop = useCallback(
    (index: number) => {
      if (index === 0) {
        onClose();
        return;
      }
      setStack((previous) => previous.slice(0, index));
    },
    [onClose],
  );

  return (
    <>
      {stack.map((entry, index) => (
        <SearchReplacePanel
          key={entry.key}
          subdir={subdir}
          targetSubdir={targetSubdir}
          seed={entry}
          active={index === stack.length - 1}
          onClose={() => pop(index)}
          onOpenFromSelection={push}
        />
      ))}
    </>
  );
}

interface PanelProps {
  subdir: string;
  targetSubdir: string;
  seed: SearchSeed;
  active: boolean;
  onClose: () => void;
  onOpenFromSelection: (seed: SearchSeed) => void;
}

function SearchReplacePanel({
  subdir,
  targetSubdir,
  seed,
  active,
  onClose,
  onOpenFromSelection,
}: PanelProps) {
  const [keyword, setKeyword] = useState(seed.keyword ?? "");
  const [replacement, setReplacement] = useState(
    seed.replacement ?? seed.keyword ?? "",
  );
  const [replacementTouched, setReplacementTouched] = useState(
    Boolean(seed.replacement && seed.replacement !== (seed.keyword ?? "")),
  );
  const [matchCase, setMatchCase] = useState(false);
  const [results, setResults] = useState<TextSearchResponse | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [confirmMass, setConfirmMass] = useState(false);
  const [history, setHistory] = useState<HistoryStatus>(EMPTY_HISTORY);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const keywordRef = useRef<HTMLInputElement>(null);
  const replacementRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const searchRun = useRef(0);
  const didAutoSearch = useRef(false);
  const keywordId = useId();
  const replacementId = useId();

  const matches = useMemo(() => flattenMatches(results?.files ?? []), [results]);
  const current = matches[activeIndex] ?? null;

  const runSearch = useCallback(
    async (term: string, options?: { keepStatus?: string; focusIndex?: number }) => {
      if (!term) {
        setError("Enter a keyword to search for.");
        return;
      }
      const run = ++searchRun.current;
      setBusy(true);
      setError(null);
      setConfirmMass(false);
      if (options?.keepStatus === undefined) setStatus(null);
      try {
        const settings = await loadAppSettings();
        const excludeFolders = excludedFoldersFor(
          settings.excludedFoldersByDir,
          subdir,
          settings.excludedFoldersLegacy,
        );
        const response = await invoke<TextSearchResponse>("search_text_files", {
          subdir,
          targetSubdir: targetSubdir || undefined,
          keyword: term,
          matchCase,
          excludeFolders,
        });
        if (searchRun.current !== run) return;
        setResults(response);
        setActiveIndex(clampIndex(options?.focusIndex ?? 0, response.totalMatches));
        if (!replacementTouched) setReplacement(term);
        if (options?.keepStatus !== undefined) setStatus(options.keepStatus);
        requestAnimationFrame(() => {
          replacementRef.current?.focus();
          replacementRef.current?.select();
        });
      } catch (caught) {
        if (searchRun.current !== run) return;
        setError(errorMessage(caught));
      } finally {
        if (searchRun.current === run) setBusy(false);
      }
    },
    [matchCase, replacementTouched, subdir, targetSubdir],
  );

  useEffect(() => {
    if (!active || didAutoSearch.current || !seed.keyword) return;
    didAutoSearch.current = true;
    void runSearch(seed.keyword);
  }, [active, runSearch, seed.keyword]);

  useEffect(() => {
    if (!active || results || editor || seed.keyword) return;
    keywordRef.current?.focus();
  }, [active, editor, results, seed.keyword]);

  useEffect(() => {
    setActiveIndex((index) => clampIndex(index, matches.length));
  }, [matches.length]);

  useEffect(() => {
    if (!active) return;
    invoke<HistoryStatus>("text_edit_history_status")
      .then(setHistory)
      .catch(() => {});
  }, [active]);

  const startNewSearch = useCallback(() => {
    // Invalidate an in-flight search so its late response cannot reopen results.
    searchRun.current++;
    setResults(null);
    setActiveIndex(0);
    setConfirmMass(false);
    setConfirmDelete(null);
    setError(null);
    setStatus(null);
    requestAnimationFrame(() => keywordRef.current?.focus());
  }, []);

  const applyHistory = useCallback(
    async (action: "undo" | "redo") => {
      if (busy) return;
      // The editor holds a snapshot; undo/redo can change that file underneath it.
      const focusIndex = activeIndex;
      setEditor(null);
      setConfirmMass(false);
      setBusy(true);
      setError(null);
      try {
        const outcome = await invoke<HistoryOutcome>(
          action === "undo" ? "undo_text_edit" : "redo_text_edit",
        );
        setHistory({
          canUndo: outcome.canUndo,
          canRedo: outcome.canRedo,
          undoLabel: null,
          redoLabel: null,
        });
        const label = `${action === "undo" ? "Undid" : "Redid"} ${outcome.label}.`;
        setStatus(label);
        await runSearch(keyword, { keepStatus: label, focusIndex });
      } catch (caught) {
        setError(errorMessage(caught));
      } finally {
        setBusy(false);
      }
    },
    [activeIndex, busy, keyword, runSearch],
  );

  const replaceCurrent = useCallback(async () => {
    if (!current || busy) return;
    const previousFileMatches =
      results?.files.find((file) => file.path === current.path)?.matches.length ?? 0;
    setBusy(true);
    setError(null);
    try {
      const outcome = await invoke<ReplaceOutcome>("replace_text_at", {
        subdir,
        targetSubdir: targetSubdir || undefined,
        relPath: current.path,
        search: keyword,
        replacement,
        matchCase,
        occurrence: current.matchIndex,
        expected: current.match.matched,
      });
      setHistory((previous) => ({
        ...previous,
        canUndo: outcome.canUndo,
        canRedo: outcome.canRedo,
      }));
      if (results) {
        const next = updateResultsAfterReplace(results, outcome);
        setResults(next);
        const inserted = insertedMatchesAfterReplace(previousFileMatches, outcome);
        const nextIndex =
          outcome.replaced > 0
            ? activeIndex + inserted
            : activeIndex + 1;
        setActiveIndex(clampIndex(nextIndex, next.totalMatches));
      }
      setStatus(
        outcome.replaced > 0
          ? `Replaced 1 match in ${current.path}.`
          : "The replacement is identical; moved to the next match.",
      );
      requestAnimationFrame(() => replacementRef.current?.focus());
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }, [
    activeIndex,
    busy,
    current,
    keyword,
    matchCase,
    replacement,
    results,
    subdir,
    targetSubdir,
  ]);

  const skip = useCallback(() => {
    if (!current) return;
    if (activeIndex + 1 >= matches.length) {
      setStatus("End of matches.");
      return;
    }
    setActiveIndex((index) => stepIndex(index, matches.length, 1));
    setStatus(null);
    requestAnimationFrame(() => replacementRef.current?.focus());
  }, [activeIndex, current, matches.length]);

  const back = useCallback(() => {
    if (!current) return;
    setActiveIndex((index) => stepIndex(index, matches.length, -1));
    setStatus(null);
    requestAnimationFrame(() => replacementRef.current?.focus());
  }, [current, matches.length]);

  const openEditor = useCallback(async () => {
    if (!current || busy) return;
    setBusy(true);
    setError(null);
    try {
      const file = await invoke<TextFileContent>("read_text_file", {
        subdir,
        targetSubdir: targetSubdir || undefined,
        relPath: current.path,
        search: keyword,
        matchCase,
        occurrence: current.matchIndex,
      });
      const match = file.match;
      if (!match) {
        setError("That match no longer exists. Search again.");
        return;
      }
      setEditor({
        path: file.path,
        content: file.content,
        start: match.start,
        end: match.end,
        spans: file.spans,
        spansTruncated: file.spansTruncated,
      });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }, [busy, current, keyword, matchCase, subdir, targetSubdir]);

  const editorSelection = useCallback((): string | null => {
    const element = editorRef.current;
    if (!editor || !element) return null;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !selection.toString()) return null;
    if (
      !element.contains(selection.anchorNode) ||
      !element.contains(selection.focusNode)
    ) {
      return null;
    }
    return selectionSearchTerm(selection.toString(), 0, selection.toString().length);
  }, [editor]);

  const useSelection = useCallback(
    (term: string | null) => {
      const trimmed = term?.trim() ?? "";
      if (!trimmed) {
        setError("Select some text first.");
        return;
      }
      setEditor(null);
      setKeyword(trimmed);
      setResults(null);
      setActiveIndex(0);
      setError(null);
      setReplacement((previous) => (previous === keyword ? trimmed : previous));
      void runSearch(trimmed);
    },
    [keyword, runSearch],
  );

  const openFromSelection = useCallback(
    (text: string | null) => {
      const term = text?.trim();
      if (!term) {
        setError("Select some text first.");
        return;
      }
      onOpenFromSelection({
        keyword: term,
        // A default replacement (still equal to the old keyword) should follow
        // the new search term; only a replacement the user actually typed is
        // carried into the stacked window.
        replacement:
          replacementTouched && replacement !== keyword ? replacement : term,
      });
    },
    [keyword, onOpenFromSelection, replacement, replacementTouched],
  );

  const newSearchFromSelection = useCallback(() => {
    openFromSelection(editor ? editorSelection() : current?.match.matched ?? null);
  }, [current, editor, editorSelection, openFromSelection]);

  const confirmMassReplace = useCallback(async () => {
    if (!results || results.truncated || busy) return;
    setBusy(true);
    setError(null);
    setConfirmMass(false);
    try {
      const outcome = await invoke<MassReplaceOutcome>("replace_text_all", {
        subdir,
        targetSubdir: targetSubdir || undefined,
        search: keyword,
        replacement,
        matchCase,
        paths: results.files.map((file) => file.path),
      });
      setHistory((previous) => ({
        ...previous,
        canUndo: outcome.canUndo,
        canRedo: outcome.canRedo,
      }));
      const label =
        outcome.totalReplaced === 0
          ? "No files changed."
          : `Replaced ${plural(outcome.totalReplaced, "match", "matches")} in ${plural(
              outcome.changedFiles,
              "file",
            )}.`;
      setStatus(label);
      await runSearch(keyword, { keepStatus: label });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    keyword,
    matchCase,
    replacement,
    results,
    runSearch,
    subdir,
    targetSubdir,
  ]);

  const deleteFile = useCallback(
    async (path: string) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        await invoke("delete_text_file", {
          subdir,
          targetSubdir: targetSubdir || undefined,
          relPath: path,
        });
        setConfirmDelete(null);
        if (editor?.path === path) setEditor(null);
        if (results) {
          const next = removeFileFromResults(results, path);
          setResults(next);
          setActiveIndex((index) => clampIndex(index, next.totalMatches));
        }
        setStatus(`Deleted ${path}.`);
      } catch (caught) {
        setError(errorMessage(caught));
        setConfirmDelete(null);
      } finally {
        setBusy(false);
      }
    },
    [busy, editor, results, subdir, targetSubdir],
  );

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const ctrl = event.ctrlKey || event.metaKey;
      const alt = event.altKey;
      const key = event.key.toLowerCase();
      const code = event.code;
      // Enter on a focused button should press that button, not trigger the
      // dialog-wide replace shortcut. Text inputs and the editor are excluded
      // so the shortcut still fires from the replacement box.
      const target = event.target;
      const onControl =
        target instanceof HTMLElement &&
        target.closest("button, a, input[type='checkbox'], input[type='radio']") !== null;
      // File history is only reachable from the results/editor views; elsewhere
      // Ctrl+Z belongs to the focused input's own undo stack.
      const editView = results !== null || editor !== null;

      // The delete confirmation owns the keyboard: no replace, no history.
      if (confirmDelete) {
        if (event.key === "Escape") {
          event.preventDefault();
          setConfirmDelete(null);
        }
        return;
      }
      if (ctrl && !alt && key === "z" && !event.shiftKey) {
        if (editView && history.canUndo) {
          event.preventDefault();
          void applyHistory("undo");
        }
        return;
      }
      if (ctrl && !alt && (key === "y" || (key === "z" && event.shiftKey))) {
        if (editView && history.canRedo) {
          event.preventDefault();
          void applyHistory("redo");
        }
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        if (confirmMass) setConfirmMass(false);
        else if (editor) setEditor(null);
        else if (results) startNewSearch();
        else onClose();
        return;
      }
      if (confirmMass) {
        if (event.key === "Enter" && !alt && !ctrl && !onControl) {
          event.preventDefault();
          void confirmMassReplace();
        }
        return;
      }
      if (editor) {
        if (event.key === "Enter" && !alt && !ctrl && !onControl) {
          event.preventDefault();
          useSelection(editorSelection());
          return;
        }
        if (alt && !ctrl && (code === "KeyM" || key === "m")) {
          event.preventDefault();
          newSearchFromSelection();
          return;
        }
        return;
      }
      if (alt && !ctrl && !event.shiftKey) {
        if (code === "KeyS" || key === "s") {
          event.preventDefault();
          skip();
          return;
        }
        if (code === "KeyB" || key === "b") {
          event.preventDefault();
          back();
          return;
        }
        if (code === "KeyE" || key === "e") {
          event.preventDefault();
          void openEditor();
          return;
        }
        if (code === "KeyM" || key === "m") {
          event.preventDefault();
          newSearchFromSelection();
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          if (results && results.totalMatches > 0 && !results.truncated) {
            setConfirmMass(true);
          }
          return;
        }
      }
      if (!alt && !ctrl && event.key === "Enter" && !onControl) {
        event.preventDefault();
        if (results) void replaceCurrent();
        else void runSearch(keyword);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    active,
    applyHistory,
    back,
    confirmDelete,
    confirmMass,
    confirmMassReplace,
    editor,
    editorSelection,
    history.canRedo,
    history.canUndo,
    keyword,
    newSearchFromSelection,
    onClose,
    openEditor,
    replaceCurrent,
    results,
    runSearch,
    skip,
    startNewSearch,
    useSelection,
  ]);

  const closeOnBackdrop = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onClose();
  };

  const shortcutItems: ShortcutItem[] = editor
    ? [
        {
          keys: "Enter",
          label: "Use selection",
          onActivate: () => useSelection(editorSelection()),
        },
        {
          keys: "Alt+M",
          label: "Search selection",
          onActivate: newSearchFromSelection,
        },
        {
          keys: "Esc",
          label: "Back to results",
          onActivate: () => setEditor(null),
        },
      ]
    : confirmMass
      ? [
          {
            keys: "Enter",
            label: "Confirm replace all",
            onActivate: () => void confirmMassReplace(),
            disabled: busy,
          },
          {
            keys: "Esc",
            label: "Cancel",
            onActivate: () => setConfirmMass(false),
          },
        ]
      : results
        ? [
          {
            keys: "Enter",
            label: "Replace",
            onActivate: () => void replaceCurrent(),
            disabled: !current || busy,
          },
          {
            keys: "Alt+S",
            label: "Skip",
            onActivate: skip,
            disabled: !current || busy,
          },
          {
            keys: "Alt+B",
            label: "Back",
            onActivate: back,
            disabled: !current || busy,
          },
          {
            keys: "Alt+E",
            label: "Edit selection",
            onActivate: () => void openEditor(),
            disabled: !current || busy,
          },
          {
            keys: "Alt+M",
            label: "Search selection",
            onActivate: newSearchFromSelection,
            disabled: !current || busy,
          },
          {
            keys: "Alt+Enter",
            label: "Replace all",
            onActivate: () => setConfirmMass(true),
            disabled: results.totalMatches === 0 || results.truncated || busy,
          },
          {
            keys: "Ctrl+Z",
            label: "Undo",
            onActivate: () => void applyHistory("undo"),
            disabled: busy || !history.canUndo,
          },
          {
            keys: "Ctrl+Y",
            label: "Redo",
            onActivate: () => void applyHistory("redo"),
            disabled: busy || !history.canRedo,
          },
        ]
      : [
          {
            keys: "Enter",
            label: "Search",
            onActivate: () => void runSearch(keyword),
            disabled: busy || keyword.length === 0,
          },
        ];

  return (
    <div
      className={`fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-2 ${
        active ? "" : "hidden"
      }`}
      onMouseDown={closeOnBackdrop}
      aria-hidden={!active}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search and replace"
        aria-busy={busy}
        className="relative flex h-full max-h-[94vh] w-full max-w-[860px] flex-col border border-white/20 bg-[#0b0b0e] text-white shadow-2xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-white/15 px-3 py-2">
          <div className="min-w-0">
            <h2 className="text-sm">Search and replace</h2>
            <p className="truncate text-[10px] text-gray-400">
              {subdir ? `${subdir}/` : "mount root"}
              {results !== null && ` · ${plural(results.scannedFiles, "text file")} scanned`}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {busy && <span className="text-[10px] text-gray-400">Working…</span>}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close search and replace"
              className="border border-white/20 bg-black/15 px-2 py-1 text-xs text-gray-200 hover:border-white/50"
            >
              ×
            </button>
          </div>
        </header>

        {editor ? (
          <EditorView
            key={`${editor.path}:${editor.start}:${editor.end}`}
            editor={editor}
            editorRef={editorRef}
            onUse={useSelection}
            onNewSearch={newSearchFromSelection}
            onCancel={() => setEditor(null)}
            onDeleteFile={() => setConfirmDelete(editor.path)}
          />
        ) : results ? (
          <ResultsView
            keyword={keyword}
            results={results}
            matches={matches}
            current={current}
            activeIndex={activeIndex}
            replacement={replacement}
            replacementId={replacementId}
            replacementRef={replacementRef}
            matchCase={matchCase}
            busy={busy}
            error={error}
            status={status}
            confirmMass={confirmMass}
            onReplacementChange={(value) => {
              setReplacement(value);
              setReplacementTouched(true);
            }}
            onNewSearch={startNewSearch}
            onReplace={() => void replaceCurrent()}
            onSkip={skip}
            onBack={back}
            onEdit={() => void openEditor()}
            onNewSearchFromSelection={newSearchFromSelection}
            onReplaceAll={() => setConfirmMass(true)}
            onConfirmMass={() => void confirmMassReplace()}
            onCancelMass={() => setConfirmMass(false)}
            onUndo={() => void applyHistory("undo")}
            onRedo={() => void applyHistory("redo")}
            onDeleteFile={() => setConfirmDelete(current?.path ?? null)}
            canUndo={history.canUndo}
            canRedo={history.canRedo}
          />
        ) : (
          <SearchView
            keyword={keyword}
            keywordId={keywordId}
            keywordRef={keywordRef}
            matchCase={matchCase}
            busy={busy}
            error={error}
            status={status}
            onKeywordChange={setKeyword}
            onMatchCaseChange={setMatchCase}
            onSearch={() => void runSearch(keyword)}
          />
        )}

        <ShortcutFooter items={shortcutItems} />

        {confirmDelete && (
          <DeleteConfirm
            path={confirmDelete}
            busy={busy}
            onConfirm={() => void deleteFile(confirmDelete)}
            onCancel={() => setConfirmDelete(null)}
          />
        )}
      </div>
    </div>
  );
}

interface SearchViewProps {
  keyword: string;
  keywordId: string;
  keywordRef: RefObject<HTMLInputElement | null>;
  matchCase: boolean;
  busy: boolean;
  error: string | null;
  status: string | null;
  onKeywordChange: (value: string) => void;
  onMatchCaseChange: (value: boolean) => void;
  onSearch: () => void;
}

function SearchView({
  keyword,
  keywordId,
  keywordRef,
  matchCase,
  busy,
  error,
  status,
  onKeywordChange,
  onMatchCaseChange,
  onSearch,
}: SearchViewProps) {
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3 scs-scrollbar">
      <div>
        <label
          htmlFor={keywordId}
          className="mb-1 block text-[10px] uppercase tracking-wide text-gray-400"
        >
          Find
        </label>
        <input
          id={keywordId}
          ref={keywordRef}
          value={keyword}
          onChange={(event) => onKeywordChange(event.target.value)}
          placeholder="Keyword or sentence"
          autoComplete="off"
          spellCheck={false}
          className="w-full border border-white/20 bg-black/25 px-2 py-1.5 font-mono text-xs outline-none placeholder:text-gray-600 focus:border-white/60"
        />
      </div>

      <div
        role="group"
        aria-label="Case sensitivity"
        className="flex w-fit border border-white/20"
      >
        <CaseButton
          active={!matchCase}
          onClick={() => onMatchCaseChange(false)}
          label="Ignore case"
        />
        <CaseButton
          active={matchCase}
          onClick={() => onMatchCaseChange(true)}
          label="Match case"
        />
      </div>

      <p className="text-[10px] leading-4 text-gray-500">
        Searches text files only (html, txt, md, css, js, json, xml, …) in the
        local working copy. Every replace writes to disk; Ctrl+Z undoes it.
      </p>

      <button
        type="button"
        onClick={onSearch}
        disabled={busy || keyword.length === 0}
        className="w-fit border border-white/30 bg-black/15 px-3 py-1 text-xs hover:border-white/70 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {busy ? "Searching…" : "Search"}
      </button>

      {error && <p className="text-[11px] text-red-300">{error}</p>}
      {status && <p className="text-[11px] text-gray-300">{status}</p>}
    </section>
  );
}

function CaseButton({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`px-2 py-1 text-[11px] ${
        active ? "bg-white/15 text-white" : "bg-black/15 text-gray-300 hover:bg-white/5"
      }`}
    >
      {label}
    </button>
  );
}

interface ResultsViewProps {
  keyword: string;
  results: TextSearchResponse;
  matches: FlatMatch[];
  current: FlatMatch | null;
  activeIndex: number;
  replacement: string;
  replacementId: string;
  replacementRef: RefObject<HTMLInputElement | null>;
  matchCase: boolean;
  busy: boolean;
  error: string | null;
  status: string | null;
  confirmMass: boolean;
  onReplacementChange: (value: string) => void;
  onNewSearch: () => void;
  onReplace: () => void;
  onSkip: () => void;
  onBack: () => void;
  onEdit: () => void;
  onNewSearchFromSelection: () => void;
  onReplaceAll: () => void;
  onConfirmMass: () => void;
  onCancelMass: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onDeleteFile: () => void;
  canUndo: boolean;
  canRedo: boolean;
}

function ResultsView({
  keyword,
  results,
  matches,
  current,
  activeIndex,
  replacement,
  replacementId,
  replacementRef,
  matchCase,
  busy,
  error,
  status,
  confirmMass,
  onReplacementChange,
  onNewSearch,
  onReplace,
  onSkip,
  onBack,
  onEdit,
  onNewSearchFromSelection,
  onReplaceAll,
  onConfirmMass,
  onCancelMass,
  onUndo,
  onRedo,
  onDeleteFile,
  canUndo,
  canRedo,
}: ResultsViewProps) {
  const confirmRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (confirmMass) confirmRef.current?.scrollIntoView({ block: "nearest" });
  }, [confirmMass]);

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-white/10 px-3 py-2">
        <div className="min-w-0">
          {current ? (
            <>
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-mono text-[11px]" title={current.path}>
                  {current.path}
                </span>
                <button
                  type="button"
                  onClick={onDeleteFile}
                  disabled={busy || confirmMass}
                  aria-label={`Delete ${current.path}`}
                  title={`Delete ${current.path} from disk`}
                  className="shrink-0 border border-white/20 bg-black/15 px-1.5 py-0.5 text-[10px] text-gray-300 hover:border-red-300/60 hover:text-red-200 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Delete file
                </button>
              </div>
              <div className="text-[10px] tabular-nums text-gray-400">
                Match {activeIndex + 1} of {matches.length} ·{" "}
                {formatLineColumn(current.match.line, current.match.column)}
              </div>
            </>
          ) : (
            <div className="text-[11px] text-gray-300">
              No matches for “{keyword}”
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span className="border border-white/15 px-1.5 py-0.5 text-[10px] text-gray-300">
            {matchCase ? "Match case" : "Ignore case"}
          </span>
          <button
            type="button"
            onClick={onNewSearch}
            className="border border-white/20 bg-black/15 px-2 py-0.5 text-[10px] text-gray-200 hover:border-white/50"
          >
            New search
          </button>
        </div>
      </div>

      <div className="scs-scrollbar min-h-0 flex-1 overflow-auto p-3">
        {results.truncated && (
          <p className="mb-2 border border-amber-400/30 bg-amber-400/10 px-2 py-1 text-[10px] text-amber-200">
            Search hit its size cap; replace all is disabled. Replace matches individually or narrow the search.
          </p>
        )}

        {current ? (
          <MatchContext match={current.match} />
        ) : (
          <div className="border border-white/10 bg-black/20 px-3 py-6 text-center text-[11px] text-gray-400">
            No matches left. Use “New search” to try another keyword.
          </div>
        )}

        <div className="mt-3">
          <label
            htmlFor={replacementId}
            className="mb-1 block text-[10px] uppercase tracking-wide text-gray-400"
          >
            Replace with
          </label>
          <input
            id={replacementId}
            ref={replacementRef}
            value={replacement}
            onChange={(event) => onReplacementChange(event.target.value)}
            placeholder="Replacement text (empty deletes)"
            autoComplete="off"
            spellCheck={false}
            className="w-full border border-white/20 bg-black/25 px-2 py-1.5 font-mono text-xs outline-none placeholder:text-gray-600 focus:border-white/60"
          />
        </div>

        <div className="mt-2 flex flex-wrap gap-1.5">
          <ActionButton onClick={onReplace} disabled={!current || busy || confirmMass}>
            Replace
          </ActionButton>
          <ActionButton onClick={onSkip} disabled={!current || busy || confirmMass}>
            Skip
          </ActionButton>
          <ActionButton onClick={onBack} disabled={!current || busy || confirmMass}>
            Back
          </ActionButton>
          <ActionButton onClick={onEdit} disabled={!current || busy || confirmMass}>
            Edit selection
          </ActionButton>
          <ActionButton onClick={onNewSearchFromSelection} disabled={!current || busy || confirmMass}>
            Search selection
          </ActionButton>
          <ActionButton
            onClick={onReplaceAll}
            disabled={results.totalMatches === 0 || results.truncated || busy || confirmMass}
            emphasis
          >
            Replace all
          </ActionButton>
          <ActionButton onClick={onUndo} disabled={busy || !canUndo}>
            Undo
          </ActionButton>
          <ActionButton onClick={onRedo} disabled={busy || !canRedo}>
            Redo
          </ActionButton>
        </div>

        {confirmMass && (
          <div
            ref={confirmRef}
            role="alertdialog"
            aria-label="Confirm replace all"
            className="mt-3 border border-amber-400/40 bg-amber-400/10 p-2"
          >
            <p className="text-xs text-amber-100">
              {massReplaceLabel(results.totalMatches, results.files.length)}
            </p>
            <p className="mt-1 text-[10px] text-amber-200/80">
              Writes every changed file to disk. Ctrl+Z undoes the whole batch.
            </p>
            <div className="mt-2 flex gap-1.5">
              <ActionButton onClick={onConfirmMass} disabled={busy} emphasis>
                Replace all
              </ActionButton>
              <ActionButton onClick={onCancelMass} disabled={busy}>
                Cancel
              </ActionButton>
            </div>
          </div>
        )}

        <div className="mt-3 min-h-4" aria-live="polite">
          {error && <p className="text-[11px] text-red-300">{error}</p>}
          {!error && status && <p className="text-[11px] text-gray-300">{status}</p>}
        </div>
      </div>
    </section>
  );
}

function MatchContext({ match }: { match: TextMatch }) {
  return (
    <div className="flex gap-2 border border-white/10 bg-black/25 p-2 font-mono text-[11px] leading-5">
      <span className="shrink-0 select-none tabular-nums text-gray-500">
        {formatLineColumn(match.line, match.column)}
      </span>
      <div className="min-w-0 whitespace-pre-wrap break-words">
        {match.clippedBefore && <span className="text-gray-500">…</span>}
        <span className="text-gray-300">{match.before}</span>
        <mark className="bg-amber-400/35 text-amber-100">{match.matched}</mark>
        <span className="text-gray-300">{match.after}</span>
        {match.clippedAfter && <span className="text-gray-500">…</span>}
      </div>
    </div>
  );
}

function EditorView({
  editor,
  editorRef,
  onUse,
  onNewSearch,
  onCancel,
  onDeleteFile,
}: {
  editor: EditorState;
  editorRef: RefObject<HTMLDivElement | null>;
  onUse: (term: string | null) => void;
  onNewSearch: () => void;
  onCancel: () => void;
  onDeleteFile: () => void;
}) {
  const [selectionLength, setSelectionLength] = useState(0);
  const activeRef = useRef<HTMLElement>(null);
  const segments = useMemo(
    () => highlightSegments(editor.content, editor.spans, editor.start),
    [editor],
  );

  useEffect(() => {
    const element = editorRef.current;
    if (!element) return;
    element.focus();
    const start = Math.min(editor.start, editor.content.length);
    const end = Math.min(editor.end, editor.content.length);
    selectOffsets(element, start, end);
    activeRef.current?.scrollIntoView({ block: "center" });
    setSelectionLength(Math.max(0, end - start));
  }, [editor, editorRef]);

  const currentSelection = (): string | null => {
    const element = editorRef.current;
    const selection = window.getSelection();
    if (!element || !selection || selection.rangeCount === 0) return null;
    if (
      !element.contains(selection.anchorNode) ||
      !element.contains(selection.focusNode)
    ) {
      return null;
    }
    const text = selection.toString();
    return text.length > 0 ? text : null;
  };

  const syncSelection = () => {
    setSelectionLength(currentSelection()?.length ?? 0);
  };

  const onEditorKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // Ctrl+A in a plain element would select the whole dialog; scope it to the
    // file so "Use selection" means what a textarea user expects.
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      const element = editorRef.current;
      if (!element) return;
      event.preventDefault();
      selectOffsets(element, 0, editor.content.length);
      setSelectionLength(editor.content.length);
      return;
    }
    syncSelection();
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col p-3">
      <div className="mb-2 flex shrink-0 items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-mono text-[11px]" title={editor.path}>
              {editor.path}
            </span>
            <button
              type="button"
              onClick={onDeleteFile}
              aria-label={`Delete ${editor.path}`}
              title={`Delete ${editor.path} from disk`}
              className="shrink-0 border border-white/20 bg-black/15 px-1.5 py-0.5 text-[10px] text-gray-300 hover:border-red-300/60 hover:text-red-200"
            >
              Delete file
            </button>
          </div>
          <p className="text-[10px] text-gray-400">
            Drag to select the exact text to search for. Every highlight is a
            match; the amber one is pre-selected.
          </p>
        </div>
        <span className="shrink-0 text-[10px] tabular-nums text-gray-400">
          {selectionLength} chars selected
        </span>
      </div>

      <div
        ref={editorRef}
        role="textbox"
        aria-readonly="true"
        aria-multiline="true"
        aria-label="File content; select the text to search for"
        tabIndex={0}
        onSelect={syncSelection}
        onKeyDown={onEditorKeyDown}
        onKeyUp={syncSelection}
        onMouseUp={syncSelection}
        className="scs-scrollbar min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words border border-white/15 bg-black/25 p-2 font-mono text-[11px] leading-[18px] text-gray-300 outline-none focus:border-white/40"
      >
        {segments.map((segment, index) =>
          segment.kind === "plain" ? (
            <span key={index}>{segment.text}</span>
          ) : (
            <mark
              key={index}
              ref={segment.kind === "active" ? activeRef : undefined}
              className={
                segment.kind === "active"
                  ? "bg-amber-400/45 text-amber-50 outline outline-1 outline-amber-300/70"
                  : "bg-amber-400/25 text-amber-100"
              }
            >
              {segment.text}
            </mark>
          ),
        )}
      </div>

      {editor.spansTruncated && (
        <p className="mt-1 shrink-0 text-[10px] text-amber-200">
          Highlighting the first {editor.spans.length} matches; selection still covers the whole file.
        </p>
      )}

      {/* Keep the DOM selection alive while a toolbar button is clicked. */}
      <div
        className="mt-2 flex shrink-0 flex-wrap gap-1.5"
        onMouseDown={(event) => event.preventDefault()}
      >
        <ActionButton onClick={() => onUse(currentSelection())} emphasis>
          Use selection
        </ActionButton>
        <ActionButton onClick={onNewSearch}>Search selection</ActionButton>
        <ActionButton onClick={onCancel}>Back</ActionButton>
      </div>
    </section>
  );
}

/**
 * Marks `[start, end)` as the native selection. The editor's text nodes
 * reproduce the file byte for byte, so offsets map one to one.
 */
function selectOffsets(root: HTMLElement, start: number, end: number): boolean {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let position = 0;
  let startNode: Text | null = null;
  let endNode: Text | null = null;
  let startOffset = 0;
  let endOffset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    const length = text.data.length;
    if (!startNode && start <= position + length) {
      startNode = text;
      startOffset = Math.max(0, start - position);
    }
    if (!endNode && end <= position + length) {
      endNode = text;
      endOffset = Math.max(0, end - position);
    }
    if (startNode && endNode) break;
    position += length;
  }
  if (!startNode || !endNode) return false;
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  const selection = window.getSelection();
  if (!selection) return false;
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

function DeleteConfirm({
  path,
  busy,
  onConfirm,
  onCancel,
}: {
  path: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="absolute inset-0 z-10 flex items-center justify-center bg-black/70 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label="Delete file"
        className="w-full max-w-sm border border-red-400/40 bg-[#150d10] p-3"
      >
        <p className="text-xs text-red-100">Delete this file from disk?</p>
        <p className="mt-1 break-all font-mono text-[11px] text-gray-300">{path}</p>
        <p className="mt-1 text-[10px] text-gray-400">
          Deleting is not part of the text-edit history; Ctrl+Z cannot bring it back.
        </p>
        <div className="mt-3 flex gap-1.5">
          <ActionButton onClick={onConfirm} disabled={busy} danger>
            Delete file
          </ActionButton>
          <ActionButton onClick={onCancel} disabled={busy} autoFocus>
            Cancel
          </ActionButton>
        </div>
      </div>
    </div>
  );
}

interface ShortcutItem {
  keys: string;
  label: string;
  onActivate: () => void;
  disabled?: boolean;
}

function ShortcutFooter({ items }: { items: ShortcutItem[] }) {
  return (
    <footer className="flex shrink-0 flex-wrap gap-1.5 border-t border-white/15 px-3 py-2">
      {items.map((item) => (
        <button
          key={`${item.keys}:${item.label}`}
          type="button"
          onClick={item.onActivate}
          disabled={item.disabled}
          onMouseDown={(event) => event.preventDefault()}
          title={`${item.keys}: ${item.label}`}
          className="border border-white/15 bg-black/15 px-2 py-0.5 text-[10px] text-gray-300 hover:border-white/50 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          <span className="text-gray-500">{item.keys} |</span> {item.label}
        </button>
      ))}
    </footer>
  );
}

function ActionButton({
  children,
  onClick,
  disabled,
  emphasis,
  danger,
  autoFocus,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  emphasis?: boolean;
  danger?: boolean;
  autoFocus?: boolean;
}) {
  const tone = danger
    ? "border-red-400/50 text-red-100 hover:border-red-300"
    : emphasis
      ? "border-amber-300/50 text-amber-100 hover:border-amber-200"
      : "border-white/20 text-gray-200 hover:border-white/50";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      autoFocus={autoFocus}
      className={`border bg-black/15 px-2 py-0.5 text-[11px] disabled:cursor-not-allowed disabled:opacity-40 ${tone}`}
    >
      {children}
    </button>
  );
}

function plural(count: number, singular: string, pluralForm?: string): string {
  return `${count} ${count === 1 ? singular : (pluralForm ?? `${singular}s`)}`;
}

function errorMessage(caught: unknown): string {
  if (typeof caught === "string") return caught;
  if (caught instanceof Error) return caught.message;
  return "Something went wrong.";
}
