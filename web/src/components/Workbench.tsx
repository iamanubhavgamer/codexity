"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Play,
  RotateCcw,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { FileExplorer } from "@/components/FileExplorer";
import {
  detectLanguage,
  type VfsPath,
} from "@/types/vfs";
import { DEFAULT_ACTIVE_FILE, STARTER_PROJECT } from "@/lib/starter-project";
import { useVfs, type VfsMutationResult } from "@/lib/vfs/useVfs";

const CodeEditor = dynamic(() => import("@/components/CodeEditor"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-[#1e1e1e] text-xs text-zinc-500">
      Initializing editor…
    </div>
  ),
});

interface ConsoleEntry {
  id: number;
  level: "info" | "output" | "warn" | "error";
  timestamp: string;
  message: string;
}

const INITIAL_OPEN_TABS: VfsPath[] = Object.keys(STARTER_PROJECT).sort((a, b) =>
  a.localeCompare(b)
);

function formatTime(): string {
  return new Date().toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function Workbench() {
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
  const [logs, setLogs] = useState<ConsoleEntry[]>([
    {
      id: 1,
      level: "info",
      timestamp: "--:--:--",
      message: "Codexity v0.1 ready. Workspace persists under localStorage key \"codexity_vfs_v1\".",
    },
  ]);

  const nextLogIdRef = useRef(2);
  const consoleEndRef = useRef<HTMLDivElement>(null);

  const appendLog = useCallback(
    (level: ConsoleEntry["level"], message: string) => {
      const id = nextLogIdRef.current++;
      setLogs((prev) => [
        ...prev,
        { id, level, timestamp: formatTime(), message },
      ]);
    },
    []
  );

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

  useEffect(() => {
    if (consoleOpen) {
      consoleEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs, consoleOpen]);

  const handleSelectFile = useCallback((path: VfsPath) => {
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setActivePath(path);
  }, []);

  const handleCreateFile = useCallback(
    (rawPath: string): VfsMutationResult => {
      const result = createFile(rawPath);
      if (result.ok) {
        setOpenTabs((prev) =>
          prev.includes(result.path) ? prev : [...prev, result.path]
        );
        setActivePath(result.path);
        appendLog(
          "info",
          `Created ${result.path} (${detectLanguage(result.path)})`
        );
      }
      return result;
    },
    [createFile, appendLog]
  );

  const handleDeleteFile = useCallback(
    (path: VfsPath) => {
      const result = deleteFile(path);
      if (!result.ok) {
        appendLog("error", result.error);
        return;
      }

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
      appendLog("warn", `Deleted ${path}`);
    },
    [deleteFile, appendLog]
  );

  const handleCloseTab = useCallback(
    (path: VfsPath) => {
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
    []
  );

  const handleRunCode = useCallback(() => {
    setConsoleOpen(true);
    if (!activeFile) {
      appendLog("warn", "No active file selected to run.");
      return;
    }

    const language = detectLanguage(activeFile.path);
    appendLog(
      "output",
      `[run] ${activeFile.path} (${language}) — placeholder execution in Codexity v0.1. Runtime routing (WebContainers / Pyodide / Judge) is scheduled next per ARCHITECTURE.md §4.`
    );
  }, [activeFile, appendLog]);

  const handleResetWorkspace = useCallback(() => {
    resetVfs();
    setOpenTabs(INITIAL_OPEN_TABS);
    setActivePath(DEFAULT_ACTIVE_FILE);
    setConsoleOpen(true);
    appendLog("warn", "Workspace reset to starter project.");
  }, [resetVfs, appendLog]);

  const handleClearConsole = useCallback(() => {
    setLogs([]);
  }, []);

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
            {resolvedActivePath ?? "No file open"}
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
            onClick={handleRunCode}
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-500"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            Run Code
          </button>

          <button
            type="button"
            onClick={handleResetWorkspace}
            className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-600 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset Workspace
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
                    onClick={() => setActivePath(path)}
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

          {/* Code Editor */}
          <div className="relative min-h-0 flex-1">
            {!hydrated ? (
              <div className="flex h-full items-center justify-center bg-[#1e1e1e] text-xs text-zinc-500">
                Restoring workspace…
              </div>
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
          <section
            aria-label="Console"
            className={`flex shrink-0 flex-col border-t border-zinc-800 bg-zinc-950 transition-[height] duration-150 ${
              consoleOpen ? "h-48" : "h-9"
            }`}
          >
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-zinc-800/80 px-3">
              <button
                type="button"
                onClick={() => setConsoleOpen((prev) => !prev)}
                className="flex items-center gap-2 text-xs font-medium text-zinc-300 transition-colors hover:text-zinc-100"
                aria-expanded={consoleOpen}
              >
                <Terminal className="h-3.5 w-3.5 text-zinc-400" />
                <span>Console</span>
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                  {logs.length}
                </span>
              </button>

              <div className="flex items-center gap-1">
                {consoleOpen && (
                  <button
                    type="button"
                    onClick={handleClearConsole}
                    title="Clear Console"
                    aria-label="Clear console"
                    className="rounded p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setConsoleOpen((prev) => !prev)}
                  title={consoleOpen ? "Collapse Console" : "Expand Console"}
                  aria-label={consoleOpen ? "Collapse console" : "Expand console"}
                  className="rounded p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
                >
                  {consoleOpen ? (
                    <ChevronDown className="h-4 w-4" />
                  ) : (
                    <ChevronUp className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            {consoleOpen && (
              <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2 font-mono text-xs">
                {logs.length === 0 ? (
                  <p className="text-zinc-600">Console output cleared.</p>
                ) : (
                  <ul className="space-y-1">
                    {logs.map((entry) => {
                      const colorClass =
                        entry.level === "error"
                          ? "text-rose-400"
                          : entry.level === "warn"
                            ? "text-amber-300"
                            : entry.level === "output"
                              ? "text-emerald-300"
                              : "text-zinc-400";
                      return (
                        <li
                          key={entry.id}
                          className="flex items-start gap-2.5 leading-relaxed"
                        >
                          <span className="shrink-0 text-zinc-600">
                            {entry.timestamp}
                          </span>
                          <span className={`whitespace-pre-wrap break-words ${colorClass}`}>
                            {entry.message}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <div ref={consoleEndRef} />
              </div>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}
