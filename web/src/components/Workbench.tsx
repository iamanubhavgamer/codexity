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
  ChevronDown,
  Cloud,
  Code2,
  Cpu,
  Layers,
  Loader2,
  Network,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Wrench,
  Settings,
  X,
  Eye,
  Undo2,
} from "lucide-react";
import {
  AiAssistantPanel,
  MAX_FIX_ATTEMPTS,
  type FixRequest,
} from "@/components/AiAssistantPanel";
import { ConsolePanel, type ConsoleTab } from "@/components/ConsolePanel";
import { FileExplorer } from "@/components/FileExplorer";
import { JudgePanel } from "@/components/JudgePanel";
import { SettingsModal } from "@/components/SettingsModal";
import {
  EMPTY_AI_SETTINGS,
  loadAiSettings,
  saveAiSettings,
  type CodexityAiSettings,
} from "@/lib/byok";
import type { ProvidersResponse } from "@/lib/model-router";
import type { ProposedFileChange } from "@/lib/ai-response";
import {
  RUN_LIMITS,
  getCompilerId,
  getExecutionMode,
  type RunFilePayload,
  type RunResponse,
} from "@/lib/compilers";
import { buildHtmlPreview, findPreviewHtmlEntry } from "@/lib/html-preview";
import LivePreviewPane from "@/components/LivePreviewPane";
import SelfHealPanel from "@/components/SelfHealPanel";
import {
  SELF_HEAL_MAX_ATTEMPTS,
  clearSelfHealTraces,
  exportSelfHealTracesJsonl,
  loadSelfHealTraces,
  runSelfHealLoop,
  verifyHtmlPreviewInShadowIframe,
  type SelfHealSessionState,
  type SelfHealVerifyResult,
} from "@/lib/self-heal";
import { runPyodideJudge } from "@/lib/judge-runner";
import { runPythonInBrowser, stopPythonRunner } from "@/lib/pyodide-runner";
import {
  DEFAULT_ACTIVE_FILE,
  STARTER_PROJECT,
  WORKSPACE_TEMPLATES,
  type WorkspaceTemplateId,
} from "@/lib/starter-project";
import { measureBytes } from "@/lib/vfs/storage";
import { useVfs, type VfsMutationResult } from "@/lib/vfs/useVfs";
import {
  startWebContainerProject,
  stopWebContainerProcess,
  syncFileToWebContainer,
} from "@/lib/webcontainer";
import {
  loadTestCasesForFile,
  saveTestCasesForFile,
  type JudgeSummary,
  type TestCase,
  type TestCaseResult,
} from "@/types/judge";
import {
  detectLanguage,
  languageFromPath,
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

const DiagramPanel = dynamic(() => import("@/components/DiagramPanel"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-[#16161a] text-xs text-zinc-500">
      Loading diagram view…
    </div>
  ),
});

type PythonRuntimeMode = "pyodide" | "cloud";
type CenterView = "code" | "diagram";

interface PendingDiffItem {
  path: VfsPath;
  original: string;
  modified: string;
  isNewFile: boolean;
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

const WEBCONTAINER_PROJECT_EXTS = new Set([
  "js",
  "jsx",
  "ts",
  "tsx",
  "mjs",
  "cjs",
  "json",
  "css",
  "html",
  "htm",
]);

function getDirName(path: VfsPath): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

function isWebContainerProjectFile(path: VfsPath): boolean {
  const dot = path.lastIndexOf(".");
  if (dot === -1) return false;
  const ext = path.slice(dot + 1).toLowerCase();
  return WEBCONTAINER_PROJECT_EXTS.has(ext);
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
    upsertFile,
    applyFiles,
    replaceVfs,
    resetVfs,
  } = useVfs();

  const [openTabs, setOpenTabs] = useState<VfsPath[]>(INITIAL_OPEN_TABS);
  const [activePath, setActivePath] = useState<VfsPath | null>(
    DEFAULT_ACTIVE_FILE
  );
  const [consoleOpen, setConsoleOpen] = useState(true);
  const [consoleTab, setConsoleTab] = useState<ConsoleTab>("output");
  const [stdin, setStdin] = useState("");
  const [pythonMode, setPythonMode] = useState<PythonRuntimeMode>("pyodide");
  const [isRunning, setIsRunning] = useState(false);
  const [activeRuntime, setActiveRuntime] = useState<
    "pyodide" | "webcontainer" | "cloud" | null
  >(null);
  const [isServerRunning, setIsServerRunning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [streamLog, setStreamLog] = useState("");
  const [runResult, setRunResult] = useState<RunResponse | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [runFilePath, setRunFilePath] = useState<string | null>(null);
  const [previewSrcDoc, setPreviewSrcDoc] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewSourcePath, setPreviewSourcePath] = useState<VfsPath | null>(
    null
  );
  const [aiOpen, setAiOpen] = useState(true);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [providersInfo, setProvidersInfo] = useState<ProvidersResponse | null>(
    null
  );
  const [aiSettings, setAiSettings] =
    useState<CodexityAiSettings>(EMPTY_AI_SETTINGS);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/providers")
      .then((res) => (res.ok ? (res.json() as Promise<ProvidersResponse>) : null))
      .then((info) => {
        if (cancelled || !info) return;
        setProvidersInfo(info);
        const saved = loadAiSettings();
        const savedProvider =
          saved?.provider && !(info.isVercel && saved.provider === "ollama")
            ? saved.provider
            : info.defaultProvider;
        const modelsForProvider = info.modelsByProvider[savedProvider] ?? [];
        const savedModel =
          saved?.model &&
          (modelsForProvider.length === 0 ||
            modelsForProvider.includes(saved.model))
            ? saved.model
            : modelsForProvider[0] ?? EMPTY_AI_SETTINGS.model;

        setAiSettings({
          provider: savedProvider,
          model: savedModel,
          groqApiKey: saved?.groqApiKey ?? "",
          openrouterApiKey: saved?.openrouterApiKey ?? "",
        });
      })
      .catch(() => {
        const saved = loadAiSettings();
        if (!cancelled && saved) {
          setAiSettings((prev) => ({ ...prev, ...saved }));
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleSaveAiSettings = useCallback((next: CodexityAiSettings) => {
    setAiSettings(next);
    saveAiSettings(next);
  }, []);  const [centerView, setCenterView] = useState<CenterView>("code");
  const [diagramSource, setDiagramSource] = useState("");
  const [diffQueue, setDiffQueue] = useState<PendingDiffItem[]>([]);
  const [diffIndex, setDiffIndex] = useState(0);
  const [livePreviewOpen, setLivePreviewOpen] = useState(false);
  const [previewAutoRefresh, setPreviewAutoRefresh] = useState(true);
  const [lastAppliedBatch, setLastAppliedBatch] = useState<{
    label: string;
    snapshots: Array<{
      path: VfsPath;
      existed: boolean;
      previousContent: string;
    }>;
  } | null>(null);
  const [selfHealSession, setSelfHealSession] =
    useState<SelfHealSessionState | null>(null);
  const [previewError, setPreviewError] = useState<{
    path: VfsPath;
    message: string;
  } | null>(null);
  const [traceCount, setTraceCount] = useState(0);
  const selfHealAbortRef = useRef<AbortController | null>(null);
  const previewSourcePathRef = useRef<VfsPath | null>(null);

  useEffect(() => {
    setTraceCount(loadSelfHealTraces().length);
  }, []);

  useEffect(() => {
    previewSourcePathRef.current = previewSourcePath;
  }, [previewSourcePath]);

  useEffect(() => {
    return () => {
      selfHealAbortRef.current?.abort();
    };
  }, []);
  const [fixAttemptCount, setFixAttemptCount] = useState(0);
  const [lastRunWasVerification, setLastRunWasVerification] = useState(false);
  const [fixRequest, setFixRequest] = useState<FixRequest | null>(null);
  const [templatesMenuOpen, setTemplatesMenuOpen] = useState(false);
  const [testCasesByFile, setTestCasesByFile] = useState<
    Record<string, TestCase[]>
  >({});
  const [judgeSummaryByFile, setJudgeSummaryByFile] = useState<
    Record<string, JudgeSummary>
  >({});
  const [isJudging, setIsJudging] = useState(false);
  const [judgeProgress, setJudgeProgress] = useState<string | null>(null);
  const [judgeError, setJudgeError] = useState<string | null>(null);

  const runningRef = useRef(false);
  const nextFixIdRef = useRef(1);
  const streamLogRef = useRef("");
  const templateMenuRef = useRef<HTMLDivElement>(null);

  const hasPackageJson = Boolean(vfs["package.json"]);

  // Close templates dropdown on outside click.
  useEffect(() => {
    if (!templatesMenuOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (
        templateMenuRef.current &&
        !templateMenuRef.current.contains(event.target as Node)
      ) {
        setTemplatesMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", handleClickOutside);
    return () => window.removeEventListener("mousedown", handleClickOutside);
  }, [templatesMenuOpen]);

  // Derive visible tabs & active file strictly from existing VFS entries.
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
  const activeMonacoLang = activeFile ? detectLanguage(activeFile.path) : null;
  const activeTestCases = useMemo(
    () => (resolvedActivePath ? (testCasesByFile[resolvedActivePath] ?? []) : []),
    [resolvedActivePath, testCasesByFile]
  );
  const activeJudgeSummary = resolvedActivePath
    ? (judgeSummaryByFile[resolvedActivePath] ?? null)
    : null;

  // Hydrate persisted test cases for the active file after mount (SSR-safe).
  useEffect(() => {
    if (!hydrated || !resolvedActivePath) return;
    if (resolvedActivePath in testCasesByFile) return;

    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const loaded = loadTestCasesForFile(resolvedActivePath);
      setTestCasesByFile((prev) =>
        resolvedActivePath in prev
          ? prev
          : { ...prev, [resolvedActivePath]: loaded }
      );
    });
    return () => {
      cancelled = true;
    };
  }, [hydrated, resolvedActivePath, testCasesByFile]);

  const handleTestCasesChange = useCallback(
    (next: TestCase[]) => {
      if (!resolvedActivePath) return;
      setTestCasesByFile((prev) => ({ ...prev, [resolvedActivePath]: next }));
      saveTestCasesForFile(resolvedActivePath, next);
    },
    [resolvedActivePath]
  );

  const handleRunAllTests = useCallback(async () => {
    if (!activeFile || isJudging || activeTestCases.length === 0) return;
    const monacoLang = detectLanguage(activeFile.path);
    const usePyodide = monacoLang === "python" && pythonMode === "pyodide";

    if (!usePyodide && !getCompilerId(monacoLang)) {
      setJudgeError(
        `Judge execution is not supported for "${activeFile.path}" (${monacoLang}). Supported: python, cpp, c, java, rust, go, typescript, javascript, sql, shell.`
      );
      return;
    }

    setIsJudging(true);
    setJudgeError(null);
    setJudgeProgress(
      usePyodide ? `Running 0/${activeTestCases.length}…` : "Submitting to judge…"
    );

    try {
      let summary: JudgeSummary;
      if (usePyodide) {
        summary = await runPyodideJudge({
          code: activeFile.content,
          entryPath: activeFile.path,
          files: vfs,
          tests: activeTestCases,
          timeLimitSec: 2,
          onProgress: (completed, total, currentName) => {
            setJudgeProgress(
              completed < total
                ? `Test ${completed + 1}/${total}: ${currentName}`
                : "Done"
            );
          },
        });
      } else {
        const response = await fetch("/api/judge", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            language: monacoLang,
            code: activeFile.content,
            tests: activeTestCases,
            timeLimitSec: 5,
          }),
        });

        const data = (await response.json()) as Partial<JudgeSummary> & {
          error?: string;
        };

        if (!response.ok) {
          setJudgeError(
            typeof data.error === "string"
              ? data.error
              : `Judge request failed with HTTP ${response.status}.`
          );
          return;
        }

        summary = {
          passed: typeof data.passed === "number" ? data.passed : 0,
          total: typeof data.total === "number" ? data.total : activeTestCases.length,
          overallVerdict:
            typeof data.overallVerdict === "string" ? data.overallVerdict : "ERR",
          maxTimeSec: typeof data.maxTimeSec === "number" ? data.maxTimeSec : 0,
          results: Array.isArray(data.results) ? data.results : [],
          runtime: "cloud",
        };
      }

      setJudgeSummaryByFile((prev) => ({
        ...prev,
        [activeFile.path]: summary,
      }));
      if (summary.passed === summary.total && summary.total > 0) {
        setFixAttemptCount(0);
        setLastRunWasVerification(false);
      }
    } catch {
      setJudgeError("Unexpected error while running judge test suite.");
    } finally {
      setIsJudging(false);
      setJudgeProgress(null);
    }
  }, [activeFile, isJudging, activeTestCases, pythonMode, vfs]);

  const handleFixFailingTest = useCallback(
    (tc: TestCase, result: TestCaseResult) => {
      if (!activeFile) return;
      if (fixAttemptCount >= MAX_FIX_ATTEMPTS) return;

      const nextAttempt = fixAttemptCount + 1;
      setFixAttemptCount(nextAttempt);
      setAiOpen(true);

      const diagnosticParts = [
        `Test case "${tc.name}" failed with verdict ${result.verdict}.`,
        `Input (stdin):\n${tc.input || "(empty)"}`,
        `Expected output:\n${result.expectedOutput || "(empty)"}`,
        `Actual output:\n${result.actualOutput || "(empty)"}`,
      ];
      if (result.error.trim()) {
        diagnosticParts.push(`Error / stderr:\n${result.error.trim()}`);
      }

      setFixRequest({
        id: nextFixIdRef.current++,
        file: activeFile,
        retryCount: nextAttempt,
        errorContext: {
          stderr: diagnosticParts.join("\n\n"),
          stdout: result.actualOutput,
          exitCode: result.verdict === "RE" || result.verdict === "CE" ? 1 : null,
          status: result.verdict,
        },
      });
    },
    [activeFile, fixAttemptCount]
  );

  const judgeStatus: "idle" | "running" | "pass" | "fail" = isJudging
    ? "running"
    : !activeJudgeSummary || activeJudgeSummary.total === 0
      ? "idle"
      : activeJudgeSummary.passed === activeJudgeSummary.total
        ? "pass"
        : "fail";

  const judgeRuntimeLabel =
    activeMonacoLang === "python" && pythonMode === "pyodide"
      ? "Browser · Pyodide (2s/case)"
      : "Cloud · OnlineCompiler";
  const shouldRunAsWebContainerProject =
    hasPackageJson &&
    (!activeFile || isWebContainerProjectFile(activeFile.path));

  const appendStreamLog = useCallback((chunk: string) => {
    streamLogRef.current += chunk;
    // Cap in-memory terminal scrollback to avoid unbounded growth.
    if (streamLogRef.current.length > 64_000) {
      streamLogRef.current = streamLogRef.current.slice(-48_000);
    }
    setStreamLog(streamLogRef.current);
  }, []);

  const clearStreamLog = useCallback(() => {
    streamLogRef.current = "";
    setStreamLog("");
  }, []);

  const handleStopExecution = useCallback(() => {
    if (activeRuntime === "pyodide") {
      stopPythonRunner();
      setStatusMessage("Python worker terminated.");
    } else if (activeRuntime === "webcontainer" || isServerRunning) {
      stopWebContainerProcess();
      setIsServerRunning(false);
      setStatusMessage("WebContainer process stopped.");
      appendStreamLog("\n[stopped] Process terminated by user.\n");
    }
    runningRef.current = false;
    setIsRunning(false);
    setActiveRuntime(null);
  }, [activeRuntime, isServerRunning, appendStreamLog]);

  const handleEditorChange = useCallback(
    (path: VfsPath, content: string) => {
      updateFileContent(path, content);
      if (isServerRunning) {
        void syncFileToWebContainer(path, content).catch(() => {
          // Non-fatal; file remains saved in local VFS.
        });
      }
    },
    [updateFileContent, isServerRunning]
  );

  const handleSelectFile = useCallback((path: VfsPath) => {
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setActivePath(path);
    setCenterView("code");
    setDiffQueue([]);
    setDiffIndex(0);
  }, []);

  const handleCreateFile = useCallback(
    (rawPath: string): VfsMutationResult => {
      const result = createFile(rawPath);
      if (result.ok) {
        setOpenTabs((prev) =>
          prev.includes(result.path) ? prev : [...prev, result.path]
        );
        setActivePath(result.path);
        setCenterView("code");
        setDiffQueue([]);
        setDiffIndex(0);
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

      setDiffQueue((prev) => {
        const next = prev.filter((item) => item.path !== path);
        setDiffIndex((currIdx) => Math.min(currIdx, Math.max(0, next.length - 1)));
        return next;
      });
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
    setDiffQueue((prev) => {
      const next = prev.filter((item) => item.path !== path);
      setDiffIndex((currIdx) => Math.min(currIdx, Math.max(0, next.length - 1)));
      return next;
    });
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

  const htmlPaths = useMemo(
    () =>
      Object.keys(vfs)
        .filter((filePath) => /\.html?$/i.test(filePath))
        .sort((a, b) => a.localeCompare(b)),
    [vfs]
  );

  const handleRefreshPreview = useCallback(() => {
    const target = findPreviewHtmlEntry(
      vfs,
      previewSourcePath ?? activeFile?.path ?? null
    );
    if (!target) return;
    setPreviewError(null);
    setPreviewUrl(null);
    setPreviewSourcePath(target);
    setPreviewSrcDoc(buildHtmlPreview(target, vfs));
  }, [previewSourcePath, activeFile, vfs]);

  const handleSelectPreviewEntry = useCallback(
    (entryPath: VfsPath) => {
      if (!vfs[entryPath]) return;
      setPreviewUrl(null);
      setPreviewSourcePath(entryPath);
      setPreviewSrcDoc(buildHtmlPreview(entryPath, vfs));
    },
    [vfs]
  );

  const handleToggleLivePreview = useCallback(() => {
    setLivePreviewOpen((prev) => {
      const next = !prev;
      if (next && !previewUrl) {
        const target = findPreviewHtmlEntry(
          vfs,
          previewSourcePath ?? activeFile?.path ?? null
        );
        if (target) {
          setPreviewSourcePath(target);
          setPreviewSrcDoc(buildHtmlPreview(target, vfs));
        }
      }
      return next;
    });
  }, [previewUrl, vfs, previewSourcePath, activeFile]);

  // Debounced auto-refresh for Live Web Preview when editing HTML/CSS/JS files.
  useEffect(() => {
    if (!livePreviewOpen || !previewAutoRefresh || previewUrl) return;
    const target = findPreviewHtmlEntry(
      vfs,
      previewSourcePath ?? activeFile?.path ?? null
    );
    if (!target) {
      setPreviewSrcDoc(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setPreviewError(null);
      setPreviewSourcePath(target);
      setPreviewSrcDoc(buildHtmlPreview(target, vfs));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [livePreviewOpen, previewAutoRefresh, previewUrl, vfs, previewSourcePath, activeFile]);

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
      const isVerification = Boolean(options?.isVerification);
      const projectHasPackageJson = Boolean(vfsSnapshot["package.json"]);

      // 1) WebContainer project execution when package.json exists for JS/TS/React/HTML/CSS files.
      if (
        projectHasPackageJson &&
        isWebContainerProjectFile(targetFile.path)
      ) {
        runningRef.current = true;
        setIsRunning(true);
        setActiveRuntime("webcontainer");
        setConsoleTab("output");
        setRunFilePath(targetFile.path);
        setRunResult(null);
        setRunError(null);
        setPreviewUrl(null);
        setPreviewSrcDoc(null);
        clearStreamLog();
        setLastRunWasVerification(isVerification);

        let didStartServer = false;
        try {
          const wcResult = await startWebContainerProject(vfsSnapshot, {
            entryPath: targetFile.path,
            onLog: appendStreamLog,
            onStatus: (msg) => setStatusMessage(msg),
            onServerReady: (url) => {
              setPreviewUrl(url);
              setPreviewSourcePath("WebContainer");
              setIsServerRunning(true);
              setConsoleTab("preview");
            },
          });

          if (wcResult.startedServer) {
            didStartServer = true;
            setIsServerRunning(true);
            setRunResult({
              output: "",
              error: "",
              status: "server running",
              exitCode: 0,
              time: null,
              memory: null,
            });
            setFixAttemptCount(0);
            setLastRunWasVerification(false);
          } else {
            const exitCode = wcResult.exitCode ?? 1;
            setRunResult({
              output: exitCode === 0 ? streamLogRef.current : "",
              error: exitCode !== 0 ? streamLogRef.current : "",
              status: exitCode === 0 ? "success" : "error",
              exitCode,
              time: null,
              memory: null,
            });
            if (exitCode === 0) {
              setFixAttemptCount(0);
              setLastRunWasVerification(false);
            }
          }
        } catch (err) {
          const message =
            err instanceof Error
              ? err.message
              : "Failed to run project in WebContainer.";
          appendStreamLog(`\n[error] ${message}\n`);
          setRunError(message);
          setStatusMessage(null);
        } finally {
          runningRef.current = false;
          setIsRunning(false);
          if (!didStartServer) {
            setActiveRuntime(null);
          }
        }
        return;
      }

      // 2) Python execution: Browser (Pyodide Worker) default vs. Cloud (OnlineCompiler).
      if (monacoLang === "python" && pythonMode === "pyodide") {
        runningRef.current = true;
        setIsRunning(true);
        setActiveRuntime("pyodide");
        setConsoleTab("output");
        setRunFilePath(targetFile.path);
        setRunResult(null);
        setRunError(null);
        clearStreamLog();
        setStatusMessage("Running Python in browser (Pyodide)…");
        setLastRunWasVerification(isVerification);

        try {
          const result = await runPythonInBrowser({
            code: targetFile.content,
            entryPath: targetFile.path,
            files: vfsSnapshot,
            stdin,
            onStatus: (msg) => setStatusMessage(msg),
          });
          setRunResult(result);
          if (result.exitCode === 0) {
            setFixAttemptCount(0);
            setLastRunWasVerification(false);
          }
        } catch {
          setRunError("Unexpected error in Pyodide worker.");
        } finally {
          runningRef.current = false;
          setIsRunning(false);
          setActiveRuntime(null);
          setStatusMessage(null);
        }
        return;
      }

      const mode = getExecutionMode(monacoLang);

      // 3) Static HTML Live Preview (no package.json).
      if (mode === "html-preview") {
        setPreviewUrl(null);
        setPreviewSourcePath(targetFile.path);
        setPreviewSrcDoc(buildHtmlPreview(targetFile.path, vfsSnapshot));
        setLivePreviewOpen(true);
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
          `Execution is not supported for "${targetFile.path}" (${monacoLang}). Supported: python, cpp, c, java, rust, go, typescript, javascript, sql, shell, html (Live Preview), or a WebContainer project with package.json.`
        );
        return;
      }

      // 4) Cloud execution via OnlineCompiler.io (C, C++, Java, Rust, Go, SQL, Bash, Cloud Python, standalone JS/TS).
      runningRef.current = true;
      setIsRunning(true);
      setActiveRuntime("cloud");
      setConsoleTab("output");
      setRunFilePath(targetFile.path);
      setRunResult(null);
      setRunError(null);
      clearStreamLog();
      setStatusMessage("Running via OnlineCompiler.io…");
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
          setFixAttemptCount(0);
          setLastRunWasVerification(false);
        }
      } catch {
        setRunError("Network error while calling /api/run.");
      } finally {
        runningRef.current = false;
        setIsRunning(false);
        setActiveRuntime(null);
        setStatusMessage(null);
      }
    },
    [stdin, pythonMode, appendStreamLog, clearStreamLog]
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

  const applyTemplate = useCallback(
    (templateId: WorkspaceTemplateId) => {
      stopPythonRunner();
      stopWebContainerProcess();
      const template = WORKSPACE_TEMPLATES[templateId];
      replaceVfs(template.files);
      const sortedTabs = Object.keys(template.files).sort((a, b) =>
        a.localeCompare(b)
      );
      setOpenTabs(sortedTabs);
      setActivePath(template.activeFile);
      setCenterView("code");
      setDiagramSource("");
      setDiffQueue([]);
      setDiffIndex(0);
      setRunResult(null);
      setRunError(null);
      setRunFilePath(null);
      setPreviewSrcDoc(null);
      setPreviewUrl(null);
      setPreviewSourcePath(null);
      setIsRunning(false);
      setIsServerRunning(false);
      setActiveRuntime(null);
      setStatusMessage(null);
      clearStreamLog();
      setFixAttemptCount(0);
      setLastRunWasVerification(false);
      setConsoleTab("output");
      setConsoleOpen(true);
      setTemplatesMenuOpen(false);
    },
    [replaceVfs, clearStreamLog]
  );

  const handleResetWorkspace = useCallback(() => {
    stopPythonRunner();
    stopWebContainerProcess();
    resetVfs();
    setOpenTabs(INITIAL_OPEN_TABS);
    setActivePath(DEFAULT_ACTIVE_FILE);
    setCenterView("code");
    setDiagramSource("");
    setDiffQueue([]);
    setDiffIndex(0);
    setRunResult(null);
    setRunError(null);
    setRunFilePath(null);
    setPreviewSrcDoc(null);
    setPreviewUrl(null);
    setPreviewSourcePath(null);
    setIsRunning(false);
    setIsServerRunning(false);
    setActiveRuntime(null);
    setStatusMessage(null);
    clearStreamLog();
    setFixAttemptCount(0);
    setLastRunWasVerification(false);
    setConsoleTab("output");
    setConsoleOpen(true);
  }, [resetVfs, clearStreamLog]);

  const handleClearOutput = useCallback(() => {
    setRunResult(null);
    setRunError(null);
    setRunFilePath(null);
    setStatusMessage(null);
    clearStreamLog();
    setLastRunWasVerification(false);
  }, [clearStreamLog]);

  const activeDiff = diffQueue[diffIndex] ?? null;

  const handleOpenDiagram = useCallback((mermaidCode: string) => {
    setDiagramSource(mermaidCode);
    setCenterView("diagram");
  }, []);

  const handleReviewDiff = useCallback(
    (path: string, modifiedCode: string, fromErrorFix?: boolean) => {
      const existing = vfs[path];
      setCenterView("code");
      setDiffQueue([
        {
          path,
          original: existing?.content ?? "",
          modified: modifiedCode,
          isNewFile: !existing,
          fromErrorFix,
        },
      ]);
      setDiffIndex(0);
    },
    [vfs]
  );

  const handleReviewProposedFiles = useCallback(
    (files: ProposedFileChange[], startIndex = 0) => {
      if (files.length === 0) return;
      const queue: PendingDiffItem[] = files.map((file) => {
        const existing = vfs[file.path];
        return {
          path: file.path,
          original: existing?.content ?? "",
          modified: file.content,
          isNewFile: !existing,
          fromErrorFix: false,
        };
      });
      setCenterView("code");
      setDiffQueue(queue);
      setDiffIndex(Math.min(Math.max(0, startIndex), queue.length - 1));
    },
    [vfs]
  );

  const handleRejectDiff = useCallback(() => {
    setDiffQueue((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.filter((_, idx) => idx !== diffIndex);
      setDiffIndex((curr) => Math.min(curr, Math.max(0, next.length - 1)));
      return next;
    });
  }, [diffIndex]);

  const handleRejectAllDiffs = useCallback(() => {
    setDiffQueue([]);
    setDiffIndex(0);
  }, []);

  const handleAcceptApplyDiff = useCallback(() => {
    if (!activeDiff) return;
    const { path, modified } = activeDiff;
    const previous = vfs[path];
    const result = upsertFile(path, modified);
    if (!result.ok) {
      setConsoleOpen(true);
      setConsoleTab("output");
      setRunError(result.error);
      return;
    }

    setLastAppliedBatch({
      label: result.path,
      snapshots: [
        {
          path: result.path,
          existed: Boolean(previous),
          previousContent: previous?.content ?? "",
        },
      ],
    });

    if (isServerRunning) {
      void syncFileToWebContainer(result.path, modified).catch(() => {});
    }

    setOpenTabs((prev) =>
      prev.includes(result.path) ? prev : [...prev, result.path]
    );
    setActivePath(result.path);

    setDiffQueue((prev) => {
      const next = prev.filter((_, idx) => idx !== diffIndex);
      setDiffIndex((curr) => Math.min(curr, Math.max(0, next.length - 1)));
      return next;
    });
  }, [activeDiff, vfs, upsertFile, isServerRunning, diffIndex]);

  const handleAcceptSelectedDiffs = useCallback(
    (selectedPaths: string[]) => {
      if (diffQueue.length === 0 || selectedPaths.length === 0) return;
      const chosenSet = new Set(selectedPaths);
      const chosenItems = diffQueue.filter((item) => chosenSet.has(item.path));
      if (chosenItems.length === 0) return;

      const preSnapshots = chosenItems.map((item) => {
        const existing = vfs[item.path];
        return {
          path: item.path,
          existed: Boolean(existing),
          previousContent: existing?.content ?? "",
        };
      });

      const { applied, errors } = applyFiles(
        chosenItems.map((item) => ({ path: item.path, content: item.modified }))
      );

      if (errors.length > 0) {
        setConsoleOpen(true);
        setConsoleTab("output");
        setRunError(errors.join("\n"));
      }

      if (applied.length > 0) {
        const appliedSet = new Set(applied);
        const appliedSnapshots = preSnapshots.filter((snap) =>
          appliedSet.has(snap.path)
        );
        setLastAppliedBatch({
          label:
            applied.length === 1 ? applied[0] : `${applied.length} files`,
          snapshots: appliedSnapshots,
        });

        if (isServerRunning) {
          for (const item of chosenItems) {
            if (appliedSet.has(item.path)) {
              void syncFileToWebContainer(item.path, item.modified).catch(
                () => {}
              );
            }
          }
        }
        setOpenTabs((prev) => {
          const next = [...prev];
          for (const path of applied) {
            if (!next.includes(path)) next.push(path);
          }
          return next;
        });
        setActivePath(applied[0]);

        // Auto-open Live Preview when an HTML entry file is part of the applied batch.
        if (applied.some((p) => /\.html?$/i.test(p)) && !previewUrl) {
          setLivePreviewOpen(true);
        }
      }

      setDiffQueue([]);
      setDiffIndex(0);
    },
    [diffQueue, vfs, applyFiles, isServerRunning, previewUrl]
  );

  const handleAcceptAllDiffs = useCallback(() => {
    handleAcceptSelectedDiffs(diffQueue.map((item) => item.path));
  }, [diffQueue, handleAcceptSelectedDiffs]);

  const handleUndoLastBatch = useCallback(() => {
    if (!lastAppliedBatch) return;
    const deletedPaths: VfsPath[] = [];

    for (const snap of lastAppliedBatch.snapshots) {
      if (snap.existed) {
        upsertFile(snap.path, snap.previousContent);
        if (isServerRunning) {
          void syncFileToWebContainer(snap.path, snap.previousContent).catch(
            () => {}
          );
        }
      } else {
        deleteFile(snap.path);
        deletedPaths.push(snap.path);
      }
    }

    if (deletedPaths.length > 0) {
      const deletedSet = new Set(deletedPaths);
      setOpenTabs((prev) => prev.filter((p) => !deletedSet.has(p)));
      setActivePath((curr) => (curr && deletedSet.has(curr) ? null : curr));
    }

    setLastAppliedBatch(null);
  }, [lastAppliedBatch, upsertFile, deleteFile, isServerRunning]);

  const handleAcceptApplyAndRerun = useCallback(() => {
    if (!activeDiff) return;
    const { path, modified, fromErrorFix } = activeDiff;
    const result = upsertFile(path, modified);
    if (!result.ok) {
      setConsoleOpen(true);
      setConsoleTab("output");
      setRunError(result.error);
      return;
    }

    const existing = vfs[result.path];
    const updatedFile: VfsFile = existing
      ? {
          ...existing,
          content: modified,
          version: existing.version + 1,
          updatedAt: Date.now(),
        }
      : {
          path: result.path,
          content: modified,
          language: languageFromPath(result.path),
          version: 1,
          updatedAt: Date.now(),
        };
    const nextSnapshot: VfsMap = { ...vfs, [result.path]: updatedFile };

    if (isServerRunning) {
      void syncFileToWebContainer(result.path, modified).catch(() => {});
    }

    setOpenTabs((prev) =>
      prev.includes(result.path) ? prev : [...prev, result.path]
    );
    setActivePath(result.path);
    setDiffQueue([]);
    setDiffIndex(0);
    void executeFile(updatedFile, nextSnapshot, {
      isVerification: Boolean(fromErrorFix),
    });
  }, [activeDiff, vfs, upsertFile, isServerRunning, executeFile]);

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
        stderr: runError ?? (runResult?.error || streamLogRef.current || ""),
        stdout: runResult?.output ?? "",
        exitCode: runResult?.exitCode ?? null,
        status: runError ? "error" : runResult?.status,
      },
    });
  }, [activeFile, runError, runResult, runFilePath, vfs, fixAttemptCount]);

  const nextFixAttempt = Math.min(fixAttemptCount + 1, MAX_FIX_ATTEMPTS);
  const canRetryFix = fixAttemptCount < MAX_FIX_ATTEMPTS;

  const isSelfHealing =
    selfHealSession?.phase === "diagnosing" ||
    selfHealSession?.phase === "verifying";

  const handlePreviewError = useCallback((message: string) => {
    const trimmed = message.trim();
    if (!trimmed || selfHealAbortRef.current) return;
    const entry = previewSourcePathRef.current ?? "index.html";
    setPreviewError((prev) =>
      prev && prev.message === trimmed && prev.path === entry
        ? prev
        : { path: entry, message: trimmed.slice(0, 2000) }
    );
  }, []);

  const handleStopSelfHeal = useCallback(() => {
    selfHealAbortRef.current?.abort();
    selfHealAbortRef.current = null;
    stopPythonRunner();
  }, []);

  const handleApplySelfHealFiles = useCallback(
    (files: ProposedFileChange[]) => {
      if (files.length === 0) return;

      const preSnapshots = files.map((item) => {
        const existing = vfs[item.path];
        return {
          path: item.path,
          existed: Boolean(existing),
          previousContent: existing?.content ?? "",
        };
      });

      const { applied, errors } = applyFiles(
        files.map((item) => ({ path: item.path, content: item.content }))
      );

      if (errors.length > 0) {
        setConsoleOpen(true);
        setConsoleTab("output");
        setRunError(errors.join("\n"));
        return;
      }

      if (applied.length > 0) {
        const appliedSet = new Set(applied);
        setLastAppliedBatch({
          label:
            applied.length === 1
              ? applied[0]
              : `${applied.length} healed files`,
          snapshots: preSnapshots.filter((snap) => appliedSet.has(snap.path)),
        });

        if (isServerRunning) {
          for (const item of files) {
            if (appliedSet.has(item.path)) {
              void syncFileToWebContainer(item.path, item.content).catch(
                () => {}
              );
            }
          }
        }

        setOpenTabs((prev) => {
          const next = [...prev];
          for (const filePath of applied) {
            if (!next.includes(filePath)) next.push(filePath);
          }
          return next;
        });
        setActivePath(applied[0]);

        const nextVfs: VfsMap = { ...vfs };
        const now = Date.now();
        for (const item of files) {
          if (!appliedSet.has(item.path)) continue;
          const existing = nextVfs[item.path];
          nextVfs[item.path] = existing
            ? {
                ...existing,
                content: item.content,
                version: existing.version + 1,
                updatedAt: now,
              }
            : {
                path: item.path,
                content: item.content,
                language: languageFromPath(item.path),
                version: 1,
                updatedAt: now,
              };
        }

        if (selfHealSession?.source === "preview") {
          setPreviewError(null);
          const target = findPreviewHtmlEntry(
            nextVfs,
            previewSourcePath ?? applied[0]
          );
          if (target) {
            setPreviewSourcePath(target);
            setPreviewSrcDoc(buildHtmlPreview(target, nextVfs));
            setLivePreviewOpen(true);
          }
        } else if (
          selfHealSession?.source === "judge" &&
          selfHealSession.verifiedJudgeSummary
        ) {
          setJudgeSummaryByFile((prev) => ({
            ...prev,
            [selfHealSession.entryPath]: selfHealSession.verifiedJudgeSummary!,
          }));
          setFixAttemptCount(0);
          setLastRunWasVerification(false);
        } else if (selfHealSession?.source === "execution") {
          setRunError(null);
          setFixAttemptCount(0);
          setLastRunWasVerification(false);
        }
      }
    },
    [
      vfs,
      applyFiles,
      isServerRunning,
      selfHealSession,
      previewSourcePath,
    ]
  );

  const startSelfHeal = useCallback(
    async (params: {
      source: "execution" | "judge" | "preview";
      targetPath: VfsPath;
      initialError: string;
      initialStdout?: string;
      initialExitCode?: number | null;
      initialStatus?: string;
      verifyCandidate: (
        patchedVfs: VfsMap,
        entryPath: VfsPath,
        signal: AbortSignal
      ) => Promise<SelfHealVerifyResult>;
    }) => {
      if (selfHealAbortRef.current || isRunning || isJudging) return;
      const controller = new AbortController();
      selfHealAbortRef.current = controller;

      try {
        const result = await runSelfHealLoop({
          source: params.source,
          entryPath: params.targetPath,
          entryLanguage: detectLanguage(params.targetPath),
          vfsSnapshot: vfs,
          initialError: params.initialError,
          initialStdout: params.initialStdout,
          initialExitCode: params.initialExitCode,
          initialStatus: params.initialStatus,
          aiConfig: {
            provider: aiSettings.provider,
            model: aiSettings.model,
            groqApiKey: aiSettings.groqApiKey,
            openrouterApiKey: aiSettings.openrouterApiKey,
          },
          maxAttempts: SELF_HEAL_MAX_ATTEMPTS,
          signal: controller.signal,
          verifyCandidate: params.verifyCandidate,
          onUpdate: (nextState) => {
            setSelfHealSession(nextState);
          },
        });
        if (result.traceSaved) {
          setTraceCount(loadSelfHealTraces().length);
        }
      } finally {
        if (selfHealAbortRef.current === controller) {
          selfHealAbortRef.current = null;
        }
      }
    },
    [vfs, isRunning, isJudging, aiSettings]
  );

  const handleStartExecutionSelfHeal = useCallback(async () => {
    if (!runError && (!runResult || runResult.exitCode === 0)) return;
    const targetFile = (runFilePath ? vfs[runFilePath] : null) ?? activeFile;
    if (!targetFile) return;

    const monacoLang = detectLanguage(targetFile.path);
    const mode = getExecutionMode(monacoLang);
    const initialError =
      runError ?? (runResult?.error || streamLogRef.current || "Execution failed.");

    await startSelfHeal({
      source: "execution",
      targetPath: targetFile.path,
      initialError,
      initialStdout: runResult?.output ?? "",
      initialExitCode: runResult?.exitCode ?? 1,
      initialStatus: runError ? "error" : runResult?.status,
      verifyCandidate: async (patchedVfs, entryPath, signal) => {
        if (mode === "html-preview") {
          return verifyHtmlPreviewInShadowIframe(patchedVfs, entryPath, signal);
        }
        const patchedFile = patchedVfs[entryPath];
        if (!patchedFile) {
          return {
            passed: false,
            summary: `Missing file "${entryPath}" in patched workspace.`,
          };
        }
        if (monacoLang === "python" && pythonMode === "pyodide") {
          const res = await runPythonInBrowser({
            code: patchedFile.content,
            entryPath,
            files: patchedVfs,
            stdin,
          });
          const passed = res.exitCode === 0;
          return {
            passed,
            summary: passed
              ? "Pyodide exited cleanly (exit code 0)."
              : `Pyodide failed (exit code ${res.exitCode ?? "?"}).`,
            errorDetails: passed ? undefined : res.error || res.output,
            stdout: res.output,
            exitCode: res.exitCode,
            status: res.status,
          };
        }

        const helperFiles = collectHelperFiles(
          entryPath,
          patchedFile.content,
          patchedVfs
        );
        const response = await fetch("/api/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal,
          body: JSON.stringify({
            language: monacoLang,
            code: patchedFile.content,
            input: stdin,
            files: helperFiles,
          }),
        });
        const data = (await response.json()) as Partial<RunResponse> & {
          error?: string;
        };
        if (!response.ok) {
          return {
            passed: false,
            summary: `Cloud runner HTTP ${response.status}.`,
            errorDetails:
              typeof data.error === "string"
                ? data.error
                : "Execution request failed.",
          };
        }
        const exitCode = typeof data.exitCode === "number" ? data.exitCode : null;
        const errText = typeof data.error === "string" ? data.error : "";
        const outText = typeof data.output === "string" ? data.output : "";
        const statusText = typeof data.status === "string" ? data.status : "unknown";
        const passed =
          exitCode === 0 ||
          (exitCode === null && !errText.trim() && statusText !== "error");

        return {
          passed,
          summary: passed
            ? `Cloud runner passed (${statusText}, exit 0).`
            : `Cloud runner failed (${statusText}, exit ${exitCode ?? "?"}).`,
          errorDetails: passed ? undefined : errText || outText || statusText,
          stdout: outText,
          exitCode,
          status: statusText,
        };
      },
    });
  }, [
    runError,
    runResult,
    runFilePath,
    vfs,
    activeFile,
    pythonMode,
    stdin,
    startSelfHeal,
  ]);

  const handleStartJudgeSelfHeal = useCallback(async () => {
    if (!activeFile || !activeJudgeSummary || activeTestCases.length === 0) {
      return;
    }
    const failingPairs = activeJudgeSummary.results
      .map((res, idx) => ({ res, tc: activeTestCases[idx], idx }))
      .filter(({ res }) => res.verdict !== "AC");
    if (failingPairs.length === 0) return;

    const monacoLang = detectLanguage(activeFile.path);
    const usePyodide = monacoLang === "python" && pythonMode === "pyodide";
    if (!usePyodide && !getCompilerId(monacoLang)) return;

    const initialError = failingPairs
      .slice(0, 6)
      .map(({ res, tc, idx }) => {
        const name = tc?.name ?? `Test ${idx + 1}`;
        return [
          `Test "${name}" failed (${res.verdict}).`,
          tc ? `Input (stdin):\n${tc.input || "(empty)"}` : "",
          `Expected output:\n${res.expectedOutput || "(empty)"}`,
          `Actual output:\n${res.actualOutput || "(empty)"}`,
          res.error?.trim() ? `stderr / error:\n${res.error.trim()}` : "",
        ]
          .filter(Boolean)
          .join("\n");
      })
      .join("\n\n---\n\n");

    const testsSnapshot = [...activeTestCases];

    await startSelfHeal({
      source: "judge",
      targetPath: activeFile.path,
      initialError,
      initialStatus: activeJudgeSummary.overallVerdict,
      verifyCandidate: async (patchedVfs, entryPath, signal) => {
        const patchedFile = patchedVfs[entryPath];
        if (!patchedFile) {
          return { passed: false, summary: `Missing file "${entryPath}".` };
        }
        let summary: JudgeSummary;
        if (usePyodide) {
          summary = await runPyodideJudge({
            code: patchedFile.content,
            entryPath,
            files: patchedVfs,
            tests: testsSnapshot,
            timeLimitSec: 2,
          });
        } else {
          const response = await fetch("/api/judge", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal,
            body: JSON.stringify({
              language: monacoLang,
              code: patchedFile.content,
              tests: testsSnapshot,
              timeLimitSec: 5,
            }),
          });
          const data = (await response.json()) as Partial<JudgeSummary> & {
            error?: string;
          };
          if (!response.ok) {
            return {
              passed: false,
              summary: `Judge HTTP ${response.status}.`,
              errorDetails:
                typeof data.error === "string"
                  ? data.error
                  : "Judge verification request failed.",
            };
          }
          summary = {
            passed: typeof data.passed === "number" ? data.passed : 0,
            total:
              typeof data.total === "number" ? data.total : testsSnapshot.length,
            overallVerdict:
              typeof data.overallVerdict === "string"
                ? data.overallVerdict
                : "ERR",
            maxTimeSec:
              typeof data.maxTimeSec === "number" ? data.maxTimeSec : 0,
            results: Array.isArray(data.results) ? data.results : [],
            runtime: "cloud",
          };
        }

        const passed = summary.total > 0 && summary.passed === summary.total;
        if (passed) {
          return {
            passed: true,
            summary: `All ${summary.total}/${summary.total} judge tests passed (AC).`,
            judgeSummary: summary,
          };
        }
        const failDetails = summary.results
          .map((res, idx) => ({ res, tc: testsSnapshot[idx], idx }))
          .filter(({ res }) => res.verdict !== "AC")
          .slice(0, 5)
          .map(({ res, tc, idx }) =>
            [
              `Test "${tc?.name ?? idx + 1}" (${res.verdict})`,
              tc ? `Input: ${tc.input}` : "",
              `Expected: ${res.expectedOutput}`,
              `Actual: ${res.actualOutput}`,
              res.error?.trim() ? `Error: ${res.error.trim()}` : "",
            ]
              .filter(Boolean)
              .join("\n")
          )
          .join("\n\n");

        return {
          passed: false,
          summary: `${summary.passed}/${summary.total} passed (${summary.overallVerdict}).`,
          errorDetails: failDetails,
          status: summary.overallVerdict,
          judgeSummary: summary,
        };
      },
    });
  }, [
    activeFile,
    activeJudgeSummary,
    activeTestCases,
    pythonMode,
    startSelfHeal,
  ]);

  const handleStartPreviewSelfHeal = useCallback(async () => {
    if (!previewError) return;
    const entry = findPreviewHtmlEntry(vfs, previewError.path);
    if (!entry) return;

    await startSelfHeal({
      source: "preview",
      targetPath: entry,
      initialError: previewError.message,
      initialStatus: "preview-error",
      verifyCandidate: (patchedVfs, entryPath, signal) =>
        verifyHtmlPreviewInShadowIframe(patchedVfs, entryPath, signal),
    });
  }, [previewError, vfs, startSelfHeal]);

  const handleExportTraces = useCallback(() => {
    exportSelfHealTracesJsonl();
  }, []);

  const handleClearTraces = useCallback(() => {
    clearSelfHealTraces();
    setTraceCount(0);
  }, []);

  const defaultFixErrorButton = (
    <div className="inline-flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={() => void handleStartExecutionSelfHeal()}
        disabled={!activeFile || isSelfHealing || isRunning}
        title="Run autonomous 3-attempt shadow-verified debug loop"
        className="inline-flex items-center gap-1.5 rounded-md bg-violet-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Sparkles className="h-3 w-3" />
        {isSelfHealing ? "Auto-Healing…" : `Auto-Heal (${SELF_HEAL_MAX_ATTEMPTS}×)`}
      </button>
      {canRetryFix ? (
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
      )}
    </div>
  );

  const showStopButton =
    (isRunning &&
      (activeRuntime === "pyodide" || activeRuntime === "webcontainer")) ||
    isServerRunning;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Top Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-zinc-800 bg-zinc-950 px-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-blue-600/20 text-blue-400 ring-1 ring-blue-500/30">
              <Code2 className="h-4 w-4" />
            </div>
            <span className="text-sm font-semibold tracking-tight text-zinc-100">
              Codexity
            </span>
          </div>

          <span className="h-4 w-px bg-zinc-800" aria-hidden="true" />

          <span
            title={resolvedActivePath ?? undefined}
            className="truncate font-mono text-xs text-zinc-400"
          >
            {centerView === "diagram"
              ? "Architecture Diagram"
              : activeDiff
                ? `${activeDiff.path} (diff preview)`
                : (resolvedActivePath ?? "No file open")}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {saveStatus === "error" && (
            <span
              role="status"
              title={saveError ?? "Not saved"}
              className="hidden items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-300 xl:flex"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              Not saved
            </span>
          )}
          {saveStatus === "saved" && hydrated && (
            <span
              role="status"
              className="hidden items-center gap-1 text-[11px] text-zinc-500 xl:flex"
            >
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500/80" />
              Saved
            </span>
          )}

          {/* Python Runtime Mode Toggle */}
          <div
            role="group"
            aria-label="Python runtime mode"
            className={`inline-flex items-center rounded-md border border-zinc-800 bg-zinc-900 p-0.5 text-[11px] ${
              activeMonacoLang === "python" ? "ring-1 ring-sky-500/30" : ""
            }`}
          >
            <button
              type="button"
              onClick={() => setPythonMode("pyodide")}
              title="Run Python in browser via Pyodide Web Worker"
              className={`inline-flex items-center gap-1 rounded px-2 py-1 transition-colors ${
                pythonMode === "pyodide"
                  ? "bg-sky-600/25 font-medium text-sky-200"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Cpu className="h-3 w-3" />
              <span className="hidden md:inline">Browser · Pyodide</span>
              <span className="md:hidden">Pyodide</span>
            </button>
            <button
              type="button"
              onClick={() => setPythonMode("cloud")}
              title="Run Python in cloud via OnlineCompiler.io"
              className={`inline-flex items-center gap-1 rounded px-2 py-1 transition-colors ${
                pythonMode === "cloud"
                  ? "bg-zinc-700 font-medium text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Cloud className="h-3 w-3" />
              <span className="hidden md:inline">Cloud · OnlineCompiler</span>
              <span className="md:hidden">Cloud</span>
            </button>
          </div>

          {showStopButton && (
            <button
              type="button"
              onClick={handleStopExecution}
              title="Stop running Python worker or WebContainer process"
              className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/50 bg-rose-600/20 px-2.5 py-1.5 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-600/35"
            >
              <Square className="h-3 w-3 fill-current" />
              Stop
            </button>
          )}

          {lastAppliedBatch && (
            <button
              type="button"
              onClick={handleUndoLastBatch}
              title={`Undo last AI apply (${lastAppliedBatch.label})`}
              className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-500/25"
            >
              <Undo2 className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">
                Undo ({lastAppliedBatch.label})
              </span>
              <span className="lg:hidden">Undo</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleToggleLivePreview}
            title="Toggle side-by-side Live Web Preview"
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              livePreviewOpen
                ? "border-emerald-500/50 bg-emerald-600/20 text-emerald-200 hover:bg-emerald-600/30"
                : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:bg-zinc-800 hover:text-zinc-100"
            }`}
          >
            <Eye className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Preview</span>
          </button>

          <button
            type="button"
            onClick={() => void handleRunCode()}
            disabled={isRunning}
            title={
              shouldRunAsWebContainerProject
                ? "Run Project in WebContainer (Ctrl+Enter)"
                : "Run Code (Ctrl+Enter)"
            }
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-70"
          >
            {isRunning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" />
            )}
            {isRunning
              ? "Running…"
              : shouldRunAsWebContainerProject
                ? "Run Project (WebContainer)"
                : "Run Code"}
          </button>

          {/* Templates + Reset Menu */}
          <div ref={templateMenuRef} className="relative flex items-center">
            <button
              type="button"
              onClick={handleResetWorkspace}
              title="Reset to default polyglot starter"
              className="inline-flex items-center gap-1.5 rounded-l-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-600 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">Reset</span>
            </button>
            <button
              type="button"
              onClick={() => setTemplatesMenuOpen((prev) => !prev)}
              aria-expanded={templatesMenuOpen}
              aria-label="Open starter templates menu"
              title="Starter Templates"
              className="inline-flex items-center gap-1 rounded-r-md border border-l-0 border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-300 transition-colors hover:border-zinc-600 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <Layers className="h-3.5 w-3.5" />
              <ChevronDown className="h-3 w-3" />
            </button>

            {templatesMenuOpen && (
              <div
                role="menu"
                className="absolute top-full right-0 z-50 mt-1.5 w-64 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 p-1 shadow-2xl"
              >
                <div className="px-2.5 py-1 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
                  Workspace Templates
                </div>
                {Object.values(WORKSPACE_TEMPLATES).map((template) => (
                  <button
                    key={template.id}
                    type="button"
                    role="menuitem"
                    onClick={() => applyTemplate(template.id)}
                    className="flex w-full flex-col items-start rounded-md px-2.5 py-2 text-left transition-colors hover:bg-zinc-800"
                  >
                    <span className="text-xs font-medium text-zinc-100">
                      {template.label}
                    </span>
                    <span className="text-[11px] text-zinc-400">
                      {template.description}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            title="AI Model & Keys Settings"
            aria-label="Open AI Model and Keys Settings"
            className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-600 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <Settings className="h-3.5 w-3.5" />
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
          {/* Open-File Tabs + Main View Toggle (Code | Diagram) */}
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-950">
            <div
              role="tablist"
              aria-label="Open files"
              className="flex h-full min-w-0 flex-1 items-end overflow-x-auto"
            >
              {validOpenTabs.map((path) => {
                const isActive =
                  centerView === "code" && path === resolvedActivePath;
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
                        setCenterView("code");
                        setDiffQueue([]);
                        setDiffIndex(0);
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

            <div
              role="group"
              aria-label="Center workspace view"
              className="mx-2 flex shrink-0 items-center rounded-md border border-zinc-800 bg-zinc-900 p-0.5 text-[11px]"
            >
              <button
                type="button"
                onClick={() => setCenterView("code")}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors ${
                  centerView === "code"
                    ? "bg-zinc-700 font-medium text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Code2 className="h-3 w-3" />
                Code
              </button>
              <button
                type="button"
                onClick={() => setCenterView("diagram")}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors ${
                  centerView === "diagram"
                    ? "bg-violet-600/30 font-medium text-violet-200"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Network className="h-3 w-3" />
                Diagram
              </button>
            </div>
          </div>

          {/* Code Editor, Diff Preview Queue, or Architecture Diagram + Side-by-Side Live Preview */}
          <div className="relative flex min-h-0 flex-1">
            <div className="relative min-h-0 min-w-0 flex-1">
              {!hydrated ? (
                <div className="flex h-full items-center justify-center bg-[#1e1e1e] text-xs text-zinc-500">
                  Restoring workspace…
                </div>
              ) : centerView === "diagram" ? (
                <DiagramPanel
                  source={diagramSource}
                  onSourceChange={setDiagramSource}
                  vfs={vfs}
                  activeFile={activeFile}
                />
              ) : activeDiff ? (
                <DiffPreview
                  path={activeDiff.path}
                  original={activeDiff.original}
                  modified={activeDiff.modified}
                  language={detectLanguage(activeDiff.path)}
                  isRunning={isRunning}
                  isNewFile={activeDiff.isNewFile}
                  fromErrorFix={activeDiff.fromErrorFix}
                  queueIndex={diffIndex}
                  queueTotal={diffQueue.length}
                  queueItems={diffQueue}
                  onSelectIndex={setDiffIndex}
                  onPrev={() => setDiffIndex((idx) => Math.max(0, idx - 1))}
                  onNext={() =>
                    setDiffIndex((idx) => Math.min(diffQueue.length - 1, idx + 1))
                  }
                  onAcceptApply={handleAcceptApplyDiff}
                  onAcceptAll={handleAcceptAllDiffs}
                  onAcceptSelected={handleAcceptSelectedDiffs}
                  onAcceptApplyAndRerun={handleAcceptApplyAndRerun}
                  onReject={handleRejectDiff}
                  onRejectAll={handleRejectAllDiffs}
                />
              ) : activeFile ? (
                <CodeEditor file={activeFile} onChange={handleEditorChange} />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-2 bg-[#1e1e1e] px-6 text-center text-sm text-zinc-500">
                  <Code2 className="h-8 w-8 text-zinc-700" />
                  <p>Select or create a file in the Explorer to start editing.</p>
                </div>
              )}
            </div>

            {livePreviewOpen && !activeDiff && centerView !== "diagram" && (
              <div className="min-h-0 w-[45%] min-w-[320px] max-w-[680px] shrink-0">
                <LivePreviewPane
                  srcDoc={previewSrcDoc}
                  previewUrl={previewUrl}
                  sourcePath={previewSourcePath}
                  htmlPaths={htmlPaths}
                  autoRefresh={previewAutoRefresh}
                  onToggleAutoRefresh={() =>
                    setPreviewAutoRefresh((prev) => !prev)
                  }
                  onSelectEntry={handleSelectPreviewEntry}
                  onRefresh={handleRefreshPreview}
                  onClose={() => setLivePreviewOpen(false)}
                  onForwardError={handlePreviewError}
                />
              </div>
            )}
          </div>

          {/* Autonomous Self-Healing Debug Loop Panel */}
          <SelfHealPanel
            session={selfHealSession}
            previewError={previewError}
            traceCount={traceCount}
            onAutoHealPreviewError={() => void handleStartPreviewSelfHeal()}
            onDismissPreviewError={() => setPreviewError(null)}
            onStop={handleStopSelfHeal}
            onDismissSession={() => setSelfHealSession(null)}
            onReviewFiles={(files) => handleReviewProposedFiles(files, 0)}
            onApplyFilesNow={handleApplySelfHealFiles}
            onExportTraces={handleExportTraces}
            onClearTraces={handleClearTraces}
          />

          {/* Collapsible Console Panel */}
          <ConsolePanel
            open={consoleOpen}
            onToggleOpen={() => setConsoleOpen((prev) => !prev)}
            activeTab={consoleTab}
            onTabChange={setConsoleTab}
            isRunning={isRunning}
            isServerRunning={isServerRunning}
            statusMessage={statusMessage}
            streamLog={streamLog}
            onStop={handleStopExecution}
            runResult={runResult}
            runError={runError}
            runFilePath={runFilePath}
            onClearOutput={handleClearOutput}
            stdin={stdin}
            onStdinChange={setStdin}
            previewSrcDoc={previewSrcDoc}
            previewUrl={previewUrl}
            previewSourcePath={previewSourcePath}
            onRefreshPreview={handleRefreshPreview}
            errorActionSlot={fixErrorSlot ?? defaultFixErrorButton}
            judgeStatus={judgeStatus}
            judgeSlot={
              <div className="flex h-full min-h-0 flex-col">
                {judgeStatus === "fail" && activeJudgeSummary && activeFile && (
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-950/25 px-3 py-1.5 text-[11px]">
                    <span className="text-rose-200">
                      {activeJudgeSummary.passed}/{activeJudgeSummary.total}{" "}
                      tests passed ({activeJudgeSummary.overallVerdict})
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleStartJudgeSelfHeal()}
                      disabled={isSelfHealing || isJudging || isRunning}
                      className="inline-flex items-center gap-1 rounded bg-violet-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Sparkles className="h-3 w-3" />
                      {isSelfHealing
                        ? "Auto-Healing…"
                        : `Auto-Heal All Tests (${SELF_HEAL_MAX_ATTEMPTS}×)`}
                    </button>
                  </div>
                )}
                <div className="min-h-0 flex-1">
                  <JudgePanel
                    activeFile={activeFile}
                    testCases={activeTestCases}
                    onTestCasesChange={handleTestCasesChange}
                    summary={activeJudgeSummary}
                    isJudging={isJudging}
                    judgeProgress={judgeProgress}
                    judgeError={judgeError}
                    runtimeLabel={judgeRuntimeLabel}
                    onRunAllTests={() => void handleRunAllTests()}
                    onFixFailingTest={handleFixFailingTest}
                  />
                </div>
              </div>
            }
          />
        </main>

        {assistantSlot ?? (
          <AiAssistantPanel
            open={aiOpen}
            onClose={() => setAiOpen(false)}
            vfs={vfs}
            activeFile={activeFile}
            onReviewDiff={handleReviewDiff}
            onReviewProposedFiles={handleReviewProposedFiles}
            onOpenDiagram={handleOpenDiagram}
            latestRun={{
              result: runResult,
              error: runError,
              filePath: runFilePath,
            }}
            fixAttemptCount={fixAttemptCount}
            fixRequest={fixRequest}
            onRequestFixError={handleRequestFixError}
            aiSettings={aiSettings}
            providersInfo={providersInfo}
            onUpdateAiSettings={handleSaveAiSettings}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        )}
      </div>

      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        providersInfo={providersInfo}
        settings={aiSettings}
        onSave={handleSaveAiSettings}
      />
    </div>
  );
}
