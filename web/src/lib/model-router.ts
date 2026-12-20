/**
 * Server-side Pluggable Model Router (Ollama | Groq | OpenRouter).
 * SECURITY: Import runtime functions only from server code (API routes / server actions).
 */

export type ModelProviderId = "ollama" | "groq" | "openrouter";
export type ModelProvider = ModelProviderId;
export type ChatRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface ByokKeys {
  groqApiKey?: string;
  openrouterApiKey?: string;
}

export interface ProviderSummary {
  id: ModelProviderId;
  label: string;
  defaultModel: string;
  available: boolean;
}

export interface ProvidersResponse {
  ollama: boolean;
  groq: boolean;
  openrouter: boolean;
  isVercel: boolean;
  defaultProvider: ModelProviderId;
  modelsByProvider: Record<ModelProviderId, string[]>;
}

export interface ChatCompletionParams {
  provider?: ModelProviderId;
  model?: string;
  messages: ChatMessage[];
  systemPrompt: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  byok?: ByokKeys;
}

export interface NormalizedChatResponse {
  provider: ModelProviderId;
  model: string;
  content: string;
  thinking?: string;
  fallbackUsed?: boolean;
  fallbackReason?: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
}

export type RouterErrorCode =
  | "rate_limited"
  | "timeout"
  | "unavailable"
  | "auth"
  | "bad_request"
  | "aborted"
  | "unknown";

export type StreamChunk =
  | {
      type: "start";
      id: string;
      providerId: ModelProviderId;
      model: string;
      fallbackUsed?: boolean;
      fallbackReason?: string;
    }
  | { type: "thinking"; text: string }
  | { type: "delta"; text: string }
  | { type: "usage"; promptTokens: number; completionTokens: number }
  | {
      type: "error";
      code: RouterErrorCode;
      message: string;
      retryable: boolean;
    }
  | { type: "done"; finishReason: "stop" | "length" | "abort" | "error" };

export class ModelRouterError extends Error {
  readonly code: RouterErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;

  constructor(
    code: RouterErrorCode,
    message: string,
    httpStatus: number,
    retryable = false
  ) {
    super(message);
    this.name = "ModelRouterError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryable = retryable;
  }
}

export const ALLOWED_PROVIDERS: ReadonlySet<string> = new Set<ModelProviderId>([
  "ollama",
  "groq",
  "openrouter",
]);

export const OLLAMA_MODELS = [
  "codexity-coder",
  "qwen2.5-coder:1.5b",
  "qwen3:8b",
] as const;

export const GROQ_MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "qwen/qwen3.8-27b",
] as const;

export const OPENROUTER_MODELS = [
  "openrouter/free",
  "google/gemma-4-31b-it:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
] as const;

export function isValidProviderId(value: unknown): value is ModelProviderId {
  return typeof value === "string" && ALLOWED_PROVIDERS.has(value);
}

export function isRunningOnVercel(): boolean {
  return process.env.VERCEL === "1";
}

export function getOllamaBaseUrl(): string {
  return (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(
    /\/+$/,
    ""
  );
}

export function getDefaultModel(provider: ModelProviderId): string {
  switch (provider) {
    case "ollama":
      return process.env.OLLAMA_MODEL?.trim() || "qwen3:8b";
    case "groq":
      return process.env.GROQ_MODEL?.trim() || GROQ_MODELS[0];
    case "openrouter":
      return process.env.OPENROUTER_MODEL?.trim() || OPENROUTER_MODELS[0];
  }
}

export function getDefaultProvider(): ModelProviderId {
  const isVercel = isRunningOnVercel();
  if (!isVercel) return "ollama";
  if (process.env.GROQ_API_KEY?.trim()) return "groq";
  if (process.env.OPENROUTER_API_KEY?.trim()) return "openrouter";
  return "groq";
}

export function getContextCharBudget(provider: ModelProviderId): number {
  switch (provider) {
    case "groq":
      return 6_500;
    case "ollama":
      return 12_000;
    case "openrouter":
      return 14_000;
  }
}

export function getProviderDirectory(): ProvidersResponse {
  const isVercel = isRunningOnVercel();
  return {
    ollama: !isVercel,
    groq: Boolean(process.env.GROQ_API_KEY?.trim()),
    openrouter: Boolean(process.env.OPENROUTER_API_KEY?.trim()),
    isVercel,
    defaultProvider: getDefaultProvider(),
    modelsByProvider: {
      ollama: Array.from(new Set([getDefaultModel("ollama"), ...OLLAMA_MODELS])),
      groq: [...GROQ_MODELS],
      openrouter: [...OPENROUTER_MODELS],
    },
  };
}

export function getAvailableProviders(): ProviderSummary[] {
  const dir = getProviderDirectory();
  return [
    {
      id: "ollama",
      label: "Ollama (Local)",
      defaultModel: getDefaultModel("ollama"),
      available: dir.ollama,
    },
    {
      id: "groq",
      label: "Groq Cloud",
      defaultModel: getDefaultModel("groq"),
      available: dir.groq,
    },
    {
      id: "openrouter",
      label: "OpenRouter",
      defaultModel: getDefaultModel("openrouter"),
      available: dir.openrouter,
    },
  ];
}

function resolveCloudApiKey(
  provider: "groq" | "openrouter",
  byok?: ByokKeys
): string {
  if (provider === "groq") {
    return byok?.groqApiKey?.trim() || process.env.GROQ_API_KEY?.trim() || "";
  }
  return (
    byok?.openrouterApiKey?.trim() ||
    process.env.OPENROUTER_API_KEY?.trim() ||
    ""
  );
}

function buildCombinedMessages(
  messages: ChatMessage[],
  systemPrompt: string,
  provider: ModelProviderId
): ChatMessage[] {
  const budget = getContextCharBudget(provider);
  const out: ChatMessage[] = [];

  if (systemPrompt.trim()) {
    const trimmedSystem =
      systemPrompt.length > budget + 2_500
        ? `${systemPrompt.slice(0, budget + 2_500)}\n\n[Truncated to fit ${provider} token budget]`
        : systemPrompt;
    out.push({ role: "system", content: trimmedSystem });
  }

  const maxHistory = provider === "groq" ? 8 : 16;
  const maxMsgChars = provider === "groq" ? 3_500 : 12_000;
  for (const m of messages.slice(-maxHistory)) {
    if (!m.content) continue;
    out.push({
      role: m.role,
      content:
        m.content.length > maxMsgChars
          ? `${m.content.slice(0, maxMsgChars)}\n... [truncated]`
          : m.content,
    });
  }

  return out;
}

function splitInlineThinking(
  rawContent: string,
  externalThinking?: string
): { content: string; thinking?: string } {
  const thinkingParts: string[] = [];
  if (externalThinking?.trim()) {
    thinkingParts.push(externalThinking.trim());
  }

  let cleaned = rawContent || "";
  cleaned = cleaned.replace(/<think>([\s\S]*?)<\/think>/gi, (_, inner: string) => {
    if (inner?.trim()) thinkingParts.push(inner.trim());
    return "";
  });

  const unclosedIdx = cleaned.toLowerCase().indexOf("<think>");
  if (unclosedIdx !== -1) {
    const trailing = cleaned.slice(unclosedIdx + "<think>".length).trim();
    if (trailing) thinkingParts.push(trailing);
    cleaned = cleaned.slice(0, unclosedIdx);
  }

  const thinking = thinkingParts.join("\n\n").trim();
  return {
    content: cleaned.trim(),
    ...(thinking ? { thinking } : {}),
  };
}

function combineSignals(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  return AbortSignal.any([externalSignal, timeoutSignal]);
}

function mapFetchError(
  err: unknown,
  provider: ModelProviderId,
  externalSignal?: AbortSignal
): ModelRouterError {
  if (externalSignal?.aborted) {
    return new ModelRouterError("aborted", "Request cancelled.", 499, false);
  }
  if (err instanceof ModelRouterError) return err;
  if (err instanceof Error && err.name === "TimeoutError") {
    return new ModelRouterError(
      "timeout",
      `${provider} timed out while generating a response.`,
      504,
      true
    );
  }
  const msg =
    provider === "ollama"
      ? isRunningOnVercel()
        ? "Local Ollama is disabled on Vercel. Open Settings (gear icon) and select Groq or OpenRouter."
        : `Could not reach Ollama at ${getOllamaBaseUrl()}. Make sure Ollama is running (ollama serve).`
      : `Could not connect to ${provider}. Check your network or switch providers in Settings.`;
  return new ModelRouterError("unavailable", msg, 503, true);
}

function buildCloudRequest(
  provider: "groq" | "openrouter",
  apiKey: string,
  model: string,
  messages: ChatMessage[],
  temperature: number,
  maxTokens: number | undefined,
  stream: boolean
): { url: string; headers: Record<string, string>; body: string } {
  const url =
    provider === "groq"
      ? "https://api.groq.com/openai/v1/chat/completions"
      : "https://openrouter.ai/api/v1/chat/completions";

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };

  if (provider === "openrouter") {
    headers["HTTP-Referer"] =
      process.env.NEXT_PUBLIC_APP_URL || "https://codexity.vercel.app";
    headers["X-Title"] = "Codexity";
  }

  const payload: Record<string, unknown> = {
    model,
    messages,
    temperature,
    stream,
  };
  if (typeof maxTokens === "number") {
    payload.max_tokens = maxTokens;
  }

  return { url, headers, body: JSON.stringify(payload) };
}

async function parseUpstreamHttpError(
  res: Response,
  provider: "groq" | "openrouter"
): Promise<ModelRouterError> {
  const label = provider === "groq" ? "Groq" : "OpenRouter";
  const raw = await res.text().catch(() => "");
  let detail = raw.slice(0, 220);
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    if (parsed.error?.message) detail = parsed.error.message;
  } catch {
    // keep raw slice
  }

  if (res.status === 429) {
    return new ModelRouterError(
      "rate_limited",
      `${label} free-tier rate limit reached (HTTP 429). Open Settings (gear icon) to plug in your own free Groq or OpenRouter key, or try again shortly.`,
      429,
      true
    );
  }
  if (res.status === 401 || res.status === 403) {
    return new ModelRouterError(
      "auth",
      `${label} rejected the API key (HTTP ${res.status}). Check your key in Settings (gear icon).`,
      401,
      false
    );
  }
  if (res.status >= 500) {
    return new ModelRouterError(
      "unavailable",
      `${label} is temporarily unavailable (HTTP ${res.status}).`,
      503,
      true
    );
  }
  return new ModelRouterError(
    "bad_request",
    `${label} error (HTTP ${res.status}): ${detail || "Bad request"}`,
    res.status,
    false
  );
}

async function fetchOllamaOnce(
  model: string,
  messages: ChatMessage[],
  temperature: number,
  maxTokens: number | undefined,
  stream: boolean,
  signal?: AbortSignal
): Promise<Response> {
  const baseUrl = getOllamaBaseUrl();
  if (
    isRunningOnVercel() &&
    (baseUrl.includes("127.0.0.1") || baseUrl.includes("localhost"))
  ) {
    throw new ModelRouterError(
      "unavailable",
      "Local Ollama is not available on Vercel. Switch to Groq or OpenRouter in Settings (gear icon).",
      503,
      false
    );
  }

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages,
        stream,
        options: {
          temperature,
          ...(typeof maxTokens === "number" ? { num_predict: maxTokens } : {}),
        },
      }),
      signal: combineSignals(signal, 55_000),
    });
  } catch (err) {
    throw mapFetchError(err, "ollama", signal);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new ModelRouterError(
      res.status >= 500 ? "unavailable" : "bad_request",
      `Ollama error (HTTP ${res.status}): ${text.slice(0, 200)}`,
      res.status >= 500 ? 503 : res.status,
      res.status >= 500
    );
  }

  return res;
}

async function fetchCloudWithFailover(
  primaryProvider: "groq" | "openrouter",
  primaryModel: string,
  params: ChatCompletionParams,
  stream: boolean
): Promise<{
  res: Response;
  provider: "groq" | "openrouter";
  model: string;
  fallbackUsed: boolean;
  fallbackReason?: string;
}> {
  const temperature = params.temperature ?? 0.2;
  const primaryKey = resolveCloudApiKey(primaryProvider, params.byok);
  const fallbackProvider: "groq" | "openrouter" =
    primaryProvider === "groq" ? "openrouter" : "groq";
  const fallbackKey = resolveCloudApiKey(fallbackProvider, params.byok);

  const tryProvider = async (
    prov: "groq" | "openrouter",
    apiKey: string,
    mdl: string
  ): Promise<Response> => {
    if (!apiKey) {
      const label = prov === "groq" ? "Groq" : "OpenRouter";
      throw new ModelRouterError(
        "auth",
        `${label} API key is not configured. Open Settings (gear icon) to add your own free key.`,
        401,
        true
      );
    }
    const combined = buildCombinedMessages(
      params.messages,
      params.systemPrompt,
      prov
    );
    const req = buildCloudRequest(
      prov,
      apiKey,
      mdl,
      combined,
      temperature,
      params.maxTokens,
      stream
    );
    let res: Response;
    try {
      res = await fetch(req.url, {
        method: "POST",
        headers: req.headers,
        body: req.body,
        signal: combineSignals(params.signal, 55_000),
      });
    } catch (err) {
      throw mapFetchError(err, prov, params.signal);
    }
    if (!res.ok) {
      throw await parseUpstreamHttpError(res, prov);
    }
    return res;
  };

  try {
    const res = await tryProvider(primaryProvider, primaryKey, primaryModel);
    return {
      res,
      provider: primaryProvider,
      model: primaryModel,
      fallbackUsed: false,
    };
  } catch (err) {
    const routerErr =
      err instanceof ModelRouterError
        ? err
        : mapFetchError(err, primaryProvider, params.signal);

    const shouldFailover =
      (routerErr.httpStatus === 429 ||
        routerErr.httpStatus === 503 ||
        routerErr.httpStatus === 504 ||
        routerErr.code === "auth") &&
      Boolean(fallbackKey) &&
      !params.signal?.aborted;

    if (!shouldFailover) {
      throw routerErr;
    }

    const fallbackModel = getDefaultModel(fallbackProvider);
    const res = await tryProvider(fallbackProvider, fallbackKey, fallbackModel);
    return {
      res,
      provider: fallbackProvider,
      model: fallbackModel,
      fallbackUsed: true,
      fallbackReason: `Switched from ${primaryProvider} to ${fallbackProvider} (${routerErr.code}).`,
    };
  }
}

export async function routeChatCompletion(
  params: ChatCompletionParams
): Promise<NormalizedChatResponse> {
  const provider = params.provider ?? getDefaultProvider();
  const model = params.model?.trim() || getDefaultModel(provider);
  const temperature = params.temperature ?? 0.2;

  if (provider === "ollama") {
    const combined = buildCombinedMessages(
      params.messages,
      params.systemPrompt,
      "ollama"
    );
    const res = await fetchOllamaOnce(
      model,
      combined,
      temperature,
      params.maxTokens,
      false,
      params.signal
    );
    const data = (await res.json()) as {
      message?: { content?: string; thinking?: string };
      prompt_eval_count?: number;
      eval_count?: number;
    };
    const split = splitInlineThinking(
      data.message?.content ?? "",
      data.message?.thinking
    );
    return {
      provider: "ollama",
      model,
      content: split.content,
      thinking: split.thinking,
      fallbackUsed: false,
      ...(typeof data.prompt_eval_count === "number" ||
      typeof data.eval_count === "number"
        ? {
            usage: {
              promptTokens: data.prompt_eval_count,
              completionTokens: data.eval_count,
            },
          }
        : {}),
    };
  }

  const {
    res,
    provider: usedProvider,
    model: usedModel,
    fallbackUsed,
    fallbackReason,
  } = await fetchCloudWithFailover(provider, model, params, false);

  const data = (await res.json()) as {
    choices?: Array<{
      message?: {
        content?: string | null;
        thinking?: string | null;
        reasoning?: string | null;
        reasoning_content?: string | null;
      };
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };

  const msg = data.choices?.[0]?.message;
  const split = splitInlineThinking(
    msg?.content ?? "",
    msg?.thinking || msg?.reasoning || msg?.reasoning_content || undefined
  );

  return {
    provider: usedProvider,
    model: usedModel,
    content: split.content,
    thinking: split.thinking,
    fallbackUsed,
    fallbackReason,
    ...(data.usage
      ? {
          usage: {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
          },
        }
      : {}),
  };
}

class InlineThinkSplitter {
  private insideThink = false;
  private buffer = "";

  push(text: string): Array<{ kind: "thinking" | "delta"; text: string }> {
    const out: Array<{ kind: "thinking" | "delta"; text: string }> = [];
    this.buffer += text;

    while (this.buffer.length > 0) {
      const lower = this.buffer.toLowerCase();
      if (!this.insideThink) {
        const idx = lower.indexOf("<think>");
        if (idx !== -1) {
          if (idx > 0) out.push({ kind: "delta", text: this.buffer.slice(0, idx) });
          this.buffer = this.buffer.slice(idx + "<think>".length);
          this.insideThink = true;
          continue;
        }
        const safeLen = this.safePrefixLen(lower, "<think>");
        if (safeLen > 0) {
          out.push({ kind: "delta", text: this.buffer.slice(0, safeLen) });
          this.buffer = this.buffer.slice(safeLen);
        }
        break;
      } else {
        const idx = lower.indexOf("</think>");
        if (idx !== -1) {
          if (idx > 0) {
            out.push({ kind: "thinking", text: this.buffer.slice(0, idx) });
          }
          this.buffer = this.buffer.slice(idx + "</think>".length);
          this.insideThink = false;
          continue;
        }
        const safeLen = this.safePrefixLen(lower, "</think>");
        if (safeLen > 0) {
          out.push({ kind: "thinking", text: this.buffer.slice(0, safeLen) });
          this.buffer = this.buffer.slice(safeLen);
        }
        break;
      }
    }

    return out;
  }

  flush(): Array<{ kind: "thinking" | "delta"; text: string }> {
    if (!this.buffer) return [];
    const text = this.buffer;
    this.buffer = "";
    return [{ kind: this.insideThink ? "thinking" : "delta", text }];
  }

  private safePrefixLen(lower: string, tag: string): number {
    for (let keep = Math.min(tag.length - 1, lower.length); keep > 0; keep--) {
      if (tag.startsWith(lower.slice(lower.length - keep))) {
        return lower.length - keep;
      }
    }
    return lower.length;
  }
}

export async function* streamChatCompletion(
  params: ChatCompletionParams
): AsyncGenerator<StreamChunk, void, void> {
  const provider = params.provider ?? getDefaultProvider();
  const model = params.model?.trim() || getDefaultModel(provider);
  const temperature = params.temperature ?? 0.2;
  const runId = `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const splitter = new InlineThinkSplitter();

  try {
    if (provider === "ollama") {
      const combined = buildCombinedMessages(
        params.messages,
        params.systemPrompt,
        "ollama"
      );
      const res = await fetchOllamaOnce(
        model,
        combined,
        temperature,
        params.maxTokens,
        true,
        params.signal
      );

      yield {
        type: "start",
        id: runId,
        providerId: "ollama",
        model,
        fallbackUsed: false,
      };

      const reader = res.body?.getReader();
      if (!reader) {
        yield { type: "done", finishReason: "stop" };
        return;
      }

      const decoder = new TextDecoder();
      let lineBuf = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        lineBuf += decoder.decode(value, { stream: true });
        const lines = lineBuf.split("\n");
        lineBuf = lines.pop() ?? "";

        for (const rawLine of lines) {
          const trimmed = rawLine.trim();
          if (!trimmed) continue;
          let obj: {
            message?: { content?: string; thinking?: string };
            done?: boolean;
            prompt_eval_count?: number;
            eval_count?: number;
          };
          try {
            obj = JSON.parse(trimmed);
          } catch {
            continue;
          }

          if (obj.message?.thinking) {
            yield { type: "thinking", text: obj.message.thinking };
          }
          if (obj.message?.content) {
            for (const part of splitter.push(obj.message.content)) {
              yield { type: part.kind, text: part.text };
            }
          }
          if (
            obj.done &&
            typeof obj.prompt_eval_count === "number" &&
            typeof obj.eval_count === "number"
          ) {
            yield {
              type: "usage",
              promptTokens: obj.prompt_eval_count,
              completionTokens: obj.eval_count,
            };
          }
        }
      }

      for (const part of splitter.flush()) {
        yield { type: part.kind, text: part.text };
      }
      yield { type: "done", finishReason: "stop" };
      return;
    }

    const {
      res,
      provider: usedProvider,
      model: usedModel,
      fallbackUsed,
      fallbackReason,
    } = await fetchCloudWithFailover(provider, model, params, true);

    yield {
      type: "start",
      id: runId,
      providerId: usedProvider,
      model: usedModel,
      fallbackUsed,
      fallbackReason,
    };

    const reader = res.body?.getReader();
    if (!reader) {
      yield { type: "done", finishReason: "stop" };
      return;
    }

    const decoder = new TextDecoder();
    let sseBuf = "";
    let finishReason: "stop" | "length" = "stop";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });
      const lines = sseBuf.split("\n");
      sseBuf = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;

        let parsed: {
          choices?: Array<{
            delta?: {
              content?: string | null;
              thinking?: string | null;
              reasoning?: string | null;
              reasoning_content?: string | null;
            };
            finish_reason?: string | null;
          }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }

        const choice = parsed.choices?.[0];
        const delta = choice?.delta;
        const thinkChunk =
          delta?.thinking || delta?.reasoning || delta?.reasoning_content;
        if (thinkChunk) {
          yield { type: "thinking", text: thinkChunk };
        }
        if (delta?.content) {
          for (const part of splitter.push(delta.content)) {
            yield { type: part.kind, text: part.text };
          }
        }
        if (choice?.finish_reason === "length") {
          finishReason = "length";
        }
        if (
          parsed.usage &&
          typeof parsed.usage.prompt_tokens === "number" &&
          typeof parsed.usage.completion_tokens === "number"
        ) {
          yield {
            type: "usage",
            promptTokens: parsed.usage.prompt_tokens,
            completionTokens: parsed.usage.completion_tokens,
          };
        }
      }
    }

    for (const part of splitter.flush()) {
      yield { type: part.kind, text: part.text };
    }
    yield { type: "done", finishReason };
  } catch (err) {
    const routerErr =
      err instanceof ModelRouterError
        ? err
        : mapFetchError(err, provider, params.signal);
    if (routerErr.code === "aborted") {
      yield { type: "done", finishReason: "abort" };
      return;
    }
    yield {
      type: "error",
      code: routerErr.code,
      message: routerErr.message,
      retryable: routerErr.retryable,
    };
    yield { type: "done", finishReason: "error" };
  }
}
