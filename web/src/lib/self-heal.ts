import {
  parseAiResponse,
  type ProposedFileChange,
} from "@/lib/ai-response";
import {
  buildHtmlPreview,
  findPreviewHtmlEntry,
  PREVIEW_CONSOLE_SOURCE,
  type PreviewConsoleMessage,
} from "@/lib/html-preview";
import type { JudgeSummary } from "@/types/judge";
import { normalizePath, type VfsMap, type VfsPath } from "@/types/vfs";

export const SELF_HEAL_MAX_ATTEMPTS = 3;
export const SELF_HEAL_TRACES_STORAGE_KEY = "codexity.self_heal.traces.v1";
const MAX_STORED_TRACES = 100;
const MAX_PROMPT_ERROR_CHARS = 3500;

export type SelfHealSource = "execution" | "judge" | "preview";

export type SelfHealPhase =
  | "idle"
  | "diagnosing"
  | "verifying"
  | "succeeded"
  | "failed"
  | "aborted";

export interface SelfHealAiConfig {
  provider?: string;
  model?: string;
  groqApiKey?: string;
  openrouterApiKey?: string;
}

export interface SelfHealVerifyResult {
  passed: boolean;
  summary: string;
  errorDetails?: string;
  stdout?: string;
  exitCode?: number | null;
  status?: string;
  judgeSummary?: JudgeSummary;
}

export interface SelfHealAttemptLog {
  attempt: number;
  status: "diagnosing" | "verifying" | "passed" | "failed";
  changedPaths: VfsPath[];
  summary: string;
  errorDetails?: string;
  provider?: string;
  model?: string;
  durationMs: number;
}

export interface SelfHealSessionState {
  id: string;
  source: SelfHealSource;
  entryPath: VfsPath;
  initialError: string;
  phase: SelfHealPhase;
  currentAttempt: number;
  maxAttempts: number;
  attempts: SelfHealAttemptLog[];
  verifiedFiles: ProposedFileChange[] | null;
  bestAttemptFiles: ProposedFileChange[] | null;
  verifiedJudgeSummary?: JudgeSummary;
  providerUsed?: string;
  modelUsed?: string;
  traceSaved: boolean;
}

export interface SelfHealTraceRecord {
  id: string;
  task_type: "debug_fix";
  source: SelfHealSource;
  language: string;
  entry_path: VfsPath;
  initial_error: string;
  attempts_used: number;
  provider: string;
  model: string;
  verified_at: string;
  buggy_files: Record<string, string>;
  fixed_files: Record<string, string>;
  attempt_history: Array<{
    attempt: number;
    status: string;
    summary: string;
    error?: string;
  }>;
}

export interface RunSelfHealOptions {
  source: SelfHealSource;
  entryPath: VfsPath;
  entryLanguage: string;
  vfsSnapshot: VfsMap;
  initialError: string;
  initialStdout?: string;
  initialExitCode?: number | null;
  initialStatus?: string;
  aiConfig: SelfHealAiConfig;
  maxAttempts?: number;
  signal: AbortSignal;
  verifyCandidate: (
    patchedVfs: VfsMap,
    entryPath: VfsPath,
    signal: AbortSignal
  ) => Promise<SelfHealVerifyResult>;
  onUpdate: (state: SelfHealSessionState) => void;
}

/**
 * Strips internal Pyodide wrapper frames (_pyodide/_base.py, CodeRunner, etc.)
 * and retains the tail of long tracebacks so small models see the actual user
 * file, line number, and exception message first.
 */
function cleanErrorForPrompt(rawError: string): string {
  const lines = rawError.replace(/\r\n/g, "\n").split("\n");
  const filtered: string[] = [];
  let skipPyodideFrame = false;

  for (const line of lines) {
    if (/^\s*File\s+"[^"]*\/_pyodide\/[^"]*"/.test(line)) {
      skipPyodideFrame = true;
      continue;
    }
    if (skipPyodideFrame) {
      if (
        /^\s*File\s+"/.test(line) ||
        /^[A-Za-z_][A-Za-z0-9_.]*(?:Error|Exception|Warning|Interrupt):/.test(
          line.trim()
        )
      ) {
        skipPyodideFrame = false;
      } else {
        continue;
      }
    }
    filtered.push(line);
  }

  const cleaned = filtered.join("\n").trim() || rawError.trim();
  if (cleaned.length <= MAX_PROMPT_ERROR_CHARS) return cleaned;
  return `... [earlier lines omitted]\n${cleaned.slice(-MAX_PROMPT_ERROR_CHARS)}`;
}

/**
 * Shadow-verifies an HTML/CSS/JS VFS snapshot by mounting the bundled srcDoc
 * in an offscreen sandboxed iframe (no allow-same-origin) and confirming zero
 * runtime errors or unhandled promise rejections arrive over the console bridge.
 */
export function verifyHtmlPreviewInShadowIframe(
  patchedVfs: VfsMap,
  preferredEntryPath: VfsPath,
  signal: AbortSignal,
  settleMs = 850,
  timeoutMs = 3500
): Promise<SelfHealVerifyResult> {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return Promise.resolve({
      passed: false,
      summary: "Preview shadow verification requires a browser environment.",
      errorDetails: "No DOM available.",
    });
  }

  const entry = findPreviewHtmlEntry(patchedVfs, preferredEntryPath);
  if (!entry) {
    return Promise.resolve({
      passed: false,
      summary: "No HTML entry file found in patched workspace.",
      errorDetails: "Expected an .html entry file to render preview.",
    });
  }

  const srcDoc = buildHtmlPreview(entry, patchedVfs);

  return new Promise<SelfHealVerifyResult>((resolve) => {
    const errors: string[] = [];
    const logs: string[] = [];
    let settled = false;
    let settleTimer: number | null = null;
    let hardTimer: number | null = null;

    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.setAttribute("aria-hidden", "true");
    iframe.title = "Codexity Self-Heal Shadow Verifier";
    iframe.style.position = "fixed";
    iframe.style.left = "-99999px";
    iframe.style.top = "-99999px";
    iframe.style.width = "800px";
    iframe.style.height = "600px";
    iframe.style.opacity = "0";
    iframe.style.pointerEvents = "none";
    iframe.style.border = "0";

    const finish = (result: SelfHealVerifyResult) => {
      if (settled) return;
      settled = true;
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      if (hardTimer !== null) window.clearTimeout(hardTimer);
      window.removeEventListener("message", onMessage);
      signal.removeEventListener("abort", onAbort);
      iframe.onload = null;
      iframe.remove();
      resolve(result);
    };

    const onAbort = () => {
      finish({
        passed: false,
        summary: "Preview verification aborted.",
        errorDetails: "Aborted by user.",
      });
    };

    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow) return;
      const data = event.data as Partial<PreviewConsoleMessage> | null;
      if (!data || data.source !== PREVIEW_CONSOLE_SOURCE) return;

      const msg = typeof data.message === "string" ? data.message : "";
      if (data.level === "error") {
        errors.push(msg || "Unknown preview runtime error");
      } else if (data.level === "log" || data.level === "info") {
        logs.push(msg);
      }
    };

    if (signal.aborted) {
      onAbort();
      return;
    }

    window.addEventListener("message", onMessage);
    signal.addEventListener("abort", onAbort, { once: true });

    iframe.onload = () => {
      settleTimer = window.setTimeout(() => {
        if (errors.length > 0) {
          finish({
            passed: false,
            summary: `Preview threw ${errors.length} runtime error(s).`,
            errorDetails: errors.join("\n"),
            stdout: logs.join("\n"),
            status: "preview-error",
          });
        } else {
          finish({
            passed: true,
            summary: `Shadow preview loaded "${entry}" with 0 runtime errors.`,
            stdout: logs.join("\n"),
            status: "ok",
          });
        }
      }, settleMs);
    };

    hardTimer = window.setTimeout(() => {
      if (errors.length > 0) {
        finish({
          passed: false,
          summary: `Preview threw ${errors.length} runtime error(s).`,
          errorDetails: errors.join("\n"),
          stdout: logs.join("\n"),
          status: "preview-error",
        });
      } else {
        finish({
          passed: true,
          summary: `Shadow preview completed "${entry}" with 0 runtime errors.`,
          stdout: logs.join("\n"),
          status: "ok",
        });
      }
    }, timeoutMs);

    document.body.appendChild(iframe);
    iframe.srcdoc = srcDoc;
  });
}

function buildPatchedVfs(
  baseVfs: VfsMap,
  changes: ProposedFileChange[],
  fallbackLanguage: string
): VfsMap {
  const next: VfsMap = { ...baseVfs };
  const now = Date.now();
  for (const change of changes) {
    const safePath = normalizePath(change.path);
    if (!safePath) continue;
    const existing = next[safePath];
    next[safePath] = existing
      ? {
          ...existing,
          content: change.content,
          version: existing.version + 1,
          updatedAt: now,
        }
      : {
          path: safePath,
          content: change.content,
          language: (change.language || fallbackLanguage) as VfsMap[string]["language"],
          version: 1,
          updatedAt: now,
        };
  }
  return next;
}

function diffVfsSnapshots(
  originalVfs: VfsMap,
  finalVfs: VfsMap
): ProposedFileChange[] {
  const diff: ProposedFileChange[] = [];
  for (const [path, file] of Object.entries(finalVfs)) {
    const prev = originalVfs[path];
    if (!prev || prev.content !== file.content) {
      diff.push({
        path,
        content: file.content,
        language: file.language,
      });
    }
  }
  return diff;
}

function extractUnclosedFence(answer: string): string | null {
  const match = answer.match(/```[a-zA-Z0-9_+#.-]*[^\r\n]*\r?\n([\s\S]+)$/);
  if (!match) return null;
  const body = match[1].replace(/\r?\n?```\s*$/, "").trimEnd();
  return body.trim() ? body : null;
}

function looksLikeRawCode(text: string, language: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes("```")) return false;

  const lang = language.toLowerCase();
  if (lang === "python") {
    return /(?:^|\n)\s*(?:def |class |import |from |if |for |while |try:|print\(|return\b|[a-zA-Z_]\w*\s*=)/.test(
      trimmed
    );
  }
  if (lang === "html") {
    return /<!doctype|<html|<head|<body|<script|<div/i.test(trimmed);
  }
  if (lang === "css") {
    return /[.#a-zA-Z0-9_-]+\s*\{[\s\S]*:[\s\S]*\}/.test(trimmed);
  }
  return /(?:^|\n)\s*(?:#include|int\s+main|function\s+|const\s+|let\s+|var\s+|export\s+|import\s+|class\s+|fn\s+main|package\s+main|public\s+class|SELECT\s+)/i.test(
    trimmed
  );
}

function extractCandidateChanges(
  rawResponse: Record<string, unknown>,
  entryPath: VfsPath,
  entryLanguage: string,
  baseVfs: VfsMap
): {
  changes: ProposedFileChange[];
  provider?: string;
  model?: string;
  noOpReason?: "empty" | "identical" | "no_code_block";
  rawPreview?: string;
} {
  const provider =
    typeof rawResponse.provider === "string" ? rawResponse.provider : undefined;
  const model =
    typeof rawResponse.model === "string" ? rawResponse.model : undefined;

  const rawText =
    typeof rawResponse.answer === "string"
      ? rawResponse.answer
      : typeof rawResponse.content === "string"
        ? rawResponse.content
        : typeof rawResponse.reply === "string"
          ? rawResponse.reply
          : typeof (rawResponse.message as { content?: unknown } | undefined)
                ?.content === "string"
            ? String((rawResponse.message as { content: string }).content)
            : "";

  const rawThinking =
    typeof rawResponse.thinking === "string" ? rawResponse.thinking : undefined;

  const parsed = parseAiResponse(rawText, rawThinking, entryLanguage);
  const rawPreview = (parsed.answer || rawText).trim().slice(0, 320);

  const serverProposed = Array.isArray(rawResponse.proposedFiles)
    ? (rawResponse.proposedFiles as ProposedFileChange[]).filter(
        (f) => typeof f?.path === "string" && typeof f?.content === "string"
      )
    : [];

  const proposedList =
    serverProposed.length > 0 ? serverProposed : parsed.proposedFiles;

  let sawIdentical = false;

  if (proposedList.length > 0) {
    const normalized: ProposedFileChange[] = [];
    for (const item of proposedList) {
      const safe = normalizePath(item.path);
      if (!safe) continue;
      if (baseVfs[safe]?.content.trim() === item.content.trim()) {
        sawIdentical = true;
        continue;
      }
      normalized.push({
        path: safe,
        content: item.content,
        language: item.language,
      });
    }
    if (normalized.length > 0) {
      return { changes: normalized, provider, model };
    }
  }

  let candidateCode: string | null =
    typeof rawResponse.extractedCode === "string" && rawResponse.extractedCode.trim()
      ? rawResponse.extractedCode
      : parsed.extractedCode;

  // Fallback 1: Unclosed markdown fence (common with small local models)
  if (!candidateCode && parsed.answer) {
    candidateCode = extractUnclosedFence(parsed.answer);
  }

  // Fallback 2: Raw unfenced code (safe because every patch is shadow-verified)
  if (!candidateCode && parsed.answer && looksLikeRawCode(parsed.answer, entryLanguage)) {
    candidateCode = parsed.answer.trim();
  }

  if (candidateCode) {
    if (baseVfs[entryPath]?.content.trim() === candidateCode.trim()) {
      return {
        changes: [],
        provider,
        model,
        noOpReason: "identical",
        rawPreview,
      };
    }
    return {
      changes: [{ path: entryPath, content: candidateCode, language: entryLanguage }],
      provider,
      model,
    };
  }

  if (sawIdentical) {
    return {
      changes: [],
      provider,
      model,
      noOpReason: "identical",
      rawPreview,
    };
  }

  return {
    changes: [],
    provider,
    model,
    noOpReason: rawPreview ? "no_code_block" : "empty",
    rawPreview,
  };
}

function buildRepairPrompt(params: {
  source: SelfHealSource;
  entryPath: VfsPath;
  entryLanguage: string;
  attempt: number;
  maxAttempts: number;
  errorText: string;
  previousAttempts: SelfHealAttemptLog[];
}): string {
  const {
    source,
    entryPath,
    entryLanguage,
    attempt,
    maxAttempts,
    errorText,
    previousAttempts,
  } = params;

  const sourceLabel =
    source === "judge"
      ? "Competitive Programming Judge test failure"
      : source === "preview"
        ? "Live Web Preview browser runtime error"
        : "code execution failure";

  const cleanedError = cleanErrorForPrompt(errorText);

  const lines: string[] = [
    `Fix the ${sourceLabel} in "${entryPath}" (Attempt ${attempt}/${maxAttempts}).`,
    "",
    "Error:",
    "```text",
    cleanedError,
    "```",
  ];

  if (previousAttempts.length > 0) {
    lines.push("", "Previous attempts failed (do NOT repeat the same mistake):");
    for (const prev of previousAttempts) {
      lines.push(
        `- Attempt ${prev.attempt}: ${prev.summary}${
          prev.errorDetails ? ` | ${prev.errorDetails.slice(0, 350)}` : ""
        }`
      );
    }
  }

  if (source === "preview") {
    lines.push(
      "",
      'Output ONLY the complete fixed file(s) using fenced code blocks with `file="relative/path.ext"`, e.g.:',
      '```js file="app.js"',
      "// complete fixed code",
      "```"
    );
  } else {
    lines.push(
      "",
      `Output ONLY the COMPLETE fixed "${entryPath}" inside a single \`\`\`${entryLanguage} fenced code block. Do not return unchanged code or omit any lines.`
    );
  }

  return lines.join("\n");
}

export async function runSelfHealLoop(
  options: RunSelfHealOptions
): Promise<SelfHealSessionState> {
  const {
    source,
    entryPath,
    entryLanguage,
    vfsSnapshot,
    initialError,
    initialStdout,
    initialExitCode,
    initialStatus,
    aiConfig,
    signal,
    verifyCandidate,
    onUpdate,
  } = options;

  const maxAttempts = options.maxAttempts ?? SELF_HEAL_MAX_ATTEMPTS;

  const state: SelfHealSessionState = {
    id: `heal-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    source,
    entryPath,
    initialError,
    phase: "diagnosing",
    currentAttempt: 1,
    maxAttempts,
    attempts: [],
    verifiedFiles: null,
    bestAttemptFiles: null,
    traceSaved: false,
  };

  const emit = () => {
    onUpdate({
      ...state,
      attempts: [...state.attempts],
      verifiedFiles: state.verifiedFiles ? [...state.verifiedFiles] : null,
      bestAttemptFiles: state.bestAttemptFiles ? [...state.bestAttemptFiles] : null,
    });
  };

  emit();

  let workingVfs: VfsMap = vfsSnapshot;
  let currentError = cleanErrorForPrompt(initialError);
  let currentStdout = initialStdout ?? "";
  let currentExitCode = initialExitCode ?? 1;
  let currentStatus = initialStatus ?? "error";

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal.aborted) {
      state.phase = "aborted";
      emit();
      return state;
    }

    const attemptStart = Date.now();
    state.currentAttempt = attempt;
    state.phase = "diagnosing";

    const logEntry: SelfHealAttemptLog = {
      attempt,
      status: "diagnosing",
      changedPaths: [],
      summary: "Asking AI for a verified patch…",
      durationMs: 0,
    };
    state.attempts.push(logEntry);
    emit();

    const activeFileObj = workingVfs[entryPath];
    const vfsFilesPayload = Object.values(workingVfs).map((file) => ({
      path: file.path,
      language: file.language,
      content: file.content,
    }));

    const prompt = buildRepairPrompt({
      source,
      entryPath,
      entryLanguage,
      attempt,
      maxAttempts,
      errorText: currentError,
      previousAttempts: state.attempts.slice(0, -1),
    });

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (aiConfig.groqApiKey?.trim()) {
      headers["x-codexity-groq-key"] = aiConfig.groqApiKey.trim();
    }
    if (aiConfig.openrouterApiKey?.trim()) {
      headers["x-codexity-openrouter-key"] = aiConfig.openrouterApiKey.trim();
    }

    let rawJson: Record<string, unknown>;
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers,
        signal,
        body: JSON.stringify({
          provider: aiConfig.provider || undefined,
          model: aiConfig.model || undefined,
          mode: source === "preview" ? "architect" : "chat",
          stream: false,
          messages: [{ role: "user", content: prompt }],
          activeFile: activeFileObj
            ? {
                path: activeFileObj.path,
                language: activeFileObj.language,
                content: activeFileObj.content,
              }
            : null,
          vfsFiles: vfsFilesPayload,
          errorContext: {
            stderr: currentError,
            stdout: currentStdout,
            exitCode: currentExitCode,
            status: currentStatus,
          },
        }),
      });

      const parsedBody = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        const errMsg =
          typeof parsedBody.error === "string"
            ? parsedBody.error
            : `AI request failed with HTTP ${res.status}.`;
        logEntry.status = "failed";
        logEntry.summary = "AI provider error";
        logEntry.errorDetails = errMsg;
        logEntry.durationMs = Date.now() - attemptStart;
        currentError = `${currentError}\n\n[Previous AI call failed: ${errMsg}]`;
        emit();
        continue;
      }
      rawJson = parsedBody;
    } catch (err) {
      if (signal.aborted) {
        logEntry.status = "failed";
        logEntry.summary = "Stopped by user";
        logEntry.durationMs = Date.now() - attemptStart;
        state.phase = "aborted";
        emit();
        return state;
      }
      const errMsg =
        err instanceof Error ? err.message : "Network error calling /api/chat.";
      logEntry.status = "failed";
      logEntry.summary = "Network error";
      logEntry.errorDetails = errMsg;
      logEntry.durationMs = Date.now() - attemptStart;
      emit();
      continue;
    }

    const { changes, provider, model, noOpReason, rawPreview } =
      extractCandidateChanges(rawJson, entryPath, entryLanguage, workingVfs);

    logEntry.provider = provider ?? aiConfig.provider;
    logEntry.model = model ?? aiConfig.model;
    state.providerUsed = logEntry.provider;
    state.modelUsed = logEntry.model;

    if (changes.length === 0) {
      logEntry.status = "failed";
      if (noOpReason === "identical") {
        logEntry.summary = "AI echoed the exact same buggy code unchanged.";
        logEntry.errorDetails = rawPreview
          ? `Model output matched current file.\nPreview: ${rawPreview}`
          : "Model returned unchanged code.";
        currentError = `${cleanErrorForPrompt(initialError)}\n\n[Note: Your previous reply returned the exact same buggy code unchanged. You MUST modify the buggy line to fix the error.]`;
      } else if (noOpReason === "empty") {
        logEntry.summary = "AI returned an empty response.";
        logEntry.errorDetails =
          "Empty answer body from provider (model may have stopped early or emitted only <think> tokens).";
        currentError = `${cleanErrorForPrompt(initialError)}\n\n[Note: Your previous response was empty. Output the complete fixed ${entryPath} inside a \`\`\`${entryLanguage} code block.]`;
      } else {
        logEntry.summary = "AI returned no usable code block.";
        logEntry.errorDetails = rawPreview
          ? `No code block extracted.\nRaw reply preview:\n${rawPreview}`
          : "No valid replacement code block was extracted.";
        currentError = `${cleanErrorForPrompt(initialError)}\n\n[Note: Return ONLY the complete fixed ${entryPath} inside a \`\`\`${entryLanguage} fenced code block.]`;
      }
      logEntry.durationMs = Date.now() - attemptStart;
      emit();
      continue;
    }

    // Overlay patch onto workingVfs so multi-file fixes accumulate across attempts
    // without ever mutating the user's live Monaco editor.
    const candidateVfs = buildPatchedVfs(workingVfs, changes, entryLanguage);
    const cumulativeChanges = diffVfsSnapshots(vfsSnapshot, candidateVfs);
    state.bestAttemptFiles =
      cumulativeChanges.length > 0 ? cumulativeChanges : changes;

    logEntry.changedPaths = changes.map((c) => c.path);
    logEntry.status = "verifying";
    logEntry.summary = `Verifying patch (${changes.length} file${changes.length > 1 ? "s" : ""})…`;
    state.phase = "verifying";
    emit();

    let verification: SelfHealVerifyResult;
    try {
      verification = await verifyCandidate(candidateVfs, entryPath, signal);
    } catch (err) {
      if (signal.aborted) {
        logEntry.status = "failed";
        logEntry.summary = "Verification stopped by user";
        logEntry.durationMs = Date.now() - attemptStart;
        state.phase = "aborted";
        emit();
        return state;
      }
      verification = {
        passed: false,
        summary: "Verification runner threw an unexpected error.",
        errorDetails: err instanceof Error ? err.message : String(err),
      };
    }

    logEntry.durationMs = Date.now() - attemptStart;

    if (verification.passed) {
      const finalDiff =
        cumulativeChanges.length > 0 ? cumulativeChanges : changes;
      logEntry.status = "passed";
      logEntry.summary = verification.summary;
      state.phase = "succeeded";
      state.verifiedFiles = finalDiff;
      state.verifiedJudgeSummary = verification.judgeSummary;

      // Save clean execution-verified trace for Codexity-Coder v3 fine-tuning.
      const buggyFiles: Record<string, string> = {};
      const fixedFiles: Record<string, string> = {};
      for (const ch of finalDiff) {
        buggyFiles[ch.path] = vfsSnapshot[ch.path]?.content ?? "";
        fixedFiles[ch.path] = ch.content;
      }

      const saved = appendSelfHealTrace({
        id: state.id,
        task_type: "debug_fix",
        source,
        language: entryLanguage,
        entry_path: entryPath,
        initial_error: cleanErrorForPrompt(initialError),
        attempts_used: attempt,
        provider: state.providerUsed ?? "unknown",
        model: state.modelUsed ?? "unknown",
        verified_at: new Date().toISOString(),
        buggy_files: buggyFiles,
        fixed_files: fixedFiles,
        attempt_history: state.attempts.map((a) => ({
          attempt: a.attempt,
          status: a.status,
          summary: a.summary,
          ...(a.errorDetails ? { error: a.errorDetails.slice(0, 800) } : {}),
        })),
      });
      state.traceSaved = saved;
      emit();
      return state;
    }

    // Candidate failed verification — feed cleaned error + patched code into next attempt.
    const cleanedNextErr = cleanErrorForPrompt(
      verification.errorDetails || verification.summary
    );
    logEntry.status = "failed";
    logEntry.summary = verification.summary;
    logEntry.errorDetails = cleanedNextErr;
    workingVfs = candidateVfs;
    currentError = cleanedNextErr;
    currentStdout = verification.stdout ?? "";
    currentExitCode = verification.exitCode ?? 1;
    currentStatus = verification.status ?? "error";
    emit();
  }

  state.phase = "failed";
  emit();
  return state;
}

export function loadSelfHealTraces(): SelfHealTraceRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SELF_HEAL_TRACES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SelfHealTraceRecord[]) : [];
  } catch {
    return [];
  }
}

export function appendSelfHealTrace(record: SelfHealTraceRecord): boolean {
  if (typeof window === "undefined") return false;
  try {
    const existing = loadSelfHealTraces();
    const next = [...existing.slice(-(MAX_STORED_TRACES - 1)), record];
    window.localStorage.setItem(
      SELF_HEAL_TRACES_STORAGE_KEY,
      JSON.stringify(next)
    );
    return true;
  } catch {
    return false;
  }
}

export function clearSelfHealTraces(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(SELF_HEAL_TRACES_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function exportSelfHealTracesJsonl(): number {
  const traces = loadSelfHealTraces();
  if (traces.length === 0 || typeof document === "undefined") return 0;

  const jsonl = traces.map((row) => JSON.stringify(row)).join("\n") + "\n";
  const blob = new Blob([jsonl], { type: "application/x-ndjson;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");

  const a = document.createElement("a");
  a.href = url;
  a.download = `codexity-self-heal-traces-${dateStamp}.jsonl`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);

  return traces.length;
}
