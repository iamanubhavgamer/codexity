"use client";

import React, { useState } from "react";
import {
  X,
  Key,
  Cpu,
  ShieldCheck,
  Eye,
  EyeOff,
  Trash2,
  Check,
} from "lucide-react";
import type { ModelProvider, ProvidersResponse } from "@/lib/model-router";
import type { CodexityAiSettings } from "@/lib/byok";

export interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  providersInfo: ProvidersResponse | null;
  settings: CodexityAiSettings;
  onSave: (next: CodexityAiSettings) => void;
}

const FALLBACK_MODELS: Record<ModelProvider, string[]> = {
  ollama: ["qwen3:8b"],
  groq: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"],
  openrouter: [
    "openrouter/free",
    "google/gemma-4-31b-it:free",
    "nvidia/nemotron-3-ultra-550b-a55b:free",
  ],
};

function SettingsModalContent({
  onClose,
  providersInfo,
  settings,
  onSave,
}: Omit<SettingsModalProps, "isOpen">) {
  const [provider, setProvider] = useState<ModelProvider>(settings.provider);
  const [model, setModel] = useState<string>(settings.model);
  const [groqApiKey, setGroqApiKey] = useState<string>(settings.groqApiKey);
  const [openrouterApiKey, setOpenrouterApiKey] = useState<string>(
    settings.openrouterApiKey
  );
  const [showGroq, setShowGroq] = useState(false);
  const [showOpenRouter, setShowOpenRouter] = useState(false);

  const modelsMap = providersInfo?.modelsByProvider ?? FALLBACK_MODELS;
  const availableModels = modelsMap[provider] ?? FALLBACK_MODELS[provider];

  const handleProviderChange = (nextProvider: ModelProvider) => {
    setProvider(nextProvider);
    const nextList = modelsMap[nextProvider] ?? FALLBACK_MODELS[nextProvider];
    setModel(nextList[0] ?? "");
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      provider,
      model: model || availableModels[0] || "",
      groqApiKey: groqApiKey.trim(),
      openrouterApiKey: openrouterApiKey.trim(),
    });
    onClose();
  };

  const handleClearKeys = () => {
    setGroqApiKey("");
    setOpenrouterApiKey("");
  };

  const providerBadge = (p: ModelProvider) => {
    if (p === "ollama") {
      return providersInfo?.ollama ? "Local GPU" : "Local only";
    }
    if (p === "groq") {
      if (groqApiKey.trim()) return "BYOK active";
      return providersInfo?.groq ? "Server key ready" : "Needs key";
    }
    if (openrouterApiKey.trim()) return "BYOK active";
    return providersInfo?.openrouter ? "Server key ready" : "Needs key";
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="AI and Keys Settings"
    >
      <div className="w-full max-w-lg rounded-xl border border-zinc-800 bg-zinc-950 text-zinc-100 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold tracking-wide">
              AI Model &amp; Keys Settings
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            aria-label="Close settings"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-5 p-5">
          {/* Provider picker */}
          <div className="space-y-2">
            <label className="block text-xs font-medium uppercase tracking-wider text-zinc-400">
              Active Provider
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(["ollama", "groq", "openrouter"] as ModelProvider[]).map(
                (item) => {
                  const disabled =
                    item === "ollama" && providersInfo?.isVercel === true;
                  const active = provider === item;
                  return (
                    <button
                      key={item}
                      type="button"
                      disabled={disabled}
                      onClick={() => handleProviderChange(item)}
                      className={`flex flex-col items-start rounded-lg border px-3 py-2.5 text-left transition ${
                        active
                          ? "border-emerald-500 bg-emerald-500/10 text-emerald-200"
                          : "border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:border-zinc-700"
                      } ${disabled ? "cursor-not-allowed opacity-40" : ""}`}
                    >
                      <span className="text-xs font-semibold capitalize">
                        {item}
                      </span>
                      <span className="mt-0.5 text-[10px] text-zinc-400">
                        {providerBadge(item)}
                      </span>
                    </button>
                  );
                }
              )}
            </div>
          </div>

          {/* Model selector */}
          <div className="space-y-1.5">
            <label
              htmlFor="codexity-model-select"
              className="block text-xs font-medium uppercase tracking-wider text-zinc-400"
            >
              Model
            </label>
            <select
              id="codexity-model-select"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
            >
              {availableModels.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-zinc-500">
              Cloud providers automatically fail over between Groq and OpenRouter
              on HTTP 429/503 when both keys are available.
            </p>
          </div>

          {/* Optional BYOK keys */}
          <div className="space-y-3 rounded-lg border border-zinc-800/90 bg-zinc-900/40 p-3.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                <Key className="h-3.5 w-3.5 text-amber-400" />
                <span>Bring Your Own Keys (Optional)</span>
              </div>
              {(groqApiKey || openrouterApiKey) && (
                <button
                  type="button"
                  onClick={handleClearKeys}
                  className="inline-flex items-center gap-1 text-[11px] text-rose-400 hover:text-rose-300"
                >
                  <Trash2 className="h-3 w-3" />
                  Clear keys
                </button>
              )}
            </div>

            <div className="space-y-1">
              <label
                htmlFor="byok-groq"
                className="block text-[11px] text-zinc-400"
              >
                Groq API Key (free at console.groq.com)
              </label>
              <div className="relative">
                <input
                  id="byok-groq"
                  type={showGroq ? "text" : "password"}
                  value={groqApiKey}
                  onChange={(e) => setGroqApiKey(e.target.value)}
                  placeholder="gsk_..."
                  autoComplete="off"
                  className="w-full rounded-md border border-zinc-800 bg-zinc-950 py-1.5 pr-9 pl-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowGroq((s) => !s)}
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
                  aria-label="Toggle Groq key visibility"
                >
                  {showGroq ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="byok-openrouter"
                className="block text-[11px] text-zinc-400"
              >
                OpenRouter API Key (free at openrouter.ai)
              </label>
              <div className="relative">
                <input
                  id="byok-openrouter"
                  type={showOpenRouter ? "text" : "password"}
                  value={openrouterApiKey}
                  onChange={(e) => setOpenrouterApiKey(e.target.value)}
                  placeholder="sk-or-v1-..."
                  autoComplete="off"
                  className="w-full rounded-md border border-zinc-800 bg-zinc-950 py-1.5 pr-9 pl-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowOpenRouter((s) => !s)}
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
                  aria-label="Toggle OpenRouter key visibility"
                >
                  {showOpenRouter ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>

            <div className="flex items-start gap-2 rounded-md border border-emerald-500/20 bg-emerald-500/5 p-2 text-[11px] text-zinc-400">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>
                Keys stay in your browser&apos;s <code>localStorage</code> and
                are only forwarded per request over HTTPS—never logged or saved
                on the server.
              </span>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-zinc-800 px-3.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-900"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
            >
              <Check className="h-3.5 w-3.5" />
              Save Settings
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function SettingsModal(props: SettingsModalProps) {
  if (!props.isOpen) return null;
  return <SettingsModalContent {...props} />;
}
