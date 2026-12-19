"use client";

import dynamic from "next/dynamic";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AlertCircle,
  CheckCircle2,
  Code2,
  Loader2,
  Play,
  RotateCcw,
  Sparkles,
  Wrench,
  X,
} from "lucide-react";
import {
  AiAssistantPanel,
  MAX_FIX_ATTEMPTS,
  type FixRequest,
} from "@/components/AiAssistantPanel";
import { ConsolePanel, type ConsoleTab } from "@/components/ConsolePanel";
import { FileExplorer } from "@/components/FileExplorer";
import {
  RUN_LIMITS,
  getExecutionMode,
  type RunFilePayload,
  type RunResponse,
} from "@/lib/compilers";
import { buildHtmlPreview } from "@/lib/html-preview";
import { DEFAULT_ACTIVE_FILE, STARTER_PROJECT } from "@/lib/starter-project";
import { measureBytes } from "@/lib/vfs/storage";
import { useVfs, type VfsMutationResult } from "@/lib/vfs/useVfs";
import {
  detectLanguage,
  type VfsFile,
  type VfsMap,
  type VfsPath,
} from "@/types/vfs";

const CodeEditor = dynamic(() => import("@/components/CodeEditor"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-[#1e1e1e] text-xs text-zinc-500">
      Initializing editor…
    </div>
  ),
});

const DiffPreview = dynamic(() => import("@/components/DiffPreview"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-[#1e1e1e] text-xs text-zinc-500">
      Loading diff preview…
    </div>
  ),
});

interface PendingDiff {
  path: VfsPath;
  original: string;
  modified: string;
  fromErrorFix?: boolean;
}

interface WorkbenchProps {
  /** Reserved right-side panel slot for Sprint 2B's AI Assistant. */
  assistantSlot?: ReactNode;
  /** Reserved slot in the error output header for Sprint 2B's "Fix Error with AI" button. */
  fixErrorSlot?: ReactNode;
}

const INITIAL_OPEN_TABS: VfsPath[] = Object.keys(STARTER_PROJECT).sort((a, b) =>
  a.localeCompare(b)
);

function getDirName(path: VfsPath): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

function collectHelperFiles(
  entryPath: VfsPath,
  entryContent: string,
  vfs: VfsMap
): RunFilePayload[] {
  const entryDir = getDirName(entryPath);
  let totalBytes = measureBytes(entryContent);

  const candidates = Object.keys(vfs)
    .filter((path) => path !== entryPath)
    .sort((a, b) => {
      const aSameDir = getDirName(a) === entryDir ? 0 : 1;
      const bSameDir = getDirName(b) === entryDir ? 0 : 1;
      if (aSameDir !== bSameDir) return aSameDir - bSameDir;
      return a.localeCompare(b);
    });

  const helperFiles: RunFilePayload[] = [];
  for (const path of candidates) {
    if (helperFiles.length >= RUN_LIMITS.maxFiles) break;
    const content = vfs[path].content;
    const fileBytes = measureBytes(path) + measureBytes(content);
    if (totalBytes + fileBytes > RUN_LIMITS.maxTotalBytes) continue;
    totalBytes += fileBytes;
    helperFiles.push({ name: path, content });
  }

  return helperFiles;
}

export function Workbench({ assistantSlot, fixErrorSlot }: WorkbenchProps = {}) {
  const {
    vfs,
    hydrated,
    saveStatus,
    saveError,
    createFile,
    updateFileContent,
    deleteFile,
    resetVfs,
  } = useVfs();

  const [openTabs, setOpenTabs] = useState<VfsPath[]>(INITIAL_OPEN_TABS);
  const [activePath, setActivePath] = useState<VfsPath | null>(
    DEFAULT_ACTIVE_FILE
  );
  const [consoleOpen, setConsoleOpen] = useState(true);
  const [consoleTab, setConsoleTab] = useState<ConsoleTab>("output");
  const [stdin, setStdin] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [runResult, setRunResult] = useState<RunResponse | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [runFilePath, setRunFilePath] = useState<string | null>(null);
  const [previewSrcDoc, setPreviewSrcDoc] = useState<string | null>(null);
  const [previewSourcePath, setPreviewSourcePath] = useState<VfsPath | null>(
    null
  );
  const [aiOpen, setAiOpen] = useState(true);
  const [pendingDiff, setPendingDiff] = useState<PendingDiff | null>(null);
  const [fixAttemptCount, setFixAttemptCount] = useState(0);
  const [lastRunWasVerification, setLastRunWasVerification] = useState(false);
  const [fixRequest, setFixRequest] = useState<FixRequest | null>(null);

  const runningRef = useRef(false);
  const nextFixIdRef = useRef(1);

  // Derive visible tabs & active file strictly from existing VFS entries so
  // deleted files or multi-tab removals never leave dangling tabs.
  const validOpenTabs = useMemo(
    () => openTabs.filter((path) => path in vfs),
    [openTabs, vfs]
  );

  const resolvedActivePath = useMemo<VfsPath | null>(() => {
    if (activePath && activePath in vfs) return activePath;
    if (validOpenTabs.length > 0) return validOpenTabs[0];
    const remaining = Object.keys(vfs).sort((a, b) => a.localeCompare(b));
    return remaining[0] ?? null;
  }, [activePath, vfs, validOpenTabs]);

  const activeFile = resolvedActivePath ? vfs[resolvedActivePath] : null;

  const handleSelectFile = useCallback((path: VfsPath) => {
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setActivePath(path);
    setPendingDiff(null);
  }, []);

  const handleCreateFile = useCallback(
    (rawPath: string): VfsMutationResult => {
      const result = createFile(rawPath);
      if (result.ok) {
        setOpenTabs((prev) =>
          prev.includes(result.path) ? prev : [...prev, result.path]
        );
        setActivePath(result.path);
        setPendingDiff(null);
      }
      return result;
    },
    [createFile]
  );

  const handleDeleteFile = useCallback(
    (path: VfsPath) => {
      const result = deleteFile(path);
      if (!result.ok) {
        setConsoleOpen(true);
        setConsoleTab("output");
        setRunResult(null);
        setRunError(result.error);
        return;
      }

      setPendingDiff((curr) => (curr?.path === path ? null : curr));
      setOpenTabs((prev) => {
        const index = prev.indexOf(path);
        const nextTabs = prev.filter((item) => item !== path);
        setActivePath((current) => {
          if (current !== path) return current;
          if (nextTabs.length === 0) return null;
          return nextTabs[Math.min(index, nextTabs.length - 1)] ?? null;
        });
        return nextTabs;
      });
    },
    [deleteFile]
  );

  const handleCloseTab = useCallback((path: VfsPath) => {
    setPendingDiff((curr) => (curr?.path === path ? null : curr));
    setOpenTabs((prev) => {
      const index = prev.indexOf(path);
      const nextTabs = prev.filter((item) => item !== path);
      setActivePath((current) => {
        if (current !== path) return current;
        if (nextTabs.length === 0) return null;
        return nextTabs[Math.min(index, nextTabs.length - 1)] ?? null;
      });
      return nextTabs;
    });
  }, []);

  const handleRefreshPreview = useCallback(() => {
    const target =
      previewSourcePath && vfs[previewSourcePath]
        ? previewSourcePath
        : activeFile && detectLanguage(activeFile.path) === "html"
          ? activeFile.path
          : null;
    if (!target) return;
    setPreviewSourcePath(target);
    setPreviewSrcDoc(buildHtmlPreview(target, vfs));
  }, [previewSourcePath, activeFile, vfs]);

  /**
   * Executes a specific file snapshot directly (avoiding stale React state
   * when triggered immediately after "Accept, Apply & Re-Run").
   */
  const executeFile = useCallback(
    async (
      targetFile: VfsFile,
      vfsSnapshot: VfsMap,
      options?: { isVerification?: boolean }
    ) => {
      if (runningRef.current) return;
      setConsoleOpen(true);

      const monacoLang = detectLanguage(targetFile.path);
      const mode = getExecutionMode(monacoLang);
      const isVerification = Boolean(options?.isVerification);

      if (mode === "html-preview") {
        setPreviewSourcePath(targetFile.path);
        setPreviewSrcDoc(buildHtmlPreview(targetFile.path, vfsSnapshot));
        setConsoleTab("preview");
        setLastRunWasVerification(false);
        return;
      }

      if (mode === "unsupported") {
        setConsoleTab("output");
        setRunResult(null);
        setRunFilePath(targetFile.path);
        setLastRunWasVerification(false);
        setRunError(
          `Execution is not supported for "${targetFile.path}" (${monacoLang}). Supported: python, cpp, c, java, rust, go, typescript, javascript, sql, shell, and html (Live Preview).`
        );
        return;
      }

      runningRef.current = true;
      setIsRunning(true);
      setConsoleTab("output");
      setRunFilePath(targetFile.path);
      setRunResult(null);
      setRunError(null);
      setLastRunWasVerification(isVerification);

      try {
        const files = collectHelperFiles(
          targetFile.path,
          targetFile.content,
          vfsSnapshot
        );
        const response = await fetch("/api/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            language: monacoLang,
            code: targetFile.content,
            input: stdin,
            files,
          }),
        });

        const data = (await response.json()) as Partial<RunResponse> & {
          error?: string;
        };

        if (!response.ok) {
          setRunError(
            typeof data.error === "string"
              ? data.error
              : `Execution request failed with HTTP ${response.status}.`
          );
          return;
        }

        const result: RunResponse = {
          output: typeof data.output === "string" ? data.output : "",
          error: typeof data.error === "string" ? data.error : "",
          status: typeof data.status === "string" ? data.status : "unknown",
          exitCode: typeof data.exitCode === "number" ? data.exitCode : null,
          time: typeof data.time === "number" ? data.time : null,
          memory: typeof data.memory === "number" ? data.memory : null,
        };

        setRunResult(result);
        if (result.exitCode === 0) {
          // Successful verification/run resets retry budget.
          setFixAttemptCount(0);
          setLastRunWasVerification(false);
        }
      } catch {
        setRunError("Network error while calling /api/run.");
      } finally {
        runningRef.current = false;
        setIsRunning(false);
      }
    },
    [stdin]
  );

  const handleRunCode = useCallback(async () => {
    if (!activeFile) {
      setConsoleOpen(true);
      setConsoleTab("output");
      setRunResult(null);
      setRunFilePath(null);
      setRunError("No active file selected to run.");
      return;
    }

    if (runFilePath !== activeFile.path) {
      setFixAttemptCount(0);
    }
    await executeFile(activeFile, vfs, { isVerification: false });
  }, [activeFile, vfs, runFilePath, executeFile]);

  // Global Ctrl+Enter / Cmd+Enter shortcut (capture phase so it works inside Monaco).
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        void handleRunCode();
      }
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () =>
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [handleRunCode]);

  const handleResetWorkspace = useCallback(() => {
    resetVfs();
    setOpenTabs(INITIAL_OPEN_TABS);
    setActivePath(DEFAULT_ACTIVE_FILE);
    setPendingDiff(null);
    setRunResult(null);
    setRunError(null);
    setRunFilePath(null);
    setPreviewSrcDoc(null);
    setPreviewSourcePath(null);
    setFixAttemptCount(0);
    setLastRunWasVerification(false);
    setConsoleTab("output");
    setConsoleOpen(true);
  }, [resetVfs]);

  const handleClearOutput = useCallback(() => {
    setRunResult(null);
    setRunError(null);
    setRunFilePath(null);
    setLastRunWasVerification(false);
  }, []);

  const handleReviewDiff = useCallback(
    (path: string, modifiedCode: string, fromErrorFix?: boolean) => {
      const target = vfs[path];
      if (!target) return;
      setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
      setActivePath(path);
      setPendingDiff({
        path,
        original: target.content,
        modified: modifiedCode,
        fromErrorFix,
      });
    },
    [vfs]
  );

  const handleRejectDiff = useCallback(() => {
    setPendingDiff(null);
  }, []);

  const handleAcceptApplyDiff = useCallback(() => {
    if (!pendingDiff) return;
    const { path, modified } = pendingDiff;
    updateFileContent(path, modified);
    setActivePath(path);
    setPendingDiff(null);
  }, [pendingDiff, updateFileContent]);

  const handleAcceptApplyAndRerun = useCallback(() => {
    if (!pendingDiff) return;
    const { path, modified, fromErrorFix } = pendingDiff;
    const existing = vfs[path];
    if (!existing) {
      setPendingDiff(null);
      return;
    }

    // Build an explicit fresh snapshot so execution uses the newly applied code
    // immediately instead of reading stale React state.
    const updatedFile: VfsFile = {
      ...existing,
      content: modified,
      version: existing.version + 1,
      updatedAt: Date.now(),
    };
    const nextSnapshot: VfsMap = { ...vfs, [path]: updatedFile };

    updateFileContent(path, modified);
    setActivePath(path);
    setPendingDiff(null);
    void executeFile(updatedFile, nextSnapshot, {
      isVerification: Boolean(fromErrorFix),
    });
  }, [pendingDiff, vfs, updateFileContent, executeFile]);

  const handleRequestFixError = useCallback(() => {
    if (!runError && (!runResult || runResult.exitCode === 0)) return;
    if (fixAttemptCount >= MAX_FIX_ATTEMPTS) return;

    const targetFile = (runFilePath ? vfs[runFilePath] : null) ?? activeFile;
    if (!targetFile) return;

    const nextAttempt = fixAttemptCount + 1;
    setFixAttemptCount(nextAttempt);
    setAiOpen(true);
    setFixRequest({
      id: nextFixIdRef.current++,
      file: targetFile,
      retryCount: nextAttempt,
      errorContext: {
        stderr: runError ?? runResult?.error ?? "",
        stdout: runResult?.output ?? "",
        exitCode: runResult?.exitCode ?? null,
        status: runError ? "error" : runResult?.status,
      },
    });
  }, [activeFile, runError, runResult, runFilePath, vfs, fixAttemptCount]);

  const nextFixAttempt = Math.min(fixAttemptCount + 1, MAX_FIX_ATTEMPTS);
  const canRetryFix = fixAttemptCount < MAX_FIX_ATTEMPTS;

  const defaultFixErrorButton = canRetryFix ? (
    <button
      type="button"
      onClick={handleRequestFixError}
      disabled={!activeFile}
      className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-medium text-rose-200 transition-colors hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Wrench className="h-3 w-3" />
      {lastRunWasVerification && fixAttemptCount > 0
        ? `Still failing — Retry Fix with AI (Attempt ${nextFixAttempt}/${MAX_FIX_ATTEMPTS})`
        : fixAttemptCount > 0
          ? `Retry Fix with AI (Attempt ${nextFixAttempt}/${MAX_FIX_ATTEMPTS})`
          : "Fix Error with AI"}
    </button>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-zinc-900 px-2.5 py-1 text-[11px] text-rose-300">
      Max fix attempts reached ({MAX_FIX_ATTEMPTS}/{MAX_FIX_ATTEMPTS})
    </span>
  );

  const pendingDiffFile = pendingDiff ? vfs[pendingDiff.path] : null;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Top Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-zinc-800 bg-zinc-950 px-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-blue-600/20 text-blue-400 ring-1 ring-blue-500/30">
              <Code2 className="h-4 w-4" />
            </div>
            <span className="text-sm font-semibold tracking-tight text-zinc-100">
              Codexity
            </span>
            <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
              v0.1
            </span>
          </div>

          <span className="h-4 w-px bg-zinc-800" aria-hidden="true" />

          <span
            title={resolvedActivePath ?? undefined}
            className="truncate font-mono text-xs text-zinc-400"
          >
            {pendingDiff
              ? `${pendingDiff.path} (diff preview)`
              : (resolvedActivePath ?? "No file open")}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {saveStatus === "error" && (
            <span
              role="status"
              title={saveError ?? "Not saved"}
              className="hidden items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-300 sm:flex"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              Not saved
            </span>
          )}
          {saveStatus === "saved" && hydrated && (
            <span
              role="status"
              className="hidden items-center gap-1 text-[11px] text-zinc-500 sm:flex"
            >
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500/80" />
              Saved
            </span>
          )}

          <button
            type="button"
            onClick={() => void handleRunCode()}
            disabled={isRunning}
            title="Run Code (Ctrl+Enter)"
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-70"
          >
            {isRunning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" />
            )}
            {isRunning ? "Running…" : "Run Code"}
          </button>

          <button
            type="button"
            onClick={handleResetWorkspace}
            className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-600 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset Workspace
          </button>

          <button
            type="button"
            onClick={() => setAiOpen((prev) => !prev)}
            aria-pressed={aiOpen}
            title="Toggle AI Assistant"
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              aiOpen
                ? "border-blue-500/50 bg-blue-600/20 text-blue-300"
                : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:bg-zinc-800 hover:text-zinc-100"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">AI</span>
          </button>
        </div>
      </header>

      {/* Main IDE Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <FileExplorer
          files={vfs}
          activePath={resolvedActivePath}
          onSelectFile={handleSelectFile}
          onCreateFile={handleCreateFile}
          onDeleteFile={handleDeleteFile}
        />

        <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#1e1e1e]">
          {/* Open-File Tabs */}
          <div
            role="tablist"
            aria-label="Open files"
            className="flex h-10 shrink-0 items-end overflow-x-auto border-b border-zinc-800 bg-zinc-950"
          >
            {validOpenTabs.map((path) => {
              const isActive = path === resolvedActivePath;
              return (
                <div
                  key={path}
                  role="tab"
                  aria-selected={isActive}
                  className={`group flex h-full shrink-0 items-center gap-1.5 border-r border-zinc-800/80 px-3 text-xs transition-colors ${
                    isActive
                      ? "border-t-2 border-t-blue-500 bg-[#1e1e1e] text-zinc-100"
                      : "border-t-2 border-t-transparent bg-zinc-950 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActivePath(path);
                      setPendingDiff(null);
                    }}
                    className="max-w-44 truncate font-mono"
                    title={path}
                  >
                    {path}
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      handleCloseTab(path);
                    }}
                    aria-label={`Close ${path}`}
                    className="rounded p-0.5 text-zinc-500 transition-colors hover:bg-zinc-700/70 hover:text-zinc-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>

          {/* Code Editor or Diff Preview */}
          <div className="relative min-h-0 flex-1">
            {!hydrated ? (
              <div className="flex h-full items-center justify-center bg-[#1e1e1e] text-xs text-zinc-500">
                Restoring workspace…
              </div>
            ) : pendingDiff && pendingDiffFile ? (
              <DiffPreview
                path={pendingDiff.path}
                original={pendingDiff.original}
                modified={pendingDiff.modified}
                language={pendingDiffFile.language}
                isRunning={isRunning}
                fromErrorFix={pendingDiff.fromErrorFix}
                onAcceptApply={handleAcceptApplyDiff}
                onAcceptApplyAndRerun={handleAcceptApplyAndRerun}
                onReject={handleRejectDiff}
              />
            ) : activeFile ? (
              <CodeEditor file={activeFile} onChange={updateFileContent} />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 bg-[#1e1e1e] px-6 text-center text-sm text-zinc-500">
                <Code2 className="h-8 w-8 text-zinc-700" />
                <p>Select or create a file in the Explorer to start editing.</p>
              </div>
            )}
          </div>

          {/* Collapsible Console Panel */}
          <ConsolePanel
            open={consoleOpen}
            onToggleOpen={() => setConsoleOpen((prev) => !prev)}
            activeTab={consoleTab}
            onTabChange={setConsoleTab}
            isRunning={isRunning}
            runResult={runResult}
            runError={runError}
            runFilePath={runFilePath}
            onClearOutput={handleClearOutput}
            stdin={stdin}
            onStdinChange={setStdin}
            previewSrcDoc={previewSrcDoc}
            previewSourcePath={previewSourcePath}
            onRefreshPreview={handleRefreshPreview}
            errorActionSlot={fixErrorSlot ?? defaultFixErrorButton}
          />
        </main>

        {assistantSlot ?? (
          <AiAssistantPanel
            open={aiOpen}
            onClose={() => setAiOpen(false)}
            activeFile={activeFile}
            onReviewDiff={handleReviewDiff}
            latestRun={{
              result: runResult,
              error: runError,
              filePath: runFilePath,
            }}
            fixAttemptCount={fixAttemptCount}
            fixRequest={fixRequest}
            onRequestFixError={handleRequestFixError}
          />
        )}
      </div>
    </div>
  );
}
