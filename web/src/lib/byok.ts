import type { ModelProvider } from "@/lib/model-router";

export const BYOK_STORAGE_KEY = "codexity_byok_v1";

export interface CodexityAiSettings {
  provider: ModelProvider;
  model: string;
  groqApiKey: string;
  openrouterApiKey: string;
}

export const EMPTY_AI_SETTINGS: CodexityAiSettings = {
  provider: "ollama",
  model: "qwen3:8b",
  groqApiKey: "",
  openrouterApiKey: "",
};

export function loadAiSettings(): Partial<CodexityAiSettings> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(BYOK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CodexityAiSettings>;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function saveAiSettings(settings: CodexityAiSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(BYOK_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

export function buildByokHeaders(
  settings?: Partial<Pick<CodexityAiSettings, "groqApiKey" | "openrouterApiKey">> | null
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (settings?.groqApiKey?.trim()) {
    headers["x-codexity-groq-key"] = settings.groqApiKey.trim();
  }
  if (settings?.openrouterApiKey?.trim()) {
    headers["x-codexity-openrouter-key"] = settings.openrouterApiKey.trim();
  }
  return headers;
}

export function getActiveAiRequestConfig(): {
  provider?: ModelProvider;
  model?: string;
  headers: Record<string, string>;
} {
  const saved = loadAiSettings();
  return {
    ...(saved?.provider ? { provider: saved.provider } : {}),
    ...(saved?.model ? { model: saved.model } : {}),
    headers: {
      "Content-Type": "application/json",
      ...buildByokHeaders(saved),
    },
  };
}
