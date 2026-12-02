import { useState, useEffect, useRef } from "react";
import {
  setTargetSubdir,
  getScanConcurrency,
  setScanConcurrency,
  clearWebDAVCache,
  parseAndClampScanConcurrency,
  DEFAULT_SCAN_CONCURRENCY,
  MIN_SCAN_CONCURRENCY,
  MAX_SCAN_CONCURRENCY,
  clearSubdirectories,
  syncSubdirectoriesToMount,
} from "../settings";
import TextInput from "./TextInput";

interface SettingsViewProps {
  onClose: () => void;
  targetSubdir: string;
  onTargetSubdirChange: (subdir: string) => void;
  /** Lets the folder dropdown re-read the list after a clear or sync. */
  onSubdirectoriesChanged: () => void;
}

type ActionStatus = 'idle' | 'busy' | 'success' | 'error';

function getActionButtonClass(status: ActionStatus): string {
  const base = "shrink-0 px-2.5 py-1 text-xs border bg-transparent outline-none cursor-pointer active:scale-95 transition-all duration-150 text-nowrap disabled:opacity-40 disabled:cursor-not-allowed";
  switch (status) {
    case 'success':
      return `${base} border-emerald-500 text-emerald-200`;
    case 'error':
      return `${base} border-red-500 text-red-300`;
    case 'busy':
      return `${base} border-amber-400/60 text-amber-200`;
    default:
      return `${base} border-white/20 hover:border-amber-400/60 hover:text-amber-200 focus:border-amber-400/60 text-gray-300`;
  }
}

function getCacheButtonLabel(status: ActionStatus): string {
  switch (status) {
    case 'busy':
      return 'Clearing…';
    case 'success':
      return 'Cache cleared';
    case 'error':
      return 'Clear failed';
    default:
      return 'Clear Cache';
  }
}

function getClearButtonLabel(status: ActionStatus, count: number): string {
  switch (status) {
    case 'busy':
      return 'Clearing…';
    case 'success':
      return count > 0 ? `Cleared ${count}` : 'Nothing to clear';
    case 'error':
      return 'Clear failed';
    default:
      return 'Clear All';
  }
}

function SettingsView({
  onClose,
  targetSubdir,
  onTargetSubdirChange,
  onSubdirectoriesChanged,
}: SettingsViewProps) {
  const [draft, setDraft] = useState<string>(targetSubdir);
  const [concurrencyDraft, setConcurrencyDraft] = useState<string>(String(DEFAULT_SCAN_CONCURRENCY));
  const [subdirStatus, setSubdirStatus] = useState<'idle' | 'success' | 'error'>('idle');
  const [concurrencyStatus, setConcurrencyStatus] = useState<'idle' | 'success' | 'error'>('idle');
  const [cacheStatus, setCacheStatus] = useState<ActionStatus>('idle');
  const [clearStatus, setClearStatus] = useState<ActionStatus>('idle');
  const [clearCount, setClearCount] = useState<number>(0);
  const [syncStatus, setSyncStatus] = useState<ActionStatus>('idle');
  const [syncLabel, setSyncLabel] = useState<string>('');
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const concurrencyDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onChangeRef = useRef(onTargetSubdirChange);
  onChangeRef.current = onTargetSubdirChange;
  const onSubdirectoriesChangedRef = useRef(onSubdirectoriesChanged);
  onSubdirectoriesChangedRef.current = onSubdirectoriesChanged;

  // Load stored scan concurrency on mount
  useEffect(() => {
    let active = true;
    getScanConcurrency().then((c) => {
      if (active) setConcurrencyDraft(String(c));
    });
    return () => {
      active = false;
    };
  }, []);

  // Sync from parent only when the parent value changes externally.
  useEffect(() => {
    setDraft(targetSubdir);
    setSubdirStatus('idle');
  }, [targetSubdir]);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (concurrencyDebounceRef.current) clearTimeout(concurrencyDebounceRef.current);
    };
  }, []);

  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [onClose]);

  const persist = async (newVal: string) => {
    try {
      await setTargetSubdir(newVal);
      onChangeRef.current(newVal);
      setSubdirStatus('success');
    } catch (e) {
      console.error("Failed to save target subdirectory setting:", e);
      setSubdirStatus('error');
    }
  };

  const persistConcurrency = async (threads: number) => {
    try {
      await setScanConcurrency(threads);
      setConcurrencyStatus('success');
    } catch (e) {
      console.error("Failed to save scan concurrency setting:", e);
      setConcurrencyStatus('error');
    }
  };

  const handleClearCache = async () => {
    setCacheStatus('busy');
    try {
      await clearWebDAVCache();
      setCacheStatus('success');
      setTimeout(() => setCacheStatus('idle'), 2000);
    } catch (e) {
      console.error("Failed to clear WebDAV cache:", e);
      setCacheStatus('error');
      setTimeout(() => setCacheStatus('idle'), 3000);
    }
  };

  const handleClearAll = async () => {
    setClearStatus('busy');
    try {
      const count = await clearSubdirectories();
      onSubdirectoriesChangedRef.current();
      setClearCount(count);
      setClearStatus('success');
      setTimeout(() => setClearStatus('idle'), 3000);
    } catch (e) {
      console.error("Failed to clear subdirectories:", e);
      setClearStatus('error');
      setTimeout(() => setClearStatus('idle'), 3000);
    }
  };

  const handleSyncToMount = async () => {
    setSyncStatus('busy');
    try {
      const { removed } = await syncSubdirectoriesToMount(targetSubdir);
      onSubdirectoriesChangedRef.current();
      setSyncLabel(removed.length > 0 ? `Removed ${removed.length}` : 'Already in sync');
      setSyncStatus('success');
      setTimeout(() => {
        setSyncStatus('idle');
        setSyncLabel('');
      }, 4000);
    } catch (e) {
      console.error("Failed to sync subdirectories to the mount:", e);
      setSyncLabel('Sync failed');
      setSyncStatus('error');
      setTimeout(() => {
        setSyncStatus('idle');
        setSyncLabel('');
      }, 4000);
    }
  };

  const handleChange = (newVal: string) => {
    setDraft(newVal);
    setSubdirStatus('idle');
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void persist(newVal.trim()), 400);
  };

  const handleConcurrencyChange = (raw: string) => {
    setConcurrencyDraft(raw);
    setConcurrencyStatus('idle');
    const clamped = parseAndClampScanConcurrency(raw);
    if (clamped !== null) {
      if (concurrencyDebounceRef.current) clearTimeout(concurrencyDebounceRef.current);
      concurrencyDebounceRef.current = setTimeout(() => void persistConcurrency(clamped), 400);
    }
  };

  const handleConcurrencyBlur = () => {
    if (concurrencyDebounceRef.current) {
      clearTimeout(concurrencyDebounceRef.current);
      concurrencyDebounceRef.current = null;
    }
    const clamped = parseAndClampScanConcurrency(concurrencyDraft);
    const finalVal = clamped ?? DEFAULT_SCAN_CONCURRENCY;
    setConcurrencyDraft(String(finalVal));
    void persistConcurrency(finalVal);
  };

  // Clear and sync both rewrite the same saved list; serializing them avoids a
  // sync writing a stale "kept" set back after a clear.
  const subdirsBusy = clearStatus === 'busy' || syncStatus === 'busy';
  const syncButtonLabel =
    syncStatus === 'idle' ? 'Sync to mount' : syncStatus === 'busy' ? 'Syncing…' : syncLabel;

  return (
    <div role="dialog" aria-label="Settings" className="flex flex-wrap items-center gap-3 w-full">
      <div className="flex-1 min-w-0">
        <label className="sr-only" htmlFor="scs-target-subdir">Mount root subdirectory</label>
        <TextInput
          id="scs-target-subdir"
          type="text"
          value={draft}
          onChange={(e) => handleChange(e.target.value)}
          placeholder="Mount root subdirectory..."
          status={subdirStatus}
          className="w-full"
        />
      </div>
      <div className="flex items-center gap-1.5 shrink-0 ml-1">
        <label htmlFor="scs-scan-concurrency" className="text-xs text-gray-300 font-light select-none">
          Threads:
        </label>
        <TextInput
          id="scs-scan-concurrency"
          type="number"
          min={MIN_SCAN_CONCURRENCY}
          max={MAX_SCAN_CONCURRENCY}
          value={concurrencyDraft}
          onChange={(e) => handleConcurrencyChange(e.target.value)}
          onBlur={handleConcurrencyBlur}
          title="Number of concurrent threads for scanning and uploads (1–64)"
          status={concurrencyStatus}
          className="w-14 text-center [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
        />
      </div>
      <button
        type="button"
        disabled={cacheStatus === 'busy'}
        onClick={handleClearCache}
        className={getActionButtonClass(cacheStatus)}
        title="Clear cached remote WebDAV file listings"
      >
        {getCacheButtonLabel(cacheStatus)}
      </button>
      <button
        type="button"
        disabled={subdirsBusy}
        onClick={handleClearAll}
        className={getActionButtonClass(clearStatus)}
        title="Remove every saved subdirectory"
      >
        {getClearButtonLabel(clearStatus, clearCount)}
      </button>
      <button
        type="button"
        disabled={subdirsBusy}
        onClick={handleSyncToMount}
        className={getActionButtonClass(syncStatus)}
        title="Remove saved subdirectories that no longer exist under the mount directory"
      >
        {syncButtonLabel}
      </button>
      <button
        type="button"
        onClick={onClose}
        className="shrink-0 px-3 py-1 text-xs border border-white/20 hover:border-white/50 focus:border-white/60 bg-transparent text-white outline-none cursor-pointer active:scale-95 transition-all duration-150 text-nowrap"
      >
        Close Settings
      </button>
    </div>
  );
}

export default SettingsView;
