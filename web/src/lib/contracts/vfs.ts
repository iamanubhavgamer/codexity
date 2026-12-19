/**
 * Canonical Virtual File System (VFS) contract.
 * Follows ARCHITECTURE.md §2 (CONTRACT_VERSION = 1).
 */

export const CONTRACT_VERSION = 1 as const;

export type VfsPath = string; // normalized: relative, "/" separators, no leading "/" or "./"

export type LanguageId =
  | "javascript"
  | "typescript"
  | "jsx"
  | "tsx"
  | "html"
  | "css"
  | "json"
  | "python"
  | "c"
  | "cpp"
  | "java"
  | "rust"
  | "go"
  | "csharp"
  | "sql"
  | "bash"
  | "markdown"
  | "plaintext";

export type MonacoLanguageId =
  | "javascript"
  | "typescript"
  | "html"
  | "css"
  | "json"
  | "python"
  | "c"
  | "cpp"
  | "java"
  | "rust"
  | "go"
  | "csharp"
  | "sql"
  | "shell"
  | "markdown"
  | "plaintext";

export interface VfsFile {
  path: VfsPath; // MUST equal its key in VfsMap
  content: string; // LF line endings, UTF-8
  language: LanguageId; // derived via languageFromPath(); overridable
  version: number; // starts at 1; +1 on every committed write
  updatedAt: number; // epoch ms (never rendered during SSR)
  readOnly?: boolean;
}

export type VfsMap = Record<VfsPath, VfsFile>;

export interface PersistedVfs {
  v: 1;
  savedAt: number;
  files: VfsMap;
}

export const VFS_STORAGE_KEY = "codexity_vfs_v1" as const;
export const VFS_CORRUPT_KEY = "codexity_vfs_v1_corrupt" as const;

export const VFS_LIMITS = {
  maxFiles: 500,
  maxFileBytes: 1_000_000, // 1 MB
  maxTotalBytes: 4_000_000, // stays under the ~5 MB localStorage quota
  maxPathLength: 512,
  maxSegmentLength: 255,
} as const;

const RESERVED_PREFIXES = [".git/", "node_modules/"] as const;
const RESERVED_ROOTS = new Set([".git", "node_modules"]);
const INVALID_SEGMENT_CHARS = /[<>:"|?*]/;
const CONTROL_CHARS = /[\x00-\x1f]/;
const DRIVE_LETTER_PREFIX = /^[a-zA-Z]:/;

/**
 * Normalizes a raw path into a safe relative VfsPath, or returns null to reject.
 * Enforces all 7 rules from ARCHITECTURE.md §2.2.
 */
export function normalizePath(input: string): VfsPath | null {
  if (typeof input !== "string") return null;

  const trimmed = input.normalize("NFC").trim();
  if (!trimmed) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  if (trimmed.startsWith("~") || DRIVE_LETTER_PREFIX.test(trimmed)) return null;

  const unified = trimmed.replace(/\\/g, "/").replace(/\/+/g, "/");
  const withoutSlashes = unified.replace(/^\/+|\/+$/g, "");
  if (!withoutSlashes) return null;

  const rawSegments = withoutSlashes.split("/");
  const segments: string[] = [];

  for (const segment of rawSegments) {
    if (!segment || segment === ".") continue;
    if (segment === "..") return null; // Never resolve traversal segments
    if (INVALID_SEGMENT_CHARS.test(segment)) return null;
    if (segment.length > VFS_LIMITS.maxSegmentLength) return null;
    segments.push(segment);
  }

  if (segments.length === 0) return null;

  const normalized = segments.join("/");
  if (normalized.length > VFS_LIMITS.maxPathLength) return null;

  if (
    RESERVED_ROOTS.has(normalized) ||
    RESERVED_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  ) {
    return null;
  }

  return normalized;
}

/**
 * Returns true if `candidate` differs from an existing key only by letter case.
 */
export function hasCaseCollision(vfs: VfsMap, candidate: VfsPath): boolean {
  const target = candidate.toLowerCase();
  return Object.keys(vfs).some(
    (existing) => existing !== candidate && existing.toLowerCase() === target
  );
}

const EXTENSION_TO_LANGUAGE: Readonly<Record<string, LanguageId>> = {
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  h: "cpp",
  c: "c",
  rs: "rust",
  go: "go",
  java: "java",
  cs: "csharp",
  html: "html",
  htm: "html",
  css: "css",
  json: "json",
  sql: "sql",
  sh: "bash",
  bash: "bash",
  md: "markdown",
  markdown: "markdown",
};

export const VALID_LANGUAGE_IDS: ReadonlySet<string> = new Set<LanguageId>([
  "javascript",
  "typescript",
  "jsx",
  "tsx",
  "html",
  "css",
  "json",
  "python",
  "c",
  "cpp",
  "java",
  "rust",
  "go",
  "csharp",
  "sql",
  "bash",
  "markdown",
  "plaintext",
]);

/**
 * Derives the canonical LanguageId from a file path.
 */
export function languageFromPath(path: string): LanguageId {
  const baseName = path.split("/").pop() ?? path;
  const dotIndex = baseName.lastIndexOf(".");
  if (dotIndex <= 0 || dotIndex === baseName.length - 1) return "plaintext";

  const ext = baseName.slice(dotIndex + 1).toLowerCase();
  return EXTENSION_TO_LANGUAGE[ext] ?? "plaintext";
}

/**
 * Converts a canonical LanguageId (or Monaco alias) to a built-in Monaco language ID.
 */
export function toMonacoLanguage(language: LanguageId | MonacoLanguageId): MonacoLanguageId {
  switch (language) {
    case "tsx":
      return "typescript";
    case "jsx":
      return "javascript";
    case "bash":
      return "shell";
    default:
      return language;
  }
}

/**
 * Normalizes a persisted language string back to a canonical LanguageId.
 */
export function normalizeLanguageId(raw: unknown, fallbackPath: string): LanguageId {
  if (typeof raw === "string") {
    if (raw === "shell") return "bash";
    if (VALID_LANGUAGE_IDS.has(raw)) return raw as LanguageId;
  }
  return languageFromPath(fallbackPath);
}

/**
 * Converts CRLF and CR line endings to LF.
 */
export function normalizeLineEndings(content: string): string {
  return content.replace(/\r\n?/g, "\n");
}
