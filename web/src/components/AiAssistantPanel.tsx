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
  Check,
  Copy,
  GitCompare,
  Loader2,
  PanelRightClose,
  Send,
  Sparkles,
  Square,
  Trash2,
  Wrench,
} from "lucide-react";
import { parseAiResponse } from "@/lib/ai-response";
import type { RunResponse } from "@/lib/compilers";
import type { VfsFile } from "@/types/vfs";

export const MAX_FIX_ATTEMPTS = 3 as const;

type ProviderId = "ollama" | "groq" | "openrouter";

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
  extractedCode?: string | null;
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
  activeFile: VfsFile | null;
  onReviewDiff: (
    path: string,
    modifiedCode: string,
    fromErrorFix?: boolean
  ) => void;
  latestRun: {
    result: RunResponse | null;
    error: string | null;
    filePath: string | null;
  };
  fixAttemptCount: number;
  fixRequest: FixRequest | null;
  onRequestFixError: () => void;
}

type ContentSegment =
  | { type: "text"; value: string }
  | { type: "code"; language: string; value: string };

function parseAnswerSegments(answer: string): ContentSegment[] {
  const segments: ContentSegment[] = [];
  const fenceRegex = /```([a-zA-Z0-9_+#.-]*)\r?\n([\s\S]*?)(?:```|$)/g;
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
  activeFile,
  onReviewDiff,
  latestRun,
  fixAttemptCount,
  fixRequest,
  onRequestFixError,
}: AiAssistantPanelProps) {
  const [messages, setMessages] = useState<UiChatMessage[]>([]);
  const [prompt, setPrompt] = useState("");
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
  const activeFileRef = useRef<VfsFile | null>(activeFile);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    activeFileRef.current = activeFile;
  }, [activeFile]);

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
    () => providers.filter((p) => p.available),
    [providers]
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
      }
    ) => {
      const trimmed = userText.trim();
      if (!trimmed || abortRef.current !== null) return;

      const fileForRequest =
        options?.fileOverride !== undefined
          ? options.fileOverride
          : activeFileRef.current;
      const fromErrorFix = Boolean(options?.errorContext);

      const userId = nextIdRef.current++;
      const assistantId = nextIdRef.current++;

      const historyPayload = [
        ...messagesRef.current
          .filter((m) => !m.error && m.content.trim() !== "")
          .map((m) => ({ role: m.role, content: m.content })),
        { role: "user" as const, content: trimmed },
      ];

      setMessages((prev) => [
        ...prev,
        {
          id: userId,
          role: "user",
          content: trimmed,
          fromErrorFix,
          retryCount: options?.retryCount,
        },
        {
          id: assistantId,
          role: "assistant",
          content: "",
          thinking: "",
          extractedCode: null,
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
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            messages: historyPayload,
            provider: selectedProvider,
            model: activeModel,
            stream: true,
            activeFile: fileForRequest
              ? {
                  path: fileForRequest.path,
                  language: fileForRequest.language,
                  content: fileForRequest.content,
                }
              : undefined,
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
          // Normalized JSON contract: { answer, thinking, extractedCode, provider, model }
          const data = (await response.json()) as {
            provider?: ProviderId;
            model?: string;
            answer?: string;
            content?: string;
            thinking?: string;
            extractedCode?: string | null;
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
    [selectedProvider, activeModel]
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
    if (meta) setActiveModel(meta.defaultModel);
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

      {/* Provider / Model Badge */}
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800/60 bg-zinc-900/40 px-3 py-1.5">
        <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-300">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
          <span className="truncate">
            {selectedProvider} · {activeModel}
          </span>
        </span>

        {availableProviders.length > 1 && (
          <select
            value={selectedProvider}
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

      {/* Messages */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3 text-xs">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-zinc-500">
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
                  <div className="max-w-[90%] whitespace-pre-wrap break-words rounded-lg bg-blue-600/20 px-3 py-2 text-zinc-100 ring-1 ring-blue-500/30">
                    {msg.content}
                  </div>
                </div>
              );
            }

            const segments = parseAnswerSegments(msg.content);
            const targetPath = msg.targetFilePath ?? activeFile?.path ?? null;
            const canReviewPrimary =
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
                          </div>
                        </div>
                        <pre className="overflow-x-auto p-2.5 font-mono text-[11px] leading-relaxed text-zinc-100">
                          {seg.value}
                        </pre>
                      </div>
                    );
                  })}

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
              activeFile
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
                className="inline-flex items-center gap-1 rounded bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-3 w-3" />
                Send
              </button>
            )}
          </div>
        </div>
      </form>
    </aside>
  );
}
