"use client";

import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Eye,
  Monitor,
  RefreshCw,
  Smartphone,
  Tablet,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  PREVIEW_CONSOLE_SOURCE,
  type PreviewConsoleLevel,
  type PreviewConsoleMessage,
} from "@/lib/html-preview";
import type { VfsPath } from "@/types/vfs";

type ViewportMode = "desktop" | "tablet" | "mobile";

interface ConsoleEntry {
  id: string;
  level: Exclude<PreviewConsoleLevel, "clear">;
  message: string;
  timestamp: number;
}

interface LivePreviewPaneProps {
  srcDoc: string | null;
  previewUrl: string | null;
  sourcePath: VfsPath | null;
  htmlPaths: VfsPath[];
  autoRefresh: boolean;
  onToggleAutoRefresh: () => void;
  onSelectEntry: (path: VfsPath) => void;
  onRefresh: () => void;
  onClose: () => void;
  onForwardError?: (errorText: string) => void;
}

const VIEWPORT_WIDTHS: Record<ViewportMode, string> = {
  desktop: "100%",
  tablet: "768px",
  mobile: "390px",
};

export function LivePreviewPane({
  srcDoc,
  previewUrl,
  sourcePath,
  htmlPaths,
  autoRefresh,
  onToggleAutoRefresh,
  onSelectEntry,
  onRefresh,
  onClose,
  onForwardError,
}: LivePreviewPaneProps) {
  const [viewport, setViewport] = useState<ViewportMode>("desktop");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [preserveLog, setPreserveLog] = useState(false);
  const [logs, setLogs] = useState<ConsoleEntry[]>([]);
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  // Clear preview console on fresh bundle unless user opted to preserve logs.
  useEffect(() => {
    if (!preserveLog) {
      setLogs([]);
    }
  }, [srcDoc, previewUrl, reloadNonce, preserveLog]);

  // Listen for sandbox-safe postMessage console/error events from the preview iframe.
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (
        iframeRef.current &&
        event.source !== iframeRef.current.contentWindow
      ) {
        return;
      }
      const data = event.data as Partial<PreviewConsoleMessage> | null;
      if (!data || data.source !== PREVIEW_CONSOLE_SOURCE) return;

      if (data.level === "clear") {
        setLogs([]);
        return;
      }

      const level: ConsoleEntry["level"] =
        data.level === "error" ||
        data.level === "warn" ||
        data.level === "info" ||
        data.level === "log"
          ? data.level
          : "log";

      const message = typeof data.message === "string" ? data.message : "";
      const entry: ConsoleEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        level,
        message,
        timestamp:
          typeof data.timestamp === "number" ? data.timestamp : Date.now(),
      };

      setLogs((prev) => [...prev.slice(-199), entry]);

      if (level === "error") {
        setConsoleOpen(true);
        onForwardError?.(message);
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [onForwardError]);

  useEffect(() => {
    if (consoleOpen) {
      logEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs, consoleOpen]);

  const errorCount = logs.filter((l) => l.level === "error").length;
  const warnCount = logs.filter((l) => l.level === "warn").length;

  const handleManualReload = () => {
    setReloadNonce((n) => n + 1);
    onRefresh();
  };

  return (
    <section
      aria-label="Live Web Preview"
      className="flex h-full min-h-0 flex-col border-l border-zinc-800 bg-zinc-950"
    >
      {/* Preview Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/90 px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <Eye className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span className="text-[11px] font-semibold tracking-wide text-zinc-200">
            Live Preview
          </span>

          {previewUrl ? (
            <span className="truncate rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
              WebContainer
            </span>
          ) : htmlPaths.length > 1 ? (
            <select
              value={sourcePath ?? htmlPaths[0]}
              onChange={(e) => onSelectEntry(e.target.value as VfsPath)}
              aria-label="Preview HTML entry file"
              className="max-w-[140px] truncate rounded border border-zinc-700 bg-zinc-950 px-1.5 py-0.5 font-mono text-[10px] text-zinc-200 focus:border-blue-500 focus:outline-none"
            >
              {htmlPaths.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          ) : sourcePath ? (
            <span className="truncate font-mono text-[10px] text-zinc-400">
              {sourcePath}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-1">
          {/* Viewport Switcher */}
          <div className="flex items-center rounded border border-zinc-800 bg-zinc-950 p-0.5">
            {(
              [
                { id: "desktop", label: "Desktop (100%)", Icon: Monitor },
                { id: "tablet", label: "Tablet (768px)", Icon: Tablet },
                { id: "mobile", label: "Mobile (390px)", Icon: Smartphone },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setViewport(id)}
                title={label}
                aria-label={label}
                className={`rounded p-1 transition-colors ${
                  viewport === id
                    ? "bg-blue-600/25 text-blue-300"
                    : "text-zinc-500 hover:text-zinc-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            ))}
          </div>

          {/* Auto-Refresh Toggle */}
          {!previewUrl && (
            <button
              type="button"
              onClick={onToggleAutoRefresh}
              title={
                autoRefresh
                  ? "Auto-refresh on edit is ON"
                  : "Auto-refresh on edit is OFF"
              }
              className={`rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                autoRefresh
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "border-zinc-700 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Auto {autoRefresh ? "ON" : "OFF"}
            </button>
          )}

          <button
            type="button"
            onClick={handleManualReload}
            title="Reload preview"
            aria-label="Reload preview"
            className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onClose}
            title="Close Live Preview pane"
            aria-label="Close Live Preview pane"
            className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Preview Canvas */}
      <div className="relative flex min-h-0 flex-1 items-stretch justify-center overflow-auto bg-zinc-900/50 p-0">
        {previewUrl ? (
          <div
            style={{ width: VIEWPORT_WIDTHS[viewport], maxWidth: "100%" }}
            className={`flex h-full flex-col bg-white transition-[width] duration-150 ${
              viewport !== "desktop"
                ? "my-2 border-x border-zinc-700 shadow-2xl"
                : ""
            }`}
          >
            <iframe
              ref={iframeRef}
              key={`${previewUrl}-${reloadNonce}`}
              src={previewUrl}
              title="WebContainer Live Preview"
              allow="cross-origin-isolated"
              className="min-h-0 w-full flex-1 border-0 bg-white"
            />
          </div>
        ) : srcDoc ? (
          <div
            style={{ width: VIEWPORT_WIDTHS[viewport], maxWidth: "100%" }}
            className={`flex h-full flex-col bg-white transition-[width] duration-150 ${
              viewport !== "desktop"
                ? "border-x border-zinc-700 shadow-2xl"
                : ""
            }`}
          >
            <iframe
              ref={iframeRef}
              key={`${sourcePath ?? "preview"}-${reloadNonce}`}
              sandbox="allow-scripts allow-modals"
              srcDoc={srcDoc}
              title="Live HTML Preview"
              className="min-h-0 w-full flex-1 border-0 bg-white"
            />
          </div>
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-6 text-center text-xs text-zinc-400">
            <Eye className="h-6 w-6 text-zinc-600" />
            <p className="max-w-xs">
              Create an <code className="font-mono text-zinc-200">index.html</code>{" "}
              file (or ask AI to scaffold an HTML/CSS/JS app) to render a live
              preview here.
            </p>
          </div>
        )}
      </div>

      {/* Preview Console Drawer (for static sandboxed HTML/CSS/JS bridge) */}
      {!previewUrl && (
        <div className="shrink-0 border-t border-zinc-800 bg-zinc-950">
          <div className="flex h-7 items-center justify-between px-2.5 text-[11px]">
            <button
              type="button"
              onClick={() => setConsoleOpen((prev) => !prev)}
              className="flex items-center gap-1.5 text-zinc-300 hover:text-white"
            >
              <Terminal className="h-3 w-3 text-zinc-400" />
              <span className="font-medium">Preview Console</span>
              <span className="rounded bg-zinc-800 px-1.5 py-0.2 font-mono text-[10px] text-zinc-400">
                {logs.length}
              </span>
              {errorCount > 0 && (
                <span className="rounded bg-rose-500/20 px-1.5 py-0.2 font-mono text-[10px] text-rose-300">
                  {errorCount} err
                </span>
              )}
              {warnCount > 0 && (
                <span className="rounded bg-amber-500/20 px-1.5 py-0.2 font-mono text-[10px] text-amber-300">
                  {warnCount} warn
                </span>
              )}
              {consoleOpen ? (
                <ChevronDown className="h-3 w-3 text-zinc-500" />
              ) : (
                <ChevronUp className="h-3 w-3 text-zinc-500" />
              )}
            </button>

            <div className="flex items-center gap-2">
              <label className="flex cursor-pointer items-center gap-1 text-[10px] text-zinc-500 hover:text-zinc-300">
                <input
                  type="checkbox"
                  checked={preserveLog}
                  onChange={(e) => setPreserveLog(e.target.checked)}
                  className="h-3 w-3 accent-blue-500"
                />
                Preserve
              </label>
              <button
                type="button"
                onClick={() => setLogs([])}
                title="Clear preview console"
                aria-label="Clear preview console"
                className="rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>

          {consoleOpen && (
            <div className="max-h-36 overflow-y-auto border-t border-zinc-800/80 bg-[#121214] px-2.5 py-1.5 font-mono text-[11px]">
              {logs.length === 0 ? (
                <div className="py-2 text-center text-[10px] text-zinc-600">
                  No console output yet. Calls to <code>console.log()</code> and
                  runtime errors appear here.
                </div>
              ) : (
                logs.map((entry) => {
                  const color =
                    entry.level === "error"
                      ? "border-rose-500/30 bg-rose-950/30 text-rose-200"
                      : entry.level === "warn"
                        ? "border-amber-500/30 bg-amber-950/25 text-amber-200"
                        : entry.level === "info"
                          ? "border-sky-500/20 bg-sky-950/20 text-sky-200"
                          : "border-zinc-800/60 text-zinc-200";
                  return (
                    <div
                      key={entry.id}
                      className={`mb-1 whitespace-pre-wrap break-words rounded border px-2 py-1 ${color}`}
                    >
                      <span className="mr-2 text-[9px] uppercase tracking-wider opacity-60">
                        {entry.level}
                      </span>
                      {entry.message}
                    </div>
                  );
                })
              )}
              <div ref={logEndRef} />
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export default LivePreviewPane;
