import { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Dropdown from "./components/Dropdown";
import BackgroundWrapper from "./BackgroundWrapper";
import BaseWebDAVURL from "./components/BaseWebDAVUrl";
import CredentialsForm from "./components/CredentialsForm";
import SettingsView from "./components/SettingsView";
import { RcloneActions } from "./components/RcloneActions";
import RcloneConsole from "./components/RcloneConsole";
import AppFrame from "./components/AppFrame";
import ProgressPanel from "./components/ProgressPanel";
import ReviewChanges from "./components/ReviewChanges";
import SearchReplaceDialog from "./components/SearchReplace";
import { useRcloneExecution } from "./hooks/useRcloneExecution";
import type { ProgressState } from "./progress";
import { getBulkPresets, getTargetSubdir, setBulkPresets } from "./settings";
import { upsertBulkPreset } from "./bulkPresets";
import { BULK_MIN_FOLDERS } from "./bulk";

function App() {
  const [mountDir, setMountDir] = useState<string>("");
  const [targetSubdir, setTargetSubdir] = useState<string>("");
  const [selectedSubdir, setSelectedSubdir] = useState<string>("");
  const [bulkTicks, setBulkTicks] = useState<string[]>([]);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [subdirsRevision, setSubdirsRevision] = useState<number>(0);
  const [reviewOpen, setReviewOpen] = useState<boolean>(false);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [logs, setLogs] = useState<string>("");
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [progress, setProgress] = useState<ProgressState | null>(null);
  const mountSeq = useRef(0);
  const { runRclone, cancelCommand } = useRcloneExecution(
    setLogs,
    isRunning,
    setIsRunning,
    setProgress,
  );

  const updateMountDir = async (subdir?: string) => {
    const seq = ++mountSeq.current;
    try {
      const resolved = await invoke<string>("get_mount_dir", {
        targetSubdir: subdir ? subdir : undefined,
      });
      if (mountSeq.current === seq) setMountDir(resolved);
    } catch (e) {
      console.error("Failed to get mount dir:", e);
    }
  };

  // Keep the finished/failed strip visible long enough to read, then clear it.
  useEffect(() => {
    if (!progress?.done) return;
    const delay = progress.failed ? 12_000 : 5_000;
    const timer = window.setTimeout(() => setProgress(null), delay);
    return () => window.clearTimeout(timer);
  }, [progress]);

  useEffect(() => {
    // Fetch target subdirectory from the single settings module.
    getTargetSubdir()
      .then((sub) => {
        setTargetSubdir(sub);
        updateMountDir(sub);
      })
      .catch((e) => {
        console.error(e);
        updateMountDir();
      });
  }, []);

  useEffect(() => {
    const name = bulkTicks[0] ?? selectedSubdir.trim();
    const title = bulkTicks.length >= BULK_MIN_FOLDERS
      ? `scs-rclient: ${bulkTicks.length} folders`
      : name
        ? `scs-rclient: ${name.endsWith("/") ? name : `${name}/`}`
        : "scs-rclient";

    document.title = title;
    getCurrentWindow().setTitle(title).catch(() => {});
  }, [selectedSubdir, bulkTicks]);

  const handleTargetSubdirChange = (newSub: string) => {
    setTargetSubdir(newSub);
    void updateMountDir(newSub);
  };

  const handleOpenFolder = async () => {
    try {
      await invoke("open_local_dir", {
        targetSubdir: targetSubdir || undefined,
        subdir: selectedSubdir,
      });
    } catch (e) {
      setLogs((prev) => `${prev}\nFailed to open folder: ${e}\n`);
    }
  };

  // Auto-remember the folder set a bulk action fired on; never blocks the run itself.
  const handleBulkRun = (folders: string[]) => {
    getBulkPresets()
      .then((presets) => setBulkPresets(upsertBulkPreset(presets, folders)))
      .catch((e) => console.error("Failed to save bulk preset:", e));
  };

  return (
    <BackgroundWrapper>
      <div className="flex flex-col h-screen w-full box-border overflow-hidden p-2 justify-between">
        <AppFrame>
          <div className="shrink-0">
            <RcloneActions
              isRunning={isRunning}
              runRclone={runRclone}
              cancelCommand={cancelCommand}
              bulkFolders={bulkTicks}
              onBulkRun={handleBulkRun}
              onReview={() => setReviewOpen(true)}
            />
          </div>

          <div className="flex-1 min-h-0 flex flex-col overflow-hidden my-1 hide-on-compact-height">
            {progress && <ProgressPanel progress={progress} />}
            <RcloneConsole
              logs={logs}
              onClear={() => setLogs("")}
              onOpenFolder={handleOpenFolder}
              onSearchReplace={() => setSearchOpen(true)}
              selectedSubdir={selectedSubdir}
            />
          </div>

          <div className="shrink-0 text-white flex flex-col gap-2 w-full">
            <div className="directory-pane font-light hide-on-short-height">
              <div className="flex items-baseline justify-between gap-4 w-full min-w-0">
                <Dropdown
                  onSelect={setSelectedSubdir}
                  onBulkChange={setBulkTicks}
                  reloadKey={subdirsRevision}
                />
                <div
                  className="italic truncate shrink-[9999] min-w-0 ml-auto"
                  title="a subdirectory of your WebDAV drive"
                >
                  a subdirectory of your WebDAV drive
                </div>
              </div>
              {mountDir && (
                <div className="text-[10px] text-gray-400 mt-1 opacity-70">
                  Mount directory: {mountDir}
                </div>
              )}
            </div>
            <div className="settings-pane flex items-center gap-2 w-full hide-on-compact-height">
              <div className={showSettings ? "hidden" : "flex items-center gap-2 w-full"}>
                <CredentialsForm />
                <BaseWebDAVURL />
                <button
                  type="button"
                  onClick={() => setShowSettings(true)}
                  className="shrink-0 px-3 py-1 text-xs border border-white/20 hover:border-white/50 focus:border-white/60 bg-transparent text-white outline-none cursor-pointer active:scale-95 transition-all duration-150 text-nowrap"
                >
                  Settings
                </button>
              </div>
              {showSettings && (
                <SettingsView
                  onClose={() => setShowSettings(false)}
                  targetSubdir={targetSubdir}
                  onTargetSubdirChange={handleTargetSubdirChange}
                  onSubdirectoriesChanged={() => setSubdirsRevision((n) => n + 1)}
                />
              )}
            </div>
          </div>
        </AppFrame>
      </div>
      {reviewOpen && (
        <ReviewChanges
          subdir={selectedSubdir}
          targetSubdir={targetSubdir}
          onClose={() => setReviewOpen(false)}
        />
      )}
      {searchOpen && (
        <SearchReplaceDialog
          subdir={selectedSubdir}
          targetSubdir={targetSubdir}
          onClose={() => setSearchOpen(false)}
        />
      )}
    </BackgroundWrapper>
  );
}

export default App;
