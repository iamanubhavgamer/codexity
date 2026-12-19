/**
 * Server-side Pluggable Model Router.
 * Follows ARCHITECTURE.md §5 (providers: ollama | groq | openrouter).
 *
 * SECURITY: Import this module only from server code (API routes / server actions).
 * Never import it in client components.
 */

export type ModelProviderId = "ollama" | "groq" | "openrouter";

export type ChatRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface ProviderSummary {
  id: ModelProviderId;
  label: string;
  defaultModel: string;
  available: boolean;
}

export interface ChatCompletionParams {
  provider?: ModelProviderId;
  model?: string;
  messages: ChatMessage[];
  systemPrompt: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface NormalizedChatResponse {
  provider: ModelProviderId;
  model: string;
  content: string;
  thinking?: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
}

export type StreamChunk =
  | { type: "start"; id: string; providerId: ModelProviderId; model: string }
  | { type: "delta"; text: string }
  | { type: "usage"; promptTokens: number; completionTokens: number }
  | {
      type: "error";
      code:
        | "rate_limited"
        | "timeout"
        | "unavailable"
        | "auth"
        | "bad_request"
        | "aborted"
        | "unknown";
      message: string;
      retryable: boolean;
    }
  | { type: "done"; finishReason: "stop" | "length" | "abort" | "error" };

export class ModelRouterError extends Error {
  readonly code:
    | "rate_limited"
    | "timeout"
    | "unavailable"
    | "auth"
    | "bad_request"
    | "aborted"
    | "unknown";
  readonly httpStatus: number;
  readonly retryable: boolean;

  constructor(
    code: ModelRouterError["code"],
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

const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";
const DEFAULT_OLLAMA_MODEL = "qwen3:8b";
const DEFAULT_GROQ_MODEL = "llama-3.3-70b-versatile";
const DEFAULT_OPENROUTER_MODEL = "qwen/qwen3-coder:free";

const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";

const REQUEST_TIMEOUT_MS = 60_000;

export function isValidProviderId(value: unknown): value is ModelProviderId {
  return typeof value === "string" && ALLOWED_PROVIDERS.has(value);
}

export function getDefaultProvider(): ModelProviderId {
  const configured = process.env.DEFAULT_MODEL_PROVIDER?.trim().toLowerCase();
  if (isValidProviderId(configured)) return configured;
  return "ollama";
}

export function getDefaultModel(provider: ModelProviderId): string {
  switch (provider) {
    case "ollama":
      return process.env.OLLAMA_MODEL?.trim() || DEFAULT_OLLAMA_MODEL;
    case "groq":
      return process.env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL;
    case "openrouter":
      return process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL;
  }
}

/**
 * Returns public metadata about providers (never exposes API keys or internal URLs).
 */
export function getAvailableProviders(): ProviderSummary[] {
  return [
    {
      id: "ollama",
      label: "Ollama (local)",
      defaultModel: getDefaultModel("ollama"),
      available: true,
    },
    {
      id: "groq",
      label: "Groq",
      defaultModel: getDefaultModel("groq"),
      available: Boolean(process.env.GROQ_API_KEY?.trim()),
    },
    {
      id: "openrouter",
      label: "OpenRouter",
      defaultModel: getDefaultModel("openrouter"),
      available: Boolean(process.env.OPENROUTER_API_KEY?.trim()),
    },
  ];
}

function getOllamaBaseUrl(): string {
  const raw = process.env.OLLAMA_BASE_URL?.trim() || DEFAULT_OLLAMA_BASE_URL;
  return raw.replace(/\/+$/, "");
}

function combineSignals(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!callerSignal) return timeoutSignal;
  return AbortSignal.any([callerSignal, timeoutSignal]);
}

function mapFetchError(
  err: unknown,
  provider: ModelProviderId,
  callerSignal?: AbortSignal
): ModelRouterError {
  if (callerSignal?.aborted) {
    return new ModelRouterError("aborted", "Request was cancelled.", 499, false);
  }
  if (err instanceof Error && err.name === "TimeoutError") {
    return new ModelRouterError(
      "timeout",
      `The ${provider} provider timed out while generating a response.`,
      504,
      true
    );
  }
  if (provider === "ollama") {
    return new ModelRouterError(
      "unavailable",
      "Could not connect to the local Ollama service. Ensure Ollama is running and the configured model is pulled.",
      503,
      true
    );
  }
  return new ModelRouterError(
    "unavailable",
    `Failed to reach the ${provider} provider.`,
    502,
    true
  );
}

function mapHttpError(
  status: number,
  provider: ModelProviderId,
  upstreamHint?: string
): ModelRouterError {
  if (status === 429) {
    return new ModelRouterError(
      "rate_limited",
      `Rate limit reached for ${provider}. Please wait and try again.`,
      429,
      true
    );
  }
  if (status === 401 || status === 403) {
    return new ModelRouterError(
      "auth",
      `Authentication failed for ${provider}. Check server API key configuration.`,
      502,
      false
    );
  }
  if (status === 404 && provider === "ollama") {
    return new ModelRouterError(
      "bad_request",
      upstreamHint ||
        `Configured Ollama model was not found. Pull the model in Ollama and retry.`,
      404,
      false
    );
  }
  return new ModelRouterError(
    status >= 500 ? "unavailable" : "bad_request",
    upstreamHint || `${provider} returned HTTP ${status}.`,
    status >= 500 ? 502 : status,
    status >= 500
  );
}

function extractThinking(rawContent: string): {
  content: string;
  thinking?: string;
} {
  const thinkBlocks: string[] = [];
  const cleaned = rawContent
    .replace(/<think>([\s\S]*?)<\/think>/gi, (_match, inner: string) => {
      const trimmed = inner.trim();
      if (trimmed) thinkBlocks.push(trimmed);
      return "";
    })
    .trim();

  if (thinkBlocks.length === 0) {
    return { content: rawContent };
  }
  return {
    content: cleaned,
    thinking: thinkBlocks.join("\n\n"),
  };
}

function resolveUpstreamRequest(params: ChatCompletionParams) {
  const provider: ModelProviderId = params.provider ?? getDefaultProvider();
  const model = params.model?.trim() || getDefaultModel(provider);
  const fullMessages: ChatMessage[] = [
    { role: "system", content: params.systemPrompt },
    ...params.messages.filter((m) => m.role !== "system"),
  ];
  const temperature = params.temperature ?? 0.2;

  if (provider === "ollama") {
    return {
      provider,
      model,
      url: `${getOllamaBaseUrl()}/api/chat`,
      headers: { "Content-Type": "application/json" } as Record<string, string>,
      makeBody: (stream: boolean) => ({
        model,
        messages: fullMessages,
        stream,
        options: {
          temperature,
          ...(params.maxTokens ? { num_predict: params.maxTokens } : {}),
        },
      }),
    };
  }

  const apiKeyEnv = provider === "groq" ? "GROQ_API_KEY" : "OPENROUTER_API_KEY";
  const apiKey = process.env[apiKeyEnv]?.trim();
  if (!apiKey) {
    throw new ModelRouterError(
      "auth",
      `Provider "${provider}" is not configured on the server.`,
      500,
      false
    );
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
  if (provider === "openrouter") {
    headers["X-Title"] = "Codexity";
  }

  return {
    provider,
    model,
    url: provider === "groq" ? GROQ_CHAT_URL : OPENROUTER_CHAT_URL,
    headers,
    makeBody: (stream: boolean) => ({
      model,
      messages: fullMessages,
      stream,
      temperature,
      ...(params.maxTokens ? { max_tokens: params.maxTokens } : {}),
    }),
  };
}

async function readUpstreamErrorMessage(response: Response): Promise<string | undefined> {
  try {
    const data = (await response.json()) as {
      error?: unknown;
      message?: unknown;
    };
    if (typeof data.error === "string") return data.error.slice(0, 300);
    if (
      typeof data.error === "object" &&
      data.error !== null &&
      "message" in data.error &&
      typeof (data.error as { message?: unknown }).message === "string"
    ) {
      return ((data.error as { message: string }).message).slice(0, 300);
    }
    if (typeof data.message === "string") return data.message.slice(0, 300);
  } catch {
    // Ignore non-JSON error bodies.
  }
  return undefined;
}

/**
 * Non-streaming normalized chat completion across Ollama, Groq, and OpenRouter.
 */
export async function routeChatCompletion(
  params: ChatCompletionParams
): Promise<NormalizedChatResponse> {
  const req = resolveUpstreamRequest(params);
  const signal = combineSignals(params.signal, REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(req.url, {
      method: "POST",
      headers: req.headers,
      body: JSON.stringify(req.makeBody(false)),
      signal,
    });
  } catch (err) {
    throw mapFetchError(err, req.provider, params.signal);
  }

  if (!response.ok) {
    const hint = await readUpstreamErrorMessage(response);
    throw mapHttpError(response.status, req.provider, hint);
  }

  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    throw new ModelRouterError(
      "unknown",
      `Provider ${req.provider} returned an invalid JSON response.`,
      502,
      true
    );
  }

  if (req.provider === "ollama") {
    const data = raw as {
      model?: string;
      message?: { content?: string; thinking?: string };
      prompt_eval_count?: number;
      eval_count?: number;
    };
    const rawContent = typeof data.message?.content === "string" ? data.message.content : "";
    const parsed = extractThinking(rawContent);
    const thinking =
      typeof data.message?.thinking === "string" && data.message.thinking.trim()
        ? data.message.thinking.trim()
        : parsed.thinking;

    return {
      provider: req.provider,
      model: data.model || req.model,
      content: parsed.content,
      ...(thinking ? { thinking } : {}),
      usage: {
        promptTokens: data.prompt_eval_count,
        completionTokens: data.eval_count,
      },
    };
  }

  const data = raw as {
    model?: string;
    choices?: { message?: { content?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const rawContent = data.choices?.[0]?.message?.content ?? "";
  const parsed = extractThinking(rawContent);

  return {
    provider: req.provider,
    model: data.model || req.model,
    content: parsed.content,
    ...(parsed.thinking ? { thinking: parsed.thinking } : {}),
    usage: {
      promptTokens: data.usage?.prompt_tokens,
      completionTokens: data.usage?.completion_tokens,
    },
  };
}

/**
 * Streaming chat completion yielding normalized ARCHITECTURE.md §5 StreamChunks.
 * Handles Ollama NDJSON and OpenAI-compatible SSE (Groq / OpenRouter).
 */
export async function* streamChatCompletion(
  params: ChatCompletionParams
): AsyncGenerator<StreamChunk, void, unknown> {
  const id = crypto.randomUUID();
  let req: ReturnType<typeof resolveUpstreamRequest>;

  try {
    req = resolveUpstreamRequest(params);
  } catch (err) {
    const routerErr =
      err instanceof ModelRouterError
        ? err
        : new ModelRouterError("unknown", "Failed to initialize provider.", 500);
    yield {
      type: "error",
      code: routerErr.code,
      message: routerErr.message,
      retryable: routerErr.retryable,
    };
    yield { type: "done", finishReason: "error" };
    return;
  }

  const signal = combineSignals(params.signal, REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(req.url, {
      method: "POST",
      headers: req.headers,
      body: JSON.stringify(req.makeBody(true)),
      signal,
    });
  } catch (err) {
    const routerErr = mapFetchError(err, req.provider, params.signal);
    yield {
      type: "error",
      code: routerErr.code,
      message: routerErr.message,
      retryable: routerErr.retryable,
    };
    yield {
      type: "done",
      finishReason: routerErr.code === "aborted" ? "abort" : "error",
    };
    return;
  }

  if (!response.ok || !response.body) {
    const hint = await readUpstreamErrorMessage(response);
    const routerErr = mapHttpError(response.status, req.provider, hint);
    yield {
      type: "error",
      code: routerErr.code,
      message: routerErr.message,
      retryable: routerErr.retryable,
    };
    yield { type: "done", finishReason: "error" };
    return;
  }

  yield {
    type: "start",
    id,
    providerId: req.provider,
    model: req.model,
  };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;

        if (req.provider === "ollama") {
          let chunk: {
            message?: { content?: string };
            done?: boolean;
            done_reason?: string;
            prompt_eval_count?: number;
            eval_count?: number;
            error?: string;
          };
          try {
            chunk = JSON.parse(line) as typeof chunk;
          } catch {
            continue;
          }

          if (chunk.error) {
            yield {
              type: "error",
              code: "unknown",
              message: chunk.error.slice(0, 300),
              retryable: false,
            };
            yield { type: "done", finishReason: "error" };
            finished = true;
            return;
          }

          if (chunk.message?.content) {
            yield { type: "delta", text: chunk.message.content };
          }

          if (chunk.done) {
            if (
              typeof chunk.prompt_eval_count === "number" &&
              typeof chunk.eval_count === "number"
            ) {
              yield {
                type: "usage",
                promptTokens: chunk.prompt_eval_count,
                completionTokens: chunk.eval_count,
              };
            }
            yield {
              type: "done",
              finishReason: chunk.done_reason === "length" ? "length" : "stop",
            };
            finished = true;
            return;
          }
        } else {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          if (payload === "[DONE]") {
            yield { type: "done", finishReason: "stop" };
            finished = true;
            return;
          }

          let chunk: {
            choices?: {
              delta?: { content?: string };
              finish_reason?: string | null;
            }[];
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };
          try {
            chunk = JSON.parse(payload) as typeof chunk;
          } catch {
            continue;
          }

          const delta = chunk.choices?.[0]?.delta?.content;
          if (delta) {
            yield { type: "delta", text: delta };
          }
          if (
            chunk.usage &&
            typeof chunk.usage.prompt_tokens === "number" &&
            typeof chunk.usage.completion_tokens === "number"
          ) {
            yield {
              type: "usage",
              promptTokens: chunk.usage.prompt_tokens,
              completionTokens: chunk.usage.completion_tokens,
            };
          }
          if (chunk.choices?.[0]?.finish_reason === "length") {
            yield { type: "done", finishReason: "length" };
            finished = true;
            return;
          }
        }
      }
    }

    if (!finished) {
      yield { type: "done", finishReason: "stop" };
    }
  } catch (err) {
    const routerErr = mapFetchError(err, req.provider, params.signal);
    yield {
      type: "error",
      code: routerErr.code,
      message: routerErr.message,
      retryable: routerErr.retryable,
    };
    yield {
      type: "done",
      finishReason: routerErr.code === "aborted" ? "abort" : "error",
    };
  } finally {
    reader.releaseLock();
  }
}
