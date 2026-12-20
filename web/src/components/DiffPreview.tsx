"use client";

import { useEffect, useMemo, useState } from "react";
import { DiffEditor } from "@monaco-editor/react";
import {
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Columns2,
  FileCode2,
  GitCompare,
  Loader2,
  Play,
  Rows2,
  X,
} from "lucide-react";
import { computeLineDiffStats } from "@/lib/ai-response";
import { toMonacoLanguage, type LanguageId } from "@/types/vfs";

export interface DiffQueueSummaryItem {
  path: string;
  original: string;
  modified: string;
  isNewFile?: boolean;
}

interface DiffPreviewProps {
  path: string;
  original: string;
  modified: string;
  language: LanguageId | string;
  isRunning?: boolean;
  fromErrorFix?: boolean;
  isNewFile?: boolean;
  queueIndex?: number;
  queueTotal?: number;
  queueItems?: DiffQueueSummaryItem[];
  onSelectIndex?: (index: number) => void;
  onPrev?: () => void;
  onNext?: () => void;
  onAcceptApply: () => void;
  onAcceptAll?: () => void;
  onAcceptSelected?: (selectedPaths: string[]) => void;
  onAcceptApplyAndRerun?: () => void;
  onReject: () => void;
  onRejectAll?: () => void;
}

export function DiffPreview({
  path,
  original,
  modified,
  language,
  isRunning = false,
  fromErrorFix = false,
  isNewFile = false,
  queueIndex,
  queueTotal,
  queueItems,
  onSelectIndex,
  onPrev,
  onNext,
  onAcceptApply,
  onAcceptAll,
  onAcceptSelected,
  onAcceptApplyAndRerun,
  onReject,
  onRejectAll,
}: DiffPreviewProps) {
  const [renderSideBySide, setRenderSideBySide] = useState(true);
  const monacoLanguage = toMonacoLanguage(language as LanguageId);
  const isQueue = typeof queueTotal === "number" && queueTotal > 1;
  const displayIndex = (queueIndex ?? 0) + 1;

  // Track which files in a multi-file batch are checked for selective apply.
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(
    () => new Set(queueItems?.map((item) => item.path) ?? [path])
  );

  const queueKey = useMemo(
    () => (queueItems ? queueItems.map((i) => i.path).join("\n") : path),
    [queueItems, path]
  );

  useEffect(() => {
    const validPaths = new Set(queueItems?.map((item) => item.path) ?? [path]);
    setSelectedPaths((prev) => {
      const next = new Set<string>();
      for (const p of validPaths) {
        // Keep existing toggle if still in queue; default new paths to checked.
        if (prev.size === 0 || prev.has(p)) {
          next.add(p);
        }
      }
      // If a brand new batch replaced the old one, check all files by default.
      if (next.size === 0) {
        for (const p of validPaths) next.add(p);
      }
      return next;
    });
  }, [queueKey, queueItems, path]);

  const activeStats = useMemo(
    () => computeLineDiffStats(original, modified),
    [original, modified]
  );

  const queueStats = useMemo(() => {
    if (!queueItems || queueItems.length === 0) return [];
    return queueItems.map((item) => ({
      ...item,
      stats: computeLineDiffStats(item.original, item.modified),
    }));
  }, [queueItems]);

  const showSidebar = isQueue && queueStats.length > 1;
  const selectedCount = showSidebar
    ? queueStats.filter((item) => selectedPaths.has(item.path)).length
    : 1;

  const togglePath = (targetPath: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(targetPath)) next.delete(targetPath);
      else next.add(targetPath);
      return next;
    });
  };

  const toggleAll = () => {
    if (!queueItems) return;
    if (selectedCount === queueItems.length) {
      setSelectedPaths(new Set());
    } else {
      setSelectedPaths(new Set(queueItems.map((item) => item.path)));
    }
  };

  const handleBatchApply = () => {
    if (showSidebar && onAcceptSelected) {
      const chosen = queueStats
        .filter((item) => selectedPaths.has(item.path))
        .map((item) => item.path);
      if (chosen.length > 0) onAcceptSelected(chosen);
      return;
    }
    onAcceptAll?.();
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#1e1e1e]">
      {/* Action Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/90 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <GitCompare className="h-4 w-4 shrink-0 text-blue-400" />
          {isQueue && (
            <div className="flex shrink-0 items-center gap-1 rounded border border-zinc-700 bg-zinc-950 px-1 py-0.5 text-[10px] font-medium text-zinc-200">
              <button
                type="button"
                onClick={onPrev}
                disabled={!onPrev || displayIndex <= 1}
                aria-label="Previous file change"
                className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
              >
                <ChevronLeft className="h-3 w-3" />
              </button>
              <span className="px-1 font-mono">
                File {displayIndex} of {queueTotal}
              </span>
              <button
                type="button"
                onClick={onNext}
                disabled={!onNext || displayIndex >= queueTotal}
                aria-label="Next file change"
                className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
              >
                <ChevronRight className="h-3 w-3" />
              </button>
            </div>
          )}

          <span className="truncate font-mono text-xs text-zinc-100">
            {path}
          </span>

          <span
            className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
              isNewFile
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "border-amber-500/40 bg-amber-500/15 text-amber-200"
            }`}
          >
            {isNewFile ? "New" : "Modified"}
          </span>

          <span className="shrink-0 font-mono text-[10px] text-emerald-400">
            +{activeStats.addedLines}
          </span>
          <span className="shrink-0 font-mono text-[10px] text-rose-400">
            -{activeStats.removedLines}
          </span>

          {fromErrorFix && (
            <span className="shrink-0 rounded-full border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 text-[10px] font-medium text-rose-200">
              AI Fix Diff
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setRenderSideBySide((prev) => !prev)}
            title={
              renderSideBySide
                ? "Switch to Inline diff"
                : "Switch to Side-by-Side diff"
            }
            className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800/80 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:bg-zinc-700 hover:text-zinc-100"
          >
            {renderSideBySide ? (
              <>
                <Rows2 className="h-3.5 w-3.5" />
                Inline
              </>
            ) : (
              <>
                <Columns2 className="h-3.5 w-3.5" />
                Side-by-Side
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onReject}
            className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition-colors hover:border-rose-500/50 hover:bg-rose-950/40 hover:text-rose-200"
          >
            <X className="h-3.5 w-3.5" />
            {isQueue ? "Skip File" : "Reject"}
          </button>

          {isQueue && onRejectAll && (
            <button
              type="button"
              onClick={onRejectAll}
              className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-400 transition-colors hover:border-rose-500/40 hover:text-rose-200"
            >
              Discard All
            </button>
          )}

          <button
            type="button"
            onClick={onAcceptApply}
            className="inline-flex items-center gap-1 rounded border border-blue-500/40 bg-blue-600/20 px-2.5 py-1 text-[11px] font-medium text-blue-200 transition-colors hover:bg-blue-600/35"
          >
            <Check className="h-3.5 w-3.5" />
            {isQueue ? "Accept File" : "Accept & Apply"}
          </button>

          {isQueue && (onAcceptSelected || onAcceptAll) && (
            <button
              type="button"
              onClick={handleBatchApply}
              disabled={showSidebar && onAcceptSelected ? selectedCount === 0 : false}
              className="inline-flex items-center gap-1 rounded bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              {showSidebar && onAcceptSelected
                ? selectedCount === queueTotal
                  ? `Apply All (${selectedCount})`
                  : `Apply Selected (${selectedCount}/${queueTotal})`
                : `Accept All (${queueTotal})`}
            </button>
          )}

          {!isQueue && onAcceptApplyAndRerun && (
            <button
              type="button"
              onClick={onAcceptApplyAndRerun}
              disabled={isRunning}
              className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isRunning ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3 w-3 fill-current" />
              )}
              Accept, Apply &amp; Re-Run
            </button>
          )}
        </div>
      </div>

      {/* Main Split: Optional Multi-File Sidebar + Monaco Diff Editor */}
      <div className="flex min-h-0 flex-1">
        {showSidebar && (
          <aside className="flex w-56 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950/90">
            <div className="flex items-center justify-between border-b border-zinc-800 px-2.5 py-1.5 text-[10px] font-medium uppercase tracking-wider text-zinc-400">
              <span>Changed Files ({queueStats.length})</span>
              <button
                type="button"
                onClick={toggleAll}
                className="text-[10px] normal-case text-blue-400 hover:text-blue-300"
              >
                {selectedCount === queueStats.length ? "None" : "All"}
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto py-1">
              {queueStats.map((item, idx) => {
                const isActive = idx === (queueIndex ?? 0);
                const isChecked = selectedPaths.has(item.path);
                return (
                  <div
                    key={item.path}
                    className={`flex items-start gap-2 px-2 py-1.5 text-xs transition-colors ${
                      isActive
                        ? "bg-blue-600/20 text-zinc-100"
                        : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => togglePath(item.path)}
                      aria-label={`Include ${item.path} in batch apply`}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-blue-500"
                    />
                    <button
                      type="button"
                      onClick={() => onSelectIndex?.(idx)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1">
                        <FileCode2 className="h-3 w-3 shrink-0 text-zinc-500" />
                        <span className="truncate font-mono text-[11px]">
                          {item.path}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px]">
                        <span
                          className={
                            item.isNewFile
                              ? "text-emerald-400"
                              : "text-amber-300"
                          }
                        >
                          {item.isNewFile ? "NEW" : "MOD"}
                        </span>
                        <span className="text-emerald-400">
                          +{item.stats.addedLines}
                        </span>
                        <span className="text-rose-400">
                          -{item.stats.removedLines}
                        </span>
                      </div>
                    </button>
                  </div>
                );
              })}
            </div>
          </aside>
        )}

        <div className="min-h-0 flex-1">
          <DiffEditor
            theme="vs-dark"
            original={original}
            modified={modified}
            language={monacoLanguage}
            originalModelPath={`diff-orig://codexity/${path}`}
            modifiedModelPath={`diff-mod://codexity/${path}`}
            keepCurrentOriginalModel={true}
            keepCurrentModifiedModel={true}
            loading={
              <div className="flex h-full w-full items-center justify-center bg-[#1e1e1e] text-xs text-zinc-500">
                Loading diff preview…
              </div>
            }
            options={{
              automaticLayout: true,
              renderSideBySide,
              readOnly: true,
              minimap: { enabled: false },
              fontSize: 14,
              scrollBeyondLastLine: false,
              originalEditable: false,
            }}
          />
        </div>
      </div>
    </div>
  );
}

export default DiffPreview;
