"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  GitCompare,
  Loader2,
  Sparkles,
  Square,
  Trash2,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import type { ProposedFileChange } from "@/lib/ai-response";
import type { SelfHealSessionState } from "@/lib/self-heal";

interface SelfHealPanelProps {
  session: SelfHealSessionState | null;
  previewError: { path: string; message: string } | null;
  traceCount: number;
  onAutoHealPreviewError: () => void;
  onDismissPreviewError: () => void;
  onStop: () => void;
  onDismissSession: () => void;
  onReviewFiles: (files: ProposedFileChange[]) => void;
  onApplyFilesNow: (files: ProposedFileChange[]) => void;
  onExportTraces: () => void;
  onClearTraces: () => void;
}

export function SelfHealPanel({
  session,
  previewError,
  traceCount,
  onAutoHealPreviewError,
  onDismissPreviewError,
  onStop,
  onDismissSession,
  onReviewFiles,
  onApplyFilesNow,
  onExportTraces,
  onClearTraces,
}: SelfHealPanelProps) {
  const [expanded, setExpanded] = useState(false);

  const showPreviewBanner = Boolean(
    previewError &&
      (!session ||
        (session.phase !== "diagnosing" && session.phase !== "verifying"))
  );

  if (!session && !showPreviewBanner) {
    return null;
  }

  const isActive =
    session?.phase === "diagnosing" || session?.phase === "verifying";

  const statusTone = !session
    ? "border-rose-500/35 bg-rose-950/30 text-rose-100"
    : session.phase === "succeeded"
      ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-100"
      : session.phase === "failed" || session.phase === "aborted"
        ? "border-amber-500/40 bg-amber-950/25 text-amber-100"
        : "border-violet-500/40 bg-violet-950/30 text-violet-100";

  return (
    <div
      className={`shrink-0 border-t px-3 py-1.5 text-xs transition-colors ${statusTone}`}
    >
      {/* Preview Runtime Error Quick-Trigger */}
      {showPreviewBanner && previewError && !session && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400"/>
            <span className="font-medium text-rose-200">
              Preview Runtime Error:
            </span>
            <span
              title={previewError.message}
              className="truncate font-mono text-[11px] text-rose-100/90"
            >
              {previewError.message}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={onAutoHealPreviewError}
              className="inline-flex items-center gap-1 rounded bg-violet-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-violet-500"
            >
              <Sparkles className="h-3 w-3"/>
              Auto-Heal Preview (3×)
            </button>
            <button
              type="button"
              onClick={onDismissPreviewError}
              aria-label="Dismiss preview error"
              className="rounded p-1 text-rose-300/70 hover:bg-rose-900/40 hover:text-rose-100"
            >
              <X className="h-3.5 w-3.5"/>
            </button>
          </div>
        </div>
      )}

      {/* Active / Completed Self-Heal Session */}
      {session && (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {isActive ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-violet-400"/>
              ) : session.phase === "succeeded" ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400"/>
              ) : (
                <XCircle className="h-3.5 w-3.5 shrink-0 text-amber-400"/>
              )}

              <span className="font-semibold">
                {session.phase === "diagnosing"
                  ? `Auto-Healing (${session.source}) · Attempt ${session.currentAttempt}/${session.maxAttempts} — Diagnosing…`
                  : session.phase === "verifying"
                    ? `Auto-Healing (${session.source}) · Attempt ${session.currentAttempt}/${session.maxAttempts} — Shadow Verifying…`
                    : session.phase === "succeeded"
                      ? `Self-Healed & Verified in ${session.attempts.length}/${session.maxAttempts} attempt${session.attempts.length > 1 ? "s" : ""}`
                      : session.phase === "aborted"
                        ? `Auto-Heal stopped (${session.attempts.length}/${session.maxAttempts})`
                        : `Auto-Heal exhausted (${session.maxAttempts}/${session.maxAttempts} attempts)`}
              </span>

              <span className="hidden truncate font-mono text-[10px] opacity-75 md:inline">
                {session.entryPath}
                {session.modelUsed ? ` · ${session.modelUsed}` : ""}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {isActive && (
                <button
                  type="button"
                  onClick={onStop}
                  className="inline-flex items-center gap-1 rounded border border-rose-500/50 bg-rose-600/20 px-2 py-0.5 text-[11px] font-medium text-rose-200 hover:bg-rose-600/35"
                >
                  <Square className="h-2.5 w-2.5 fill-current"/>
                  Stop
                </button>
              )}

              {session.phase === "succeeded" && session.verifiedFiles && (
                <>
                  <button
                    type="button"
                    onClick={() => onReviewFiles(session.verifiedFiles!)}
                    className="inline-flex items-center gap-1 rounded border border-emerald-500/50 bg-emerald-600/20 px-2 py-0.5 text-[11px] font-medium text-emerald-100 hover:bg-emerald-600/35"
                  >
                    <GitCompare className="h-3 w-3"/>
                    Review Verified Diff
                  </button>
                  <button
                    type="button"
                    onClick={() => onApplyFilesNow(session.verifiedFiles!)}
                    className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-500"
                  >
                    <Zap className="h-3 w-3"/>
                    Apply Now
                  </button>
                </>
              )}

              {(session.phase === "failed" || session.phase === "aborted") &&
                session.bestAttemptFiles && (
                  <button
                    type="button"
                    onClick={() => onReviewFiles(session.bestAttemptFiles!)}
                    className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-500/25"
                  >
                    <GitCompare className="h-3 w-3"/>
                    Inspect Last Patch
                  </button>
                )}

              {traceCount > 0 && (
                <div className="inline-flex items-center overflow-hidden rounded border border-zinc-700 bg-zinc-900/80">
                  <button
                    type="button"
                    onClick={onExportTraces}
                    title="Download verified self-heal traces as JSONL for Codexity-Coder v3 fine-tuning"
                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-medium text-zinc-200 hover:bg-zinc-800"
                  >
                    <Download className="h-3 w-3 text-sky-400"/>
                    JSONL ({traceCount})
                  </button>
                  <button
                    type="button"
                    onClick={onClearTraces}
                    title="Clear saved local traces"
                    aria-label="Clear saved traces"
                    className="border-l border-zinc-700 px-1 py-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-rose-300"
                  >
                    <Trash2 className="h-2.5 w-2.5"/>
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] opacity-80 hover:bg-white/10 hover:opacity-100"
              >
                Trace
                {expanded ? (
                  <ChevronDown className="h-3 w-3"/>
                ) : (
                  <ChevronUp className="h-3 w-3"/>
                )}
              </button>

              {!isActive && (
                <button
                  type="button"
                  onClick={onDismissSession}
                  aria-label="Close Self-Heal panel"
                  className="rounded p-0.5 opacity-70 hover:bg-white/10 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5"/>
                </button>
              )}
            </div>
          </div>

          {expanded && (
            <div className="mt-2 max-h-40 space-y-1.5 overflow-y-auto rounded border border-white/10 bg-zinc-950/80 p-2 font-mono text-[11px]">
              {session.attempts.map((a) => (
                <div
                  key={a.attempt}
                  className="rounded border border-zinc-800 bg-zinc-900/70 px-2 py-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded px-1.5 py-0.2 text-[10px] font-semibold uppercase ${
                          a.status === "passed"
                            ? "bg-emerald-500/20 text-emerald-300"
                            : a.status === "failed"
                              ? "bg-rose-500/20 text-rose-300"
                              : "bg-violet-500/20 text-violet-300"
                        }`}
                      >
                        #{a.attempt} {a.status}
                      </span>
                      <span className="text-zinc-200">{a.summary}</span>
                    </div>
                    <span className="text-[10px] text-zinc-500">
                      {a.durationMs > 0
                        ? `${(a.durationMs / 1000).toFixed(1)}s`
                        : "running…"}
                    </span>
                  </div>
                  {a.changedPaths.length > 0 && (
                    <div className="mt-1 text-[10px] text-zinc-400">
                      Files: {a.changedPaths.join(", ")}
                    </div>
                  )}
                  {a.errorDetails && (
                    <pre className="mt-1 max-h-20 overflow-auto whitespace-pre-wrap break-words rounded bg-black/40 p-1.5 text-[10px] text-rose-200/90">
                      {a.errorDetails}
                    </pre>
                  )}
                </div>
              ))}
              {session.traceSaved && (
                <div className="text-[10px] text-emerald-300/90">
                  ✓ Verified (buggy → error → fixed) tuple saved locally for
                  Codexity-Coder v3 JSONL export.
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default SelfHealPanel;
