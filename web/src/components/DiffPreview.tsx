"use client";

import { useState } from "react";
import { DiffEditor } from "@monaco-editor/react";
import {
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Columns2,
  GitCompare,
  Loader2,
  Play,
  Rows2,
  X,
} from "lucide-react";
import { toMonacoLanguage, type LanguageId } from "@/types/vfs";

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
  onPrev?: () => void;
  onNext?: () => void;
  onAcceptApply: () => void;
  onAcceptAll?: () => void;
  onAcceptApplyAndRerun?: () => void;
  onReject: () => void;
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
  onPrev,
  onNext,
  onAcceptApply,
  onAcceptAll,
  onAcceptApplyAndRerun,
  onReject,
}: DiffPreviewProps) {
  const [renderSideBySide, setRenderSideBySide] = useState(true);
  const monacoLanguage = toMonacoLanguage(language as LanguageId);
  const isQueue = typeof queueTotal === "number" && queueTotal > 1;
  const displayIndex = (queueIndex ?? 0) + 1;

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
            {isQueue ? "Skip / Reject" : "Reject"}
          </button>

          <button
            type="button"
            onClick={onAcceptApply}
            className="inline-flex items-center gap-1 rounded border border-blue-500/40 bg-blue-600/20 px-2.5 py-1 text-[11px] font-medium text-blue-200 transition-colors hover:bg-blue-600/35"
          >
            <Check className="h-3.5 w-3.5" />
            {isQueue ? "Accept File" : "Accept & Apply"}
          </button>

          {isQueue && onAcceptAll && (
            <button
              type="button"
              onClick={onAcceptAll}
              className="inline-flex items-center gap-1 rounded bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-blue-500"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              Accept All ({queueTotal})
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

      {/* Monaco Diff Editor */}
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
  );
}

export default DiffPreview;
