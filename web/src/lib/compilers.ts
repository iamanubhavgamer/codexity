import { toMonacoLanguage, type LanguageId, type MonacoLanguageId } from "@/types/vfs";

/**
 * Verified OnlineCompiler.io compiler IDs mapped from Monaco language IDs.
 * Source: GET https://api.onlinecompiler.io/api/compilers/
 */
export const COMPILER_IDS: Readonly<
  Partial<Record<MonacoLanguageId, string>>
> = {
  python: "python-3.14",
  cpp: "g++-15",
  c: "gcc-15",
  java: "openjdk-25",
  rust: "rust-1.93",
  go: "go-1.26",
  typescript: "typescript-deno",
  javascript: "nodejs-24",
  sql: "sqlite-3",
  shell: "bash-5.2",
};

export type ExecutionMode = "api" | "html-preview" | "unsupported";

export const RUN_LIMITS = {
  maxFiles: 20,
  maxTotalBytes: 1_000_000, // 1 MB combined code + helper files
  timeoutMs: 35_000,
} as const;

export interface RunFilePayload {
  name: string;
  content: string;
}

export interface RunRequestPayload {
  language: string;
  code: string;
  input?: string;
  files?: RunFilePayload[];
}

export interface RunResponse {
  output: string;
  error: string;
  status: string;
  exitCode: number | null;
  time: number | null; // seconds
  memory: number | null; // KB
}

function normalizeLanguageKey(language: string): string {
  const lowered = language.trim().toLowerCase();
  if (lowered === "tsx" || lowered === "jsx" || lowered === "bash") {
    return toMonacoLanguage(lowered as LanguageId);
  }
  return lowered;
}

/**
 * Returns the OnlineCompiler.io compiler ID for a Monaco or canonical language ID,
 * or null if the language is not executed via OnlineCompiler.io.
 */
export function getCompilerId(language: string): string | null {
  const key = normalizeLanguageKey(language) as MonacoLanguageId;
  return COMPILER_IDS[key] ?? null;
}

/**
 * Determines how a file of the given language should be executed in Codexity.
 */
export function getExecutionMode(language: string): ExecutionMode {
  const key = normalizeLanguageKey(language);
  if (key === "html") return "html-preview";
  if (getCompilerId(key) !== null) return "api";
  return "unsupported";
}
