/**
 * Shared Qwen3 / LLM reasoning & code extraction helpers.
 * Pure TypeScript — safe to import on both server and client.
 */

export interface ParsedAiResponse {
  thinking: string;
  answer: string;
  extractedCode: string | null;
}

export interface CodeBlock {
  language: string;
  code: string;
}

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  ts: "typescript",
  tsx: "typescript",
  typescript: "typescript",
  js: "javascript",
  jsx: "javascript",
  javascript: "javascript",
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
};

function normalizeFenceLang(raw: string): string {
  const lowered = raw.trim().toLowerCase();
  return LANGUAGE_ALIASES[lowered] ?? lowered;
}

/**
 * Extracts all fenced code blocks from sanitized answer text (no <think> blocks).
 */
export function extractCodeBlocks(answer: string): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  const fenceRegex = /```([a-zA-Z0-9_+#.-]*)\r?\n([\s\S]*?)```/g;

  for (const match of answer.matchAll(fenceRegex)) {
    const language = (match[1] || "plaintext").trim();
    const code = match[2].replace(/\r?\n$/, "");
    blocks.push({ language, code });
  }

  return blocks;
}

/**
 * Separates reasoning (<think>...</think> or external thinking field) from the
 * user-facing answer and extracts the primary fenced code block without ever
 * letting <think> content leak into `extractedCode`.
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

  // Extract and strip an unclosed <think>... tail (common during streaming or truncated replies).
  const unclosedIdx = cleaned.search(/<think>/i);
  if (unclosedIdx !== -1) {
    const partial = cleaned.slice(unclosedIdx + "<think>".length).trim();
    if (partial) thinkParts.push(partial);
    cleaned = cleaned.slice(0, unclosedIdx);
  }

  const answer = cleaned.trim();
  const blocks = extractCodeBlocks(answer);

  let extractedCode: string | null = null;
  if (blocks.length > 0) {
    const targetLang = preferredLanguage
      ? normalizeFenceLang(preferredLanguage)
      : "";

    const matchingBlocks = targetLang
      ? blocks.filter((b) => normalizeFenceLang(b.language) === targetLang)
      : [];

    const pool = matchingBlocks.length > 0 ? matchingBlocks : blocks;
    // Prefer the longest fenced block (usually the complete file rather than a snippet).
    const primary = pool.reduce((best, current) =>
      current.code.length >= best.code.length ? current : best
    );
    extractedCode = primary.code;
  }

  return {
    thinking: thinkParts.join("\n\n"),
    answer,
    extractedCode,
  };
}
