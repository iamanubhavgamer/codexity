"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  FlaskConical,
  Keyboard,
  Loader2,
  MemoryStick,
  RefreshCw,
  Square,
  Terminal,
  Trash2,
  XCircle,
} from "lucide-react";
import type { RunResponse } from "@/lib/compilers";

export type ConsoleTab = "output" | "input" | "preview" | "judge";

interface ConsolePanelProps {
  open: boolean;
  onToggleOpen: () => void;
  activeTab: ConsoleTab;
  onTabChange: (tab: ConsoleTab) => void;
  isRunning: boolean;
  isServerRunning?: boolean;
  statusMessage?: string | null;
  streamLog?: string;
  onStop?: () => void;
  runResult: RunResponse | null;
  runError: string | null;
  runFilePath: string | null;
  onClearOutput: () => void;
  stdin: string;
  onStdinChange: (value: string) => void;
  previewSrcDoc: string | null;
  previewUrl?: string | null;
  previewSourcePath: string | null;
  onRefreshPreview: () => void;
  /** Reserved slot for Sprint 2B's "Fix Error with AI" button. */
  errorActionSlot?: ReactNode;
  /** Judge / Test Cases tab content (Sprint 3B). */
  judgeSlot?: ReactNode;
  judgeStatus?: "idle" | "running" | "pass" | "fail";
}

function formatTimeSeconds(time: number | null): string | null {
  if (time === null) return null;
  if (time < 1) return `${time.toFixed(3)}s`;
  return `${time.toFixed(2)}s`;
}

function formatMemoryKb(memory: number | null): string | null {
  if (memory === null) return null;
  return `${Math.round(memory).toLocaleString("en-US")} KB`;
}

export function ConsolePanel({
  open,
  onToggleOpen,
  activeTab,
  onTabChange,
  isRunning,
  isServerRunning = false,
  statusMessage = null,
  streamLog = "",
  onStop,
  runResult,
  runError,
  runFilePath,
  onClearOutput,
  stdin,
  onStdinChange,
  previewSrcDoc,
  previewUrl = null,
  previewSourcePath,
  onRefreshPreview,
  errorActionSlot,
  judgeSlot,
  judgeStatus = "idle",
}: ConsolePanelProps) {
  const [iframeReloadKey, setIframeReloadKey] = useState(0);
  const streamEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open && activeTab === "output" && streamLog) {
      streamEndRef.current?.scrollIntoView({ behavior: "auto" });
    }
  }, [streamLog, open, activeTab]);

  const isSuccess = runResult !== null && runResult.exitCode === 0;
  const isFailure =
    runError !== null || (runResult !== null && runResult.exitCode !== 0);
  const formattedTime = runResult ? formatTimeSeconds(runResult.time) : null;
  const formattedMemory = runResult ? formatMemoryKb(runResult.memory) : null;
  const hasOutputContent = Boolean(runResult || runError || streamLog);
  const hasPreview = previewUrl !== null || previewSrcDoc !== null;

  return (
    <section
      aria-label="Console"
      className={`flex shrink-0 flex-col border-t border-zinc-800 bg-zinc-950 transition-[height] duration-150 ${
        open ? "h-64" : "h-9"
      }`}
    >
      {/* Header / Tabs */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-zinc-800/80 px-2">
        <div
          role="tablist"
          aria-label="Console tabs"
          className="flex h-full items-center gap-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "output"}
            onClick={() => {
              onTabChange("output");
              if (!open) onToggleOpen();
            }}
            className={`inline-flex h-full items-center gap-1.5 border-b-2 px-2.5 text-xs font-medium transition-colors ${
              activeTab === "output"
                ? "border-blue-500 text-zinc-100"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Terminal className="h-3.5 w-3.5" />
            <span>Output</span>
            {isRunning && (
              <Loader2 className="h-3 w-3 animate-spin text-blue-400" />
            )}
            {!isRunning && isServerRunning && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-emerald-400"
                aria-label="Dev server running"
              />
            )}
            {!isRunning && !isServerRunning && isSuccess && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-emerald-400"
                aria-label="Last run succeeded"
              />
            )}
            {!isRunning && isFailure && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-rose-400"
                aria-label="Last run failed"
              />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "input"}
            onClick={() => {
              onTabChange("input");
              if (!open) onToggleOpen();
            }}
            className={`inline-flex h-full items-center gap-1.5 border-b-2 px-2.5 text-xs font-medium transition-colors ${
              activeTab === "input"
                ? "border-blue-500 text-zinc-100"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Keyboard className="h-3.5 w-3.5" />
            <span>Input (stdin)</span>
            {stdin.length > 0 && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-amber-400"
                aria-label="Has stdin content"
              />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "preview"}
            onClick={() => {
              onTabChange("preview");
              if (!open) onToggleOpen();
            }}
            className={`inline-flex h-full items-center gap-1.5 border-b-2 px-2.5 text-xs font-medium transition-colors ${
              activeTab === "preview"
                ? "border-blue-500 text-zinc-100"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Eye className="h-3.5 w-3.5" />
            <span>Live Preview</span>
            {previewUrl && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-emerald-400"
                aria-label="Live server URL active"
              />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "judge"}
            onClick={() => {
              onTabChange("judge");
              if (!open) onToggleOpen();
            }}
            className={`inline-flex h-full items-center gap-1.5 border-b-2 px-2.5 text-xs font-medium transition-colors ${
              activeTab === "judge"
                ? "border-blue-500 text-zinc-100"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <FlaskConical className="h-3.5 w-3.5" />
            <span>Test Cases (Judge)</span>
            {judgeStatus === "running" && (
              <Loader2 className="h-3 w-3 animate-spin text-emerald-400" />
            )}
            {judgeStatus === "pass" && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-emerald-400"
                aria-label="All tests passed"
              />
            )}
            {judgeStatus === "fail" && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-rose-400"
                aria-label="Some tests failed"
              />
            )}
          </button>
        </div>

        <div className="flex items-center gap-1">
          {(isRunning || isServerRunning) && onStop && (
            <button
              type="button"
              onClick={onStop}
              title="Stop Execution"
              aria-label="Stop running process"
              className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-200 transition-colors hover:bg-rose-500/25"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              Stop
            </button>
          )}
          {open && activeTab === "output" && hasOutputContent && (
            <button
              type="button"
              onClick={onClearOutput}
              title="Clear Output"
              aria-label="Clear output"
              className="rounded p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          {open && activeTab === "input" && stdin.length > 0 && (
            <button
              type="button"
              onClick={() => onStdinChange("")}
              title="Clear Input"
              aria-label="Clear stdin input"
              className="rounded p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          {open && activeTab === "preview" && hasPreview && (
            <button
              type="button"
              onClick={() => {
                if (previewUrl) {
                  setIframeReloadKey((k) => k + 1);
                } else {
                  onRefreshPreview();
                }
              }}
              title="Refresh Preview"
              aria-label="Refresh live preview"
              className="rounded p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onToggleOpen}
            title={open ? "Collapse Panel" : "Expand Panel"}
            aria-label={open ? "Collapse console panel" : "Expand console panel"}
            aria-expanded={open}
            className="rounded p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
          >
            {open ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronUp className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {/* Body */}
      {open && (
        <div className="min-h-0 flex-1 overflow-hidden">
          {activeTab === "output" && (
            <div className="flex h-full flex-col gap-2 overflow-y-auto px-3 py-2.5 font-mono text-xs">
              {(isRunning || statusMessage) && (
                <div className="flex items-center gap-2 text-zinc-300">
                  {isRunning && (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-400" />
                  )}
                  <span className="truncate text-[11px] text-zinc-400">
                    {statusMessage ??
                      `Running${runFilePath ? ` ${runFilePath}` : ""}…`}
                  </span>
                </div>
              )}

              {streamLog && (
                <pre className="whitespace-pre-wrap break-words rounded-md border border-zinc-800 bg-zinc-900/70 p-2.5 text-[11px] leading-relaxed text-zinc-200">
                  {streamLog}
                </pre>
              )}

              {runError && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-medium text-rose-300">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Execution Error
                    </span>
                    {errorActionSlot}
                  </div>
                  <pre className="whitespace-pre-wrap break-words rounded-md border border-rose-500/30 bg-rose-950/30 p-2.5 text-rose-200">
                    {runError}
                  </pre>
                </div>
              )}

              {!runError && runResult && (
                <div className="space-y-2.5">
                  {/* Status + Metrics Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                          isSuccess
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                            : "border-rose-500/40 bg-rose-500/15 text-rose-300"
                        }`}
                      >
                        {isSuccess ? (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {runResult.status}
                          {runResult.exitCode !== null
                            ? ` (exit ${runResult.exitCode})`
                            : ""}
                        </span>
                      </span>

                      {runFilePath && (
                        <span className="text-[11px] text-zinc-500">
                          {runFilePath}
                        </span>
                      )}

                      {formattedTime !== null && (
                        <span className="inline-flex items-center gap-1 rounded bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-400">
                          <Clock className="h-3 w-3 text-zinc-500" />
                          {formattedTime}
                        </span>
                      )}

                      {formattedMemory !== null && (
                        <span className="inline-flex items-center gap-1 rounded bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-400">
                          <MemoryStick className="h-3 w-3 text-zinc-500" />
                          {formattedMemory}
                        </span>
                      )}
                    </div>

                    {isFailure && errorActionSlot}
                  </div>

                  {/* Stdout */}
                  {runResult.output.length > 0 && (
                    <div className="space-y-1">
                      <span className="text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
                        stdout
                      </span>
                      <pre className="whitespace-pre-wrap break-words rounded-md border border-zinc-800 bg-zinc-900/70 p-2.5 text-zinc-100">
                        {runResult.output}
                      </pre>
                    </div>
                  )}

                  {/* Stderr / Compiler diagnostics */}
                  {runResult.error.length > 0 && (
                    <div className="space-y-1">
                      <span className="text-[10px] font-semibold tracking-wider text-rose-400 uppercase">
                        stderr
                      </span>
                      <pre className="whitespace-pre-wrap break-words rounded-md border border-rose-500/35 bg-rose-950/35 p-2.5 text-rose-200">
                        {runResult.error}
                      </pre>
                    </div>
                  )}

                  {!streamLog &&
                    runResult.output.length === 0 &&
                    runResult.error.length === 0 && (
                      <p className="text-zinc-500">(No output produced.)</p>
                    )}
                </div>
              )}

              {!isRunning && !statusMessage && !hasOutputContent && (
                <div className="flex h-full items-center justify-center text-center text-zinc-500">
                  Press{" "}
                  <kbd className="mx-1 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[11px] text-zinc-300">
                    Run Code
                  </kbd>{" "}
                  or{" "}
                  <kbd className="mx-1 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[11px] text-zinc-300">
                    Ctrl+Enter
                  </kbd>{" "}
                  to execute the active file.
                </div>
              )}
              <div ref={streamEndRef} />
            </div>
          )}

          {activeTab === "input" && (
            <div className="flex h-full flex-col gap-1.5 p-3">
              <div className="flex items-center justify-between text-[11px] text-zinc-500">
                <span>
                  Standard input (<code className="text-zinc-400">stdin</code>)
                  sent to Pyodide or{" "}
                  <code className="text-zinc-400">/api/run</code> on execution.
                </span>
                <span className="font-mono text-zinc-600">
                  {stdin.length} chars
                </span>
              </div>
              <textarea
                value={stdin}
                onChange={(event) => onStdinChange(event.target.value)}
                placeholder="Enter stdin here (e.g. test input for C++ cin or Python input())…"
                aria-label="Standard input (stdin)"
                spellCheck={false}
                className="min-h-0 flex-1 resize-none rounded-md border border-zinc-800 bg-zinc-900 p-2.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500/70 focus:outline-none"
              />
            </div>
          )}

          {activeTab === "preview" && (
            <div className="flex h-full flex-col bg-zinc-950">
              {previewUrl !== null ? (
                <>
                  <div className="flex h-6 shrink-0 items-center justify-between border-b border-zinc-800/80 bg-zinc-900/60 px-3 text-[10px] text-zinc-400">
                    <span className="truncate font-mono text-emerald-300">
                      WebContainer live server: {previewUrl}
                    </span>
                    <span className="text-zinc-500">isolated origin</span>
                  </div>
                  <iframe
                    key={`${previewUrl}-${iframeReloadKey}`}
                    src={previewUrl}
                    title="WebContainer Live Preview"
                    allow="cross-origin-isolated"
                    className="min-h-0 w-full flex-1 border-0 bg-white"
                  />
                </>
              ) : previewSrcDoc !== null ? (
                <>
                  <div className="flex h-6 shrink-0 items-center justify-between border-b border-zinc-800/80 bg-zinc-900/60 px-3 text-[10px] text-zinc-400">
                    <span className="truncate font-mono">
                      Sandboxed preview: {previewSourcePath ?? "index.html"}
                    </span>
                    <span className="text-zinc-500">
                      sandbox=&quot;allow-scripts&quot;
                    </span>
                  </div>
                  <iframe
                    sandbox="allow-scripts"
                    srcDoc={previewSrcDoc}
                    title="Live HTML Preview"
                    className="min-h-0 w-full flex-1 border-0 bg-white"
                  />
                </>
              ) : (
                <div className="flex h-full items-center justify-center px-4 text-center text-xs text-zinc-500">
                  Open an{" "}
                  <code className="mx-1 font-mono text-zinc-300">.html</code>{" "}
                  file for static preview, or load the{" "}
                  <strong className="mx-1 font-medium text-zinc-300">
                    React + Vite Starter
                  </strong>{" "}
                  and click Run Project to start a WebContainer server.
                </div>
              )}
            </div>
          )}

          {activeTab === "judge" && judgeSlot}
        </div>
      )}
    </section>
  );
}
