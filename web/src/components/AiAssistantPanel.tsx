"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  AlertCircle,
  Boxes,
  Check,
  Copy,
  FilePlus2,
  FilePenLine,
  GitCompare,
  Loader2,
  MessageSquare,
  Network,
  PanelRightClose,
  Send,
  Sparkles,
  Square,
  Trash2,
  Wrench,
} from "lucide-react";
import { parseAiResponse, type ProposedFileChange } from "@/lib/ai-response";
import { buildByokHeaders, type CodexityAiSettings } from "@/lib/byok";
import type { ProvidersResponse } from "@/lib/model-router";
import type { RunResponse } from "@/lib/compilers";
import type { VfsFile, VfsMap } from "@/types/vfs";

export const MAX_FIX_ATTEMPTS = 3 as const;

type ProviderId = "ollama" | "groq" | "openrouter";
type AssistantMode = "chat" | "architect";

interface ProviderMeta {
  id: ProviderId;
  label: string;
  defaultModel: string;
  available: boolean;
}

export interface AiErrorContext {
  stderr?: string;
  stdout?: string;
  exitCode?: number | null;
  status?: string;
}

export interface FixRequest {
  id: number;
  file: VfsFile;
  errorContext: AiErrorContext;
  retryCount: number; // 1..MAX_FIX_ATTEMPTS
}

interface UiChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  thinking?: string;
  mode?: AssistantMode;
  extractedCode?: string | null;
  proposedFiles?: ProposedFileChange[];
  mermaidCode?: string | null;
  targetFilePath?: string | null;
  fromErrorFix?: boolean;
  retryCount?: number;
  error?: boolean;
  providerLabel?: string;
}

type StreamChunkEvent =
  | { type: "start"; id: string; providerId: ProviderId; model: string }
  | { type: "thinking"; text: string }
  | { type: "delta"; text: string }
  | { type: "usage"; promptTokens: number; completionTokens: number }
  | { type: "error"; code: string; message: string; retryable: boolean }
  | { type: "done"; finishReason: string };

interface AiAssistantPanelProps {
  open: boolean;
  onClose: () => void;
  vfs: VfsMap;
  activeFile: VfsFile | null;
  onReviewDiff: (
    path: string,
    modifiedCode: string,
    fromErrorFix?: boolean
  ) => void;
  onReviewProposedFiles: (
    files: ProposedFileChange[],
    startIndex?: number
  ) => void;
  onOpenDiagram: (mermaidCode: string) => void;
  latestRun: {
    result: RunResponse | null;
    error: string | null;
    filePath: string | null;
  };
  fixAttemptCount: number;
  fixRequest: FixRequest | null;
  onRequestFixError: () => void;
  aiSettings?: CodexityAiSettings;
  providersInfo?: ProvidersResponse | null;
  onUpdateAiSettings?: (next: CodexityAiSettings) => void;
  onOpenSettings?: () => void;
}

type ContentSegment =
  | { type: "text"; value: string }
  | { type: "code"; language: string; value: string };

function parseAnswerSegments(answer: string): ContentSegment[] {
  const segments: ContentSegment[] = [];
  const fenceRegex = /```([a-zA-Z0-9_+#.-]*)[^\r\n]*\r?\n([\s\S]*?)(?:```|$)/g;
  let lastIndex = 0;

  for (const match of answer.matchAll(fenceRegex)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      const prose = answer.slice(lastIndex, start).trim();
      if (prose) segments.push({ type: "text", value: prose });
    }
    const language = (match[1] || "plaintext").trim();
    const code = match[2].replace(/\r?\n$/, "");
    segments.push({ type: "code", language, value: code });
    lastIndex = start + match[0].length;
  }

  if (lastIndex < answer.length) {
    const tail = answer.slice(lastIndex).trim();
    if (tail) segments.push({ type: "text", value: tail });
  }

  return segments;
}

export function AiAssistantPanel({
  open,
  onClose,
  vfs,
  activeFile,
  onReviewDiff,
  onReviewProposedFiles,
  onOpenDiagram,
  latestRun,
  fixAttemptCount,
  fixRequest,
  onRequestFixError,
  aiSettings,
  providersInfo,
  onUpdateAiSettings,
}: AiAssistantPanelProps) {
  const [messages, setMessages] = useState<UiChatMessage[]>([]);
  const [prompt, setPrompt] = useState("");
  const [mode, setMode] = useState<AssistantMode>("chat");
  const [isStreaming, setIsStreaming] = useState(false);
  const [providers, setProviders] = useState<ProviderMeta[]>([
    {
      id: "ollama",
      label: "Ollama (local)",
      defaultModel: "qwen3:8b",
      available: true,
    },
  ]);
  const [selectedProvider, setSelectedProvider] = useState<ProviderId>("ollama");
  const [activeModel, setActiveModel] = useState<string>("qwen3:8b");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const nextIdRef = useRef(1);
  const abortRef = useRef<AbortController | null>(null);
  const messagesRef = useRef<UiChatMessage[]>([]);
  const lastFixIdRef = useRef<number | null>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const effectiveProvider: ProviderId = aiSettings?.provider ?? selectedProvider;
  const effectiveModel: string = aiSettings?.model || activeModel;

  const activeFileRef = useRef<VfsFile | null>(activeFile);
  const vfsRef = useRef<VfsMap>(vfs);
  const aiConfigRef = useRef({
    provider: effectiveProvider,
    model: effectiveModel,
    groqApiKey: aiSettings?.groqApiKey ?? "",
    openrouterApiKey: aiSettings?.openrouterApiKey ?? "",
  });

  useEffect(() => {
    aiConfigRef.current = {
      provider: effectiveProvider,
      model: effectiveModel,
      groqApiKey: aiSettings?.groqApiKey ?? "",
      openrouterApiKey: aiSettings?.openrouterApiKey ?? "",
    };
  }, [effectiveProvider, effectiveModel, aiSettings]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    activeFileRef.current = activeFile;
  }, [activeFile]);

  useEffect(() => {
    vfsRef.current = vfs;
  }, [vfs]);

  // Discover default provider/model and which cloud keys are configured.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/chat")
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            defaultProvider?: ProviderId;
            defaultModel?: string;
            providers?: ProviderMeta[];
          } | null
        ) => {
          if (cancelled || !data) return;
          if (Array.isArray(data.providers) && data.providers.length > 0) {
            setProviders(data.providers);
          }
          if (data.defaultProvider) {
            setSelectedProvider(data.defaultProvider);
          }
          if (data.defaultModel) {
            setActiveModel(data.defaultModel);
          }
        }
      )
      .catch(() => {
        // Keep safe local default badge when offline.
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (open) {
      scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, open]);

  const availableProviders = useMemo(
    () =>
      providers.filter(
        (p) =>
          p.available ||
          (p.id === "groq" && Boolean(aiSettings?.groqApiKey?.trim())) ||
          (p.id === "openrouter" &&
            Boolean(aiSettings?.openrouterApiKey?.trim()))
      ),
    [providers, aiSettings]
  );

  const hasRunError =
    latestRun.error !== null ||
    (latestRun.result !== null && latestRun.result.exitCode !== 0);

  const sendMessage = useCallback(
    async (
      userText: string,
      options?: {
        errorContext?: AiErrorContext;
        fileOverride?: VfsFile | null;
        retryCount?: number;
        modeOverride?: AssistantMode;
      }
    ) => {
      const trimmed = userText.trim();
      if (!trimmed || abortRef.current !== null) return;

      const fileForRequest =
        options?.fileOverride !== undefined
          ? options.fileOverride
          : activeFileRef.current;
      const fromErrorFix = Boolean(options?.errorContext);
      const effectiveMode: AssistantMode = fromErrorFix
        ? "chat"
        : (options?.modeOverride ?? mode);

      const userId = nextIdRef.current++;
      const assistantId = nextIdRef.current++;

      const historyPayload = [
        ...messagesRef.current
          .filter((m) => !m.error && m.content.trim() !== "")
          .map((m) => ({ role: m.role, content: m.content })),
        { role: "user" as const, content: trimmed },
      ];

      const vfsFilesPayload = Object.values(vfsRef.current).map((file) => ({
        path: file.path,
        language: file.language,
        content: file.content,
      }));

      setMessages((prev) => [
        ...prev,
        {
          id: userId,
          role: "user",
          content: trimmed,
          mode: effectiveMode,
          fromErrorFix,
          retryCount: options?.retryCount,
        },
        {
          id: assistantId,
          role: "assistant",
          content: "",
          thinking: "",
          mode: effectiveMode,
          extractedCode: null,
          proposedFiles: [],
          mermaidCode: null,
          targetFilePath: fileForRequest?.path ?? null,
          fromErrorFix,
          retryCount: options?.retryCount,
          providerLabel: `${selectedProvider} · ${activeModel}`,
        },
      ]);
      setIsStreaming(true);

      const controller = new AbortController();
      abortRef.current = controller;

      const updateAssistant = (
        updater: (msg: UiChatMessage) => UiChatMessage
      ) => {
        setMessages((prev) =>
          prev.map((msg) => (msg.id === assistantId ? updater(msg) : msg))
        );
      };

      try {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...buildByokHeaders(aiConfigRef.current),
          },
          signal: controller.signal,
          body: JSON.stringify({
            messages: historyPayload,
            provider: aiConfigRef.current.provider,
            model: aiConfigRef.current.model,
            mode: effectiveMode,
            stream: true,
            activeFile: fileForRequest
              ? {
                  path: fileForRequest.path,
                  language: fileForRequest.language,
                  content: fileForRequest.content,
                }
              : undefined,
            vfsFiles: vfsFilesPayload,
            errorContext: options?.errorContext,
          }),
        });

        const contentType = response.headers.get("content-type") ?? "";

        if (!response.ok) {
          let errMsg = `Request failed with HTTP ${response.status}.`;
          try {
            const errData = (await response.json()) as { error?: string };
            if (typeof errData.error === "string") errMsg = errData.error;
          } catch {
            // Keep generic message.
          }
          updateAssistant((msg) => ({
            ...msg,
            content: errMsg,
            error: true,
          }));
          return;
        }

        if (contentType.includes("text/event-stream") && response.body) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let rawContent = "";
          let rawThinking = "";

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            const events = buffer.split("\n\n");
            buffer = events.pop() ?? "";

            for (const block of events) {
              const dataLine = block
                .split("\n")
                .find((line) => line.startsWith("data:"));
              if (!dataLine) continue;

              let chunk: StreamChunkEvent;
              try {
                chunk = JSON.parse(dataLine.slice(5).trim()) as StreamChunkEvent;
              } catch {
                continue;
              }

              if (chunk.type === "start") {
                const label = `${chunk.providerId} · ${chunk.model}`;
                updateAssistant((msg) => ({ ...msg, providerLabel: label }));
              } else if (chunk.type === "thinking") {
                rawThinking += chunk.text;
                const parsed = parseAiResponse(
                  rawContent,
                  rawThinking,
                  fileForRequest?.language
                );
                updateAssistant((msg) => ({
                  ...msg,
                  content: parsed.answer,
                  thinking: parsed.thinking || undefined,
                  extractedCode: parsed.extractedCode,
                  proposedFiles: parsed.proposedFiles,
                  mermaidCode: parsed.mermaidCode,
                }));
              } else if (chunk.type === "delta") {
                rawContent += chunk.text;
                const parsed = parseAiResponse(
                  rawContent,
                  rawThinking,
                  fileForRequest?.language
                );
                updateAssistant((msg) => ({
                  ...msg,
                  content: parsed.answer,
                  thinking: parsed.thinking || undefined,
                  extractedCode: parsed.extractedCode,
                  proposedFiles: parsed.proposedFiles,
                  mermaidCode: parsed.mermaidCode,
                }));
              } else if (chunk.type === "error") {
                updateAssistant((msg) => ({
                  ...msg,
                  content: msg.content
                    ? `${msg.content}\n\n${chunk.message}`
                    : chunk.message,
                  error: true,
                }));
              }
            }
          }
        } else {
          const data = (await response.json()) as {
            provider?: ProviderId;
            model?: string;
            answer?: string;
            content?: string;
            thinking?: string;
            extractedCode?: string | null;
            proposedFiles?: ProposedFileChange[];
            mermaidCode?: string | null;
          };
          const parsed = parseAiResponse(
            typeof data.answer === "string"
              ? data.answer
              : typeof data.content === "string"
                ? data.content
                : "",
            data.thinking,
            fileForRequest?.language
          );
          updateAssistant((msg) => ({
            ...msg,
            content: parsed.answer,
            thinking: parsed.thinking || undefined,
            extractedCode:
              typeof data.extractedCode === "string"
                ? data.extractedCode
                : parsed.extractedCode,
            proposedFiles:
              Array.isArray(data.proposedFiles) && data.proposedFiles.length > 0
                ? data.proposedFiles
                : parsed.proposedFiles,
            mermaidCode:
              typeof data.mermaidCode === "string" && data.mermaidCode.trim()
                ? data.mermaidCode.trim()
                : parsed.mermaidCode,
            providerLabel:
              data.provider && data.model
                ? `${data.provider} · ${data.model}`
                : msg.providerLabel,
          }));
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          updateAssistant((msg) => ({
            ...msg,
            content: msg.content || "Generation stopped.",
          }));
        } else {
          updateAssistant((msg) => ({
            ...msg,
            content: "Network error while contacting /api/chat.",
            error: true,
          }));
        }
      } finally {
        abortRef.current = null;
        setIsStreaming(false);
      }
    },
    [selectedProvider, activeModel, mode]
  );

  // Trigger Fix Error requests initiated from Workbench / ConsolePanel.
  useEffect(() => {
    if (!fixRequest || fixRequest.id === lastFixIdRef.current) return;
    lastFixIdRef.current = fixRequest.id;

    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const summary =
        typeof fixRequest.errorContext.exitCode === "number"
          ? `exit code ${fixRequest.errorContext.exitCode}`
          : fixRequest.errorContext.status || "execution error";
      void sendMessage(
        `Fix the ${summary} in \`${fixRequest.file.path}\` (attempt ${fixRequest.retryCount}/${MAX_FIX_ATTEMPTS}) and return the complete corrected file.`,
        {
          errorContext: fixRequest.errorContext,
          fileOverride: fixRequest.file,
          retryCount: fixRequest.retryCount,
          modeOverride: "chat",
        }
      );
    });

    return () => {
      cancelled = true;
    };
  }, [fixRequest, sendMessage]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!prompt.trim() || isStreaming) return;
    const text = prompt;
    setPrompt("");
    void sendMessage(text);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!prompt.trim() || isStreaming) return;
      const text = prompt;
      setPrompt("");
      void sendMessage(text);
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleProviderChange = (nextId: ProviderId) => {
    setSelectedProvider(nextId);
    const meta = providers.find((p) => p.id === nextId);
    const nextModel =
      providersInfo?.modelsByProvider[nextId]?.[0] ??
      meta?.defaultModel ??
      activeModel;
    setActiveModel(nextModel);
    if (onUpdateAiSettings && aiSettings) {
      onUpdateAiSettings({
        ...aiSettings,
        provider: nextId,
        model: nextModel,
      });
    }
  };

  const handleCopyCode = async (key: string, code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedKey(key);
      setTimeout(
        () => setCopiedKey((curr) => (curr === key ? null : curr)),
        1500
      );
    } catch {
      // Ignore clipboard failures in restricted contexts.
    }
  };

  const nextFixAttempt = Math.min(fixAttemptCount + 1, MAX_FIX_ATTEMPTS);
  const canRetryFix = hasRunError && fixAttemptCount < MAX_FIX_ATTEMPTS;

  return (
    <aside
      aria-label="AI Assistant"
      hidden={!open}
      className={`${
        open ? "flex" : "hidden"
      } w-80 shrink-0 flex-col border-l border-zinc-800 bg-zinc-950 text-zinc-200 lg:w-96`}
    >
      {/* Header */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-zinc-800/80 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles className="h-4 w-4 shrink-0 text-blue-400" />
          <span className="truncate text-xs font-semibold text-zinc-100">
            AI Assistant
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                abortRef.current?.abort();
                setMessages([]);
              }}
              title="Clear Chat"
              aria-label="Clear chat history"
              className="rounded p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title="Collapse AI Assistant"
            aria-label="Collapse AI Assistant"
            className="rounded p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
          >
            <PanelRightClose className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Mode Selector + Provider Badge */}
      <div className="flex flex-col gap-1.5 border-b border-zinc-800/60 bg-zinc-900/40 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div
            role="group"
            aria-label="AI Assistant mode"
            className="inline-flex rounded-md border border-zinc-800 bg-zinc-950 p-0.5 text-[11px]"
          >
            <button
              type="button"
              onClick={() => setMode("chat")}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors ${
                mode === "chat"
                  ? "bg-blue-600/25 font-medium text-blue-200"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <MessageSquare className="h-3 w-3" />
              Chat
            </button>
            <button
              type="button"
              onClick={() => setMode("architect")}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors ${
                mode === "architect"
                  ? "bg-violet-600/25 font-medium text-violet-200"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Boxes className="h-3 w-3" />
              Architect
            </button>
          </div>

          {availableProviders.length > 1 && (
            <select
              value={effectiveProvider}
              onChange={(event) =>
                handleProviderChange(event.target.value as ProviderId)
              }
              aria-label="Select model provider"
              disabled={isStreaming}
              className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-200 focus:border-blue-500 focus:outline-none disabled:opacity-60"
            >
              {availableProviders.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.label}
                </option>
              ))}
            </select>
          )}
        </div>

        <span className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-300">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
          <span className="truncate">
            {effectiveProvider} · {effectiveModel}
          </span>
        </span>
      </div>

      {/* Messages */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3 text-xs">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-zinc-500">
            {mode === "architect" ? (
              <>
                <Boxes className="h-7 w-7 text-violet-500/60" />
                <p className="text-zinc-300">Multi-File Architect Mode</p>
                <p className="text-[11px] text-zinc-500">
                  Describe a feature across multiple files. Proposed files open
                  in a diff review queue before touching your workspace.
                </p>
              </>
            ) : (
              <>
                <Sparkles className="h-7 w-7 text-zinc-700" />
                <p className="text-zinc-400">
                  Ask about{" "}
                  <code className="font-mono text-zinc-200">
                    {activeFile?.path ?? "your code"}
                  </code>
                  , request refactors, or diagnose errors.
                </p>
                <p className="text-[11px] text-zinc-600">
                  Suggested edits open in Monaco Diff Preview before applying.
                </p>
              </>
            )}
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === "user") {
              return (
                <div key={msg.id} className="flex flex-col items-end gap-1">
                  {msg.retryCount && (
                    <span className="rounded-full border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 font-mono text-[9px] text-rose-200">
                      Fix attempt {msg.retryCount}/{MAX_FIX_ATTEMPTS}
                    </span>
                  )}
                  {!msg.retryCount && msg.mode === "architect" && (
                    <span className="rounded-full border border-violet-500/35 bg-violet-500/15 px-2 py-0.5 font-mono text-[9px] text-violet-200">
                      Architect
                    </span>
                  )}
                  <div className="max-w-[90%] whitespace-pre-wrap break-words rounded-lg bg-blue-600/20 px-3 py-2 text-zinc-100 ring-1 ring-blue-500/30">
                    {msg.content}
                  </div>
                </div>
              );
            }

            const segments = parseAnswerSegments(msg.content);
            const targetPath = msg.targetFilePath ?? activeFile?.path ?? null;
            const proposedFiles = msg.proposedFiles ?? [];
            const hasProposedFiles = proposedFiles.length > 0;
            const canReviewPrimary =
              !hasProposedFiles &&
              Boolean(msg.extractedCode) &&
              Boolean(targetPath) &&
              !isStreaming;
            let codeBlockIdx = -1;

            return (
              <div
                key={msg.id}
                className={`space-y-2 rounded-lg border px-3 py-2 ${
                  msg.error
                    ? "border-rose-500/40 bg-rose-950/25 text-rose-200"
                    : "border-zinc-800 bg-zinc-900/60 text-zinc-200"
                }`}
              >
                {msg.retryCount && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 font-mono text-[9px] text-rose-300">
                      Fix attempt {msg.retryCount}/{MAX_FIX_ATTEMPTS}
                    </span>
                  </div>
                )}

                {msg.thinking && msg.thinking.trim().length > 0 && (
                  <details className="rounded border border-zinc-800/80 bg-zinc-950/70 px-2 py-1 text-[11px] text-zinc-400">
                    <summary className="cursor-pointer select-none font-medium text-zinc-500 hover:text-zinc-300">
                      Reasoning
                    </summary>
                    <pre className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-zinc-500">
                      {msg.thinking}
                    </pre>
                  </details>
                )}

                {/* Proposed Multi-File Checklist */}
                {!msg.error && hasProposedFiles && (
                  <div className="space-y-1.5 rounded-md border border-violet-500/30 bg-violet-950/20 p-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold tracking-wider text-violet-200 uppercase">
                        Proposed Changes ({proposedFiles.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => onReviewProposedFiles(proposedFiles, 0)}
                        disabled={isStreaming}
                        className="inline-flex items-center gap-1 rounded bg-violet-600 px-2 py-0.5 text-[10px] font-medium text-white transition-colors hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <GitCompare className="h-3 w-3" />
                        Review {proposedFiles.length}{" "}
                        {proposedFiles.length === 1 ? "Change" : "Changes"}
                      </button>
                    </div>
                    <ul className="space-y-1">
                      {proposedFiles.map((file, fileIdx) => {
                        const isNew = !(file.path in vfs);
                        return (
                          <li key={file.path}>
                            <button
                              type="button"
                              onClick={() =>
                                onReviewProposedFiles(proposedFiles, fileIdx)
                              }
                              disabled={isStreaming}
                              className="flex w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left transition-colors hover:bg-zinc-900/70 disabled:opacity-60"
                            >
                              <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-zinc-200">
                                {isNew ? (
                                  <FilePlus2 className="h-3 w-3 shrink-0 text-emerald-400" />
                                ) : (
                                  <FilePenLine className="h-3 w-3 shrink-0 text-amber-400" />
                                )}
                                <span className="truncate">{file.path}</span>
                              </span>
                              <span
                                className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[9px] font-medium ${
                                  isNew
                                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                                    : "border-amber-500/40 bg-amber-500/15 text-amber-200"
                                }`}
                              >
                                {isNew ? "New" : "Modified"}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}

                {msg.error && (
                  <div className="flex items-start gap-1.5 text-rose-300">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="whitespace-pre-wrap break-words">
                      {msg.content}
                    </span>
                  </div>
                )}

                {!msg.error && segments.length === 0 && isStreaming && (
                  <div className="flex items-center gap-2 text-zinc-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-400" />
                    <span>
                      {msg.thinking ? "Drafting reply…" : "Thinking…"}
                    </span>
                  </div>
                )}

                {!msg.error &&
                  segments.map((seg, idx) => {
                    if (seg.type === "text") {
                      return (
                        <p
                          key={idx}
                          className="whitespace-pre-wrap break-words leading-relaxed"
                        >
                          {seg.value}
                        </p>
                      );
                    }

                    codeBlockIdx += 1;
                    const copyKey = `${msg.id}-${codeBlockIdx}`;
                    const isMermaid = seg.language.toLowerCase() === "mermaid";

                    return (
                      <div
                        key={idx}
                        className="overflow-hidden rounded-md border border-zinc-800 bg-zinc-950"
                      >
                        <div className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/90 px-2 py-1">
                          <span className="font-mono text-[10px] text-zinc-400">
                            {seg.language}
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                void handleCopyCode(copyKey, seg.value)
                              }
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                            >
                              {copiedKey === copyKey ? (
                                <>
                                  <Check className="h-3 w-3 text-emerald-400" />
                                  Copied
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" />
                                  Copy
                                </>
                              )}
                            </button>
                            {isMermaid ? (
                              <button
                                type="button"
                                onClick={() => onOpenDiagram(seg.value)}
                                className="inline-flex items-center gap-1 rounded bg-violet-600/20 px-1.5 py-0.5 text-[10px] font-medium text-violet-200 transition-colors hover:bg-violet-600/35"
                              >
                                <Network className="h-3 w-3" />
                                Open in Diagram View
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  if (!targetPath) return;
                                  onReviewDiff(
                                    targetPath,
                                    seg.value,
                                    msg.fromErrorFix
                                  );
                                }}
                                disabled={!targetPath}
                                title={
                                  targetPath
                                    ? `Review diff against ${targetPath}`
                                    : "Open a file to review diff"
                                }
                                className="inline-flex items-center gap-1 rounded bg-blue-600/20 px-1.5 py-0.5 text-[10px] font-medium text-blue-300 transition-colors hover:bg-blue-600/35 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <GitCompare className="h-3 w-3" />
                                Review Diff
                              </button>
                            )}
                          </div>
                        </div>
                        <pre className="overflow-x-auto p-2.5 font-mono text-[11px] leading-relaxed text-zinc-100">
                          {seg.value}
                        </pre>
                      </div>
                    );
                  })}

                {!msg.error && msg.mermaidCode && !isStreaming && (
                  <button
                    type="button"
                    onClick={() => onOpenDiagram(msg.mermaidCode ?? "")}
                    className="flex w-full items-center justify-center gap-1.5 rounded-md border border-violet-500/40 bg-violet-600/20 px-2.5 py-1.5 text-[11px] font-medium text-violet-200 transition-colors hover:bg-violet-600/35"
                  >
                    <Network className="h-3.5 w-3.5" />
                    Open in Diagram View
                  </button>
                )}

                {!msg.error && canReviewPrimary && msg.extractedCode && targetPath && (
                  <button
                    type="button"
                    onClick={() =>
                      onReviewDiff(
                        targetPath,
                        msg.extractedCode ?? "",
                        msg.fromErrorFix
                      )
                    }
                    className="flex w-full items-center justify-center gap-1.5 rounded-md border border-blue-500/40 bg-blue-600/20 px-2.5 py-1.5 text-[11px] font-medium text-blue-200 transition-colors hover:bg-blue-600/35"
                  >
                    <GitCompare className="h-3.5 w-3.5" />
                    Review Diff in Editor ({targetPath})
                  </button>
                )}

                {msg.providerLabel && (
                  <div className="pt-0.5 text-right font-mono text-[9px] text-zinc-600">
                    {msg.providerLabel}
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={scrollEndRef} />
      </div>

      {/* Fix Error Banner */}
      {hasRunError && (
        <div className="border-t border-rose-500/30 bg-rose-950/25 px-3 py-2">
          {canRetryFix ? (
            <button
              type="button"
              onClick={onRequestFixError}
              disabled={isStreaming || !activeFile}
              className="flex w-full items-center justify-center gap-1.5 rounded-md bg-rose-600/90 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Wrench className="h-3.5 w-3.5" />
              {fixAttemptCount > 0
                ? `Retry Fix with AI (Attempt ${nextFixAttempt}/${MAX_FIX_ATTEMPTS})`
                : `Fix Error with AI (Attempt 1/${MAX_FIX_ATTEMPTS})`}
            </button>
          ) : (
            <div className="flex items-center justify-center gap-1.5 rounded-md border border-rose-500/30 bg-zinc-900/80 px-3 py-1.5 text-[11px] text-rose-300">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              Max fix attempts reached ({MAX_FIX_ATTEMPTS}/{MAX_FIX_ATTEMPTS})
            </div>
          )}
        </div>
      )}

      {/* Prompt Input */}
      <form
        onSubmit={handleSubmit}
        className="border-t border-zinc-800 bg-zinc-950 p-2.5"
      >
        <div className="flex flex-col gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 p-2 focus-within:border-blue-500/70">
          <textarea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={handleKeyDown}
            rows={2}
            placeholder={
              mode === "architect"
                ? "Plan multi-file changes across the workspace…"
                : activeFile
                  ? `Ask about ${activeFile.path}…`
                  : "Ask a coding question…"
            }
            aria-label="AI prompt"
            className="resize-none bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-zinc-500">
              Enter to send · Shift+Enter newline
            </span>
            {isStreaming ? (
              <button
                type="button"
                onClick={handleStop}
                className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2 py-1 text-[11px] font-medium text-zinc-200 transition-colors hover:bg-zinc-700"
              >
                <Square className="h-3 w-3 fill-current" />
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!prompt.trim()}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  mode === "architect"
                    ? "bg-violet-600 hover:bg-violet-500"
                    : "bg-blue-600 hover:bg-blue-500"
                }`}
              >
                <Send className="h-3 w-3" />
                {mode === "architect" ? "Architect" : "Send"}
              </button>
            )}
          </div>
        </div>
      </form>
    </aside>
  );
}
