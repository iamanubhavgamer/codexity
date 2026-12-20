"use client";

import { getActiveAiRequestConfig } from "@/lib/byok";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Download,
  Loader2,
  Network,
  RotateCcw,
  Sparkles,
  Wrench,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { parseAiResponse } from "@/lib/ai-response";
import type { VfsFile, VfsMap } from "@/types/vfs";

interface DiagramPanelProps {
  source: string;
  onSourceChange: (nextSource: string) => void;
  vfs: VfsMap;
  activeFile: VfsFile | null;
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.2;

let mermaidInitPromise: Promise<typeof import("mermaid")["default"]> | null =
  null;

function loadMermaid() {
  if (!mermaidInitPromise) {
    mermaidInitPromise = import("mermaid").then((mod) => {
      const mermaid = mod.default;
      mermaid.initialize({
        startOnLoad: false,
        theme: "dark",
        securityLevel: "strict",
      });
      return mermaid;
    });
  }
  return mermaidInitPromise;
}

export function DiagramPanel({
  source,
  onSourceChange,
  vfs,
  activeFile,
}: DiagramPanelProps) {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const renderCounterRef = useRef(0);

  const [svgMarkup, setSvgMarkup] = useState<string>("");
  const [renderError, setRenderError] = useState<string | null>(null);
  const [isRendering, setIsRendering] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);

  // Render Mermaid source whenever it changes (debounced so live edits stay smooth).
  useEffect(() => {
    const trimmed = source.trim();
    if (!trimmed) {
      return;
    }

    let cancelled = false;
    const renderId = `codexity_mmd_${reactId}_${++renderCounterRef.current}`;

    const timer = setTimeout(() => {
      setIsRendering(true);
      loadMermaid()
        .then(async (mermaid) => {
          const result = await mermaid.render(renderId, trimmed);
          if (cancelled) return;
          setSvgMarkup(result.svg);
          setRenderError(null);
        })
        .catch((err) => {
          // Clean up any temporary error element Mermaid appends to document.body.
          const stray = document.getElementById(`d${renderId}`);
          stray?.remove();
          if (cancelled) return;
          setSvgMarkup("");
          setRenderError(
            err instanceof Error ? err.message : "Failed to parse Mermaid syntax."
          );
        })
        .finally(() => {
          if (!cancelled) setIsRendering(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [source, reactId]);

  const requestDiagramFromAi = useCallback(
    async (userPrompt: string) => {
      if (isGenerating) return;
      setIsGenerating(true);
      setApiError(null);

      try {
        const vfsFiles = Object.values(vfs).map((file) => ({
          path: file.path,
          language: file.language,
          content: file.content,
        }));

        const aiCfg = getActiveAiRequestConfig();
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: aiCfg.headers,
          body: JSON.stringify({
            mode: "diagram",
            provider: aiCfg.provider,
            model: aiCfg.model,
            stream: false,
            messages: [{ role: "user", content: userPrompt }],
            activeFile: activeFile
              ? {
                  path: activeFile.path,
                  language: activeFile.language,
                  content: activeFile.content,
                }
              : undefined,
            vfsFiles,
          }),
        });

        const data = (await response.json()) as {
          answer?: string;
          thinking?: string;
          mermaidCode?: string | null;
          error?: string;
        };

        if (!response.ok) {
          setApiError(
            typeof data.error === "string"
              ? data.error
              : `Diagram generation failed (HTTP ${response.status}).`
          );
          return;
        }

        const parsed = parseAiResponse(data.answer ?? "", data.thinking);
        const nextMermaid =
          typeof data.mermaidCode === "string" && data.mermaidCode.trim()
            ? data.mermaidCode.trim()
            : parsed.mermaidCode;

        if (!nextMermaid) {
          setApiError(
            "Model response did not include a valid ```mermaid fenced block. Try again or edit the source manually."
          );
          return;
        }

        onSourceChange(nextMermaid);
        setZoom(1);
        setRenderError(null);
      } catch {
        setApiError("Network error while requesting architecture diagram.");
      } finally {
        setIsGenerating(false);
      }
    },
    [isGenerating, vfs, activeFile, onSourceChange]
  );

  const handleGenerate = useCallback(() => {
    void requestDiagramFromAi(
      "Analyze the workspace files, imports, components, and data flow. Generate ONE clear Mermaid flowchart (`flowchart TD` or `flowchart LR`) with safe alphanumeric node IDs and quoted labels."
    );
  }, [requestDiagramFromAi]);

  const handleFixDiagram = useCallback(() => {
    if (!source.trim() || !renderError) return;
    void requestDiagramFromAi(
      [
        "Fix the Mermaid syntax error below and return ONLY ONE valid ```mermaid flowchart.",
        `Parse error:\n${renderError}`,
        `Broken Mermaid source:\n\`\`\`mermaid\n${source}\n\`\`\``,
      ].join("\n\n")
    );
  }, [requestDiagramFromAi, source, renderError]);

  const handleCopyMermaid = useCallback(async () => {
    if (!source.trim()) return;
    try {
      await navigator.clipboard.writeText(source);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  }, [source]);

  const handleDownloadSvg = useCallback(() => {
    if (!svgMarkup) return;
    const blob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "codexity-architecture.svg";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, [svgMarkup]);

  const hasSource = source.trim().length > 0;
  const displayedSvg = hasSource ? svgMarkup : "";
  const displayedRenderError = hasSource ? renderError : null;
  const displayedRendering = hasSource && isRendering;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#16161a] text-zinc-100">
      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/90 px-3 py-1.5">
        <div className="flex items-center gap-2">
          <Network className="h-4 w-4 text-violet-400" />
          <span className="text-xs font-semibold text-zinc-100">
            Architecture Diagram
          </span>
          <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
            Mermaid
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleGenerate}
            disabled={isGenerating}
            className="inline-flex items-center gap-1.5 rounded-md bg-violet-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isGenerating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {isGenerating ? "Generating…" : "Generate from Project"}
          </button>

          <div
            className="inline-flex items-center rounded border border-zinc-700 bg-zinc-950 p-0.5"
            role="group"
            aria-label="Diagram zoom controls"
          >
            <button
              type="button"
              onClick={() =>
                setZoom((z) => Math.max(MIN_ZOOM, Number((z - ZOOM_STEP).toFixed(2))))
              }
              title="Zoom Out"
              aria-label="Zoom out"
              className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-10 text-center font-mono text-[10px] text-zinc-300">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() =>
                setZoom((z) => Math.min(MAX_ZOOM, Number((z + ZOOM_STEP).toFixed(2))))
              }
              title="Zoom In"
              aria-label="Zoom in"
              className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              title="Reset Zoom"
              aria-label="Reset zoom"
              className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowSource((prev) => !prev)}
            aria-pressed={showSource}
            className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] transition-colors ${
              showSource
                ? "border-violet-500/50 bg-violet-500/20 text-violet-200"
                : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
            Show Source
          </button>

          <button
            type="button"
            onClick={() => void handleCopyMermaid()}
            disabled={!hasSource}
            className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                Copied
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                Copy Mermaid
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownloadSvg}
            disabled={!displayedSvg}
            className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            Download SVG
          </button>
        </div>
      </div>

      {/* API Error Banner */}
      {apiError && (
        <div className="flex items-center gap-2 border-b border-rose-500/35 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span className="flex-1">{apiError}</span>
          <button
            type="button"
            onClick={() => setApiError(null)}
            className="text-[11px] text-rose-300 underline hover:text-rose-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Body: optional live source editor + diagram canvas */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {showSource && (
          <div className="flex w-80 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950 lg:w-96">
            <div className="flex h-8 shrink-0 items-center justify-between border-b border-zinc-800/80 px-3 text-[10px] font-semibold tracking-wider text-zinc-400 uppercase">
              <span>Mermaid Source (Live)</span>
              {displayedRendering && (
                <Loader2 className="h-3 w-3 animate-spin text-violet-400" />
              )}
            </div>
            <textarea
              value={source}
              onChange={(event) => onSourceChange(event.target.value)}
              spellCheck={false}
              aria-label="Mermaid diagram source"
              placeholder={'flowchart TD\n  A["src/main.jsx"] --> B["src/App.jsx"]'}
              className="min-h-0 flex-1 resize-none bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
            />
          </div>
        )}

        <div className="relative min-h-0 flex-1 overflow-auto bg-[radial-gradient(#27272a_1px,transparent_1px)] [background-size:20px_20px] p-6">
          {!hasSource && !isGenerating ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-violet-500/30 bg-violet-500/10 text-violet-300">
                <Network className="h-6 w-6" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-medium text-zinc-200">
                  No architecture diagram yet
                </p>
                <p className="max-w-sm text-xs text-zinc-500">
                  Click <strong className="text-zinc-300">Generate from Project</strong>{" "}
                  to inspect your VFS files and render a Mermaid flowchart, or toggle{" "}
                  <strong className="text-zinc-300">Show Source</strong> to write one live.
                </p>
              </div>
              <button
                type="button"
                onClick={handleGenerate}
                className="inline-flex items-center gap-1.5 rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-violet-500"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Generate from Project
              </button>
            </div>
          ) : isGenerating && !displayedSvg ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 className="h-6 w-6 animate-spin text-violet-400" />
              <span>Analyzing project architecture…</span>
            </div>
          ) : displayedRenderError ? (
            <div className="mx-auto max-w-2xl space-y-3 rounded-lg border border-rose-500/40 bg-rose-950/25 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-rose-200">
                  <AlertTriangle className="h-4 w-4 text-rose-400" />
                  Mermaid Syntax Error
                </div>
                <button
                  type="button"
                  onClick={handleFixDiagram}
                  disabled={isGenerating}
                  className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isGenerating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Wrench className="h-3.5 w-3.5" />
                  )}
                  Fix Diagram with AI
                </button>
              </div>
              <pre className="whitespace-pre-wrap break-words rounded border border-rose-500/30 bg-zinc-950/80 p-2.5 font-mono text-[11px] text-rose-300">
                {displayedRenderError}
              </pre>
              <div className="space-y-1">
                <span className="text-[10px] font-semibold tracking-wider text-zinc-400 uppercase">
                  Raw Mermaid Source
                </span>
                <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] text-zinc-300">
                  {source}
                </pre>
              </div>
            </div>
          ) : (
            <div className="flex min-h-full min-w-full items-start justify-center">
              <div
                style={{
                  transform: `scale(${zoom})`,
                  transformOrigin: "top center",
                }}
                className="transition-transform duration-100 [&_svg]:max-w-none"
                dangerouslySetInnerHTML={{ __html: displayedSvg }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default DiagramPanel;
