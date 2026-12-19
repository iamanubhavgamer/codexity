/**
 * Shared Qwen3 / LLM reasoning, multi-file proposal & Mermaid extraction helpers.
 * Pure TypeScript — safe to import on both server and client.
 */

export interface ProposedFileChange {
  path: string;
  content: string;
  language?: string;
}

export interface ParsedAiResponse {
  thinking: string;
  answer: string;
  extractedCode: string | null;
  proposedFiles: ProposedFileChange[];
  mermaidCode: string | null;
}

export interface CodeBlock {
  language: string;
  meta: string;
  code: string;
}

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  ts: "typescript",
  tsx: "typescript",
  typescript: "typescript",
  js: "javascript",
  jsx: "javascript",
  javascript: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  python: "python",
  python3: "python",
  "c++": "cpp",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  h: "cpp",
  c: "c",
  rs: "rust",
  rust: "rust",
  go: "go",
  golang: "go",
  java: "java",
  cs: "csharp",
  csharp: "csharp",
  html: "html",
  htm: "html",
  css: "css",
  json: "json",
  sql: "sql",
  sqlite: "sql",
  sh: "shell",
  bash: "shell",
  shell: "shell",
  zsh: "shell",
  md: "markdown",
  markdown: "markdown",
  mermaid: "mermaid",
};

const RESERVED_ROOTS = new Set([".git", "node_modules"]);
const INVALID_SEGMENT_CHARS = /[<>:"|?*]/;
const CONTROL_CHARS = /[\x00-\x1f]/;
const DRIVE_LETTER_PREFIX = /^[a-zA-Z]:/;

function normalizeFenceLang(raw: string): string {
  const lowered = raw.trim().toLowerCase();
  return LANGUAGE_ALIASES[lowered] ?? lowered;
}

/**
 * Pure path sanitizer matching ARCHITECTURE.md §2.2 rules so this module
 * stays free of path-alias imports and testable directly in Node.
 */
function sanitizeProposedPath(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.normalize("NFC").trim();
  if (!trimmed || CONTROL_CHARS.test(trimmed)) return null;
  if (trimmed.startsWith("~") || DRIVE_LETTER_PREFIX.test(trimmed)) return null;

  const unified = trimmed.replace(/\\/g, "/").replace(/\/+/g, "/");
  const withoutSlashes = unified.replace(/^\/+|\/+$/g, "");
  if (!withoutSlashes) return null;

  const segments: string[] = [];
  for (const segment of withoutSlashes.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") return null;
    if (INVALID_SEGMENT_CHARS.test(segment)) return null;
    if (segment.length > 255) return null;
    segments.push(segment);
  }
  if (segments.length === 0) return null;

  const normalized = segments.join("/");
  if (normalized.length > 512) return null;
  if (
    RESERVED_ROOTS.has(normalized) ||
    normalized.startsWith(".git/") ||
    normalized.startsWith("node_modules/")
  ) {
    return null;
  }
  return normalized;
}

/**
 * Extracts a file path from fenced code block metadata, e.g.:
 *   file="src/App.jsx"
 *   path='utils.py'
 *   filename=index.html
 */
function extractPathFromMeta(meta: string): string | null {
  if (!meta) return null;
  const match =
    /(?:^|\s)(?:file|path|filename)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'`]+))/i.exec(
      meta
    );
  const raw = match?.[1] ?? match?.[2] ?? match?.[3];
  return raw ? sanitizeProposedPath(raw) : null;
}

/**
 * Extracts all fenced code blocks (including optional metadata string) from
 * sanitized answer text (no <think> blocks).
 */
export function extractCodeBlocks(answer: string): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  const fenceRegex = /```([a-zA-Z0-9_+#.-]*)([^\r\n]*)\r?\n([\s\S]*?)```/g;

  for (const match of answer.matchAll(fenceRegex)) {
    const language = (match[1] || "plaintext").trim();
    const meta = (match[2] || "").trim();
    const code = match[3].replace(/\r?\n$/, "");
    blocks.push({ language, meta, code });
  }

  return blocks;
}

function extractXmlProposedFiles(answer: string): ProposedFileChange[] {
  const files: ProposedFileChange[] = [];
  const tagRegex =
    /<codexity_file\b[^>]*\bpath\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>\r?\n?([\s\S]*?)\r?\n?<\/codexity_file>/gi;

  for (const match of answer.matchAll(tagRegex)) {
    const rawPath = match[1] ?? match[2] ?? "";
    const path = sanitizeProposedPath(rawPath);
    if (!path) continue;
    files.push({
      path,
      content: match[3].replace(/\r?\n$/, ""),
    });
  }

  return files;
}

/**
 * Separates reasoning (<think>...</think> or external thinking field) from the
 * user-facing answer, extracts multi-file proposals, extracts Mermaid diagrams,
 * and picks the primary fallback code block without ever letting <think> content
 * leak into code or diagrams.
 */
export function parseAiResponse(
  content: string,
  thinking?: string,
  preferredLanguage?: string
): ParsedAiResponse {
  const thinkParts: string[] = [];

  if (typeof thinking === "string" && thinking.trim().length > 0) {
    thinkParts.push(thinking.trim());
  }

  const rawContent = typeof content === "string" ? content : "";

  // Extract and strip closed <think>...</think> blocks.
  let cleaned = rawContent.replace(
    /<think>([\s\S]*?)<\/think>/gi,
    (_match, inner: string) => {
      const trimmed = inner.trim();
      if (trimmed) thinkParts.push(trimmed);
      return "";
    }
  );

  // Extract and strip an unclosed <think>... tail (streaming or truncated replies).
  const unclosedIdx = cleaned.search(/<think>/i);
  if (unclosedIdx !== -1) {
    const partial = cleaned.slice(unclosedIdx + "<think>".length).trim();
    if (partial) thinkParts.push(partial);
    cleaned = cleaned.slice(0, unclosedIdx);
  }

  const answer = cleaned.trim();
  const blocks = extractCodeBlocks(answer);

  // Extract Mermaid diagram code from ```mermaid fences.
  const mermaidBlocks = blocks.filter(
    (block) => normalizeFenceLang(block.language) === "mermaid"
  );
  const mermaidCode =
    mermaidBlocks.length > 0
      ? mermaidBlocks
          .reduce((best, curr) =>
            curr.code.length >= best.code.length ? curr : best
          )
          .code.trim() || null
      : null;

  // Extract multi-file proposals from fenced blocks with file/path metadata
  // and from <codexity_file path="...">...</codexity_file> tags.
  const proposedMap = new Map<string, ProposedFileChange>();

  for (const block of blocks) {
    const path = extractPathFromMeta(block.meta);
    if (!path) continue;
    const normalizedLang = normalizeFenceLang(block.language);
    proposedMap.set(path, {
      path,
      content: block.code,
      ...(normalizedLang && normalizedLang !== "plaintext"
        ? { language: normalizedLang }
        : {}),
    });
  }

  for (const xmlFile of extractXmlProposedFiles(answer)) {
    proposedMap.set(xmlFile.path, xmlFile);
  }

  const proposedFiles = Array.from(proposedMap.values());

  // Fallback single code block (backward-compatible with Sprint 2B).
  const nonMermaidBlocks = blocks.filter(
    (block) => normalizeFenceLang(block.language) !== "mermaid"
  );
  let extractedCode: string | null = null;
  if (nonMermaidBlocks.length > 0) {
    const targetLang = preferredLanguage
      ? normalizeFenceLang(preferredLanguage)
      : "";

    const matchingBlocks = targetLang
      ? nonMermaidBlocks.filter(
          (b) => normalizeFenceLang(b.language) === targetLang
        )
      : [];

    const pool = matchingBlocks.length > 0 ? matchingBlocks : nonMermaidBlocks;
    const primary = pool.reduce((best, current) =>
      current.code.length >= best.code.length ? current : best
    );
    extractedCode = primary.code;
  }

  return {
    thinking: thinkParts.join("\n\n"),
    answer,
    extractedCode,
    proposedFiles,
    mermaidCode,
  };
}
