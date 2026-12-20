import { NextResponse } from "next/server";
import {
  RUN_LIMITS,
  getCompilerId,
  type RunFilePayload,
  type RunResponse,
} from "@/lib/compilers";
import { normalizePath } from "@/lib/contracts/vfs";

export const maxDuration = 40;

const ONLINECOMPILER_URL = "https://api.onlinecompiler.io/api/run-code-sync/";
const textEncoder = new TextEncoder();

interface UpstreamRunResponse {
  output?: unknown;
  error?: unknown;
  status?: unknown;
  exit_code?: unknown;
  time?: unknown;
  memory?: unknown;
  message?: unknown;
  detail?: unknown;
}

function byteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

function toNullableNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(request: Request) {
  const apiKey = process.env.ONLINECOMPILER_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      {
        error:
          "Server is missing ONLINECOMPILER_API_KEY. Set it in web/.env.local and restart the dev server.",
      },
      { status: 500 }
    );
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return NextResponse.json(
      { error: "Unable to read request body." },
      { status: 400 }
    );
  }
  if (byteLength(rawText) > 1536 * 1024) {
    return NextResponse.json(
      { error: "Execution request payload exceeds 1.5 MB limit." },
      { status: 413 }
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(rawText);
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  if (!isPlainObject(body)) {
    return NextResponse.json(
      { error: "Request body must be a JSON object." },
      { status: 400 }
    );
  }

  const language = body.language;
  if (typeof language !== "string" || !language.trim()) {
    return NextResponse.json(
      { error: "Field 'language' must be a non-empty string." },
      { status: 400 }
    );
  }

  const compiler = getCompilerId(language);
  if (!compiler) {
    return NextResponse.json(
      { error: `Unsupported execution language: "${language}".` },
      { status: 400 }
    );
  }

  const code = body.code;
  if (typeof code !== "string") {
    return NextResponse.json(
      { error: "Field 'code' must be a string." },
      { status: 400 }
    );
  }

  const input = body.input === undefined ? "" : body.input;
  if (typeof input !== "string") {
    return NextResponse.json(
      { error: "Field 'input' must be a string when provided." },
      { status: 400 }
    );
  }

  const rawFiles = body.files === undefined ? [] : body.files;
  if (!Array.isArray(rawFiles)) {
    return NextResponse.json(
      { error: "Field 'files' must be an array when provided." },
      { status: 400 }
    );
  }

  if (rawFiles.length > RUN_LIMITS.maxFiles) {
    return NextResponse.json(
      { error: `Too many helper files (max ${RUN_LIMITS.maxFiles}).` },
      { status: 400 }
    );
  }

  let totalBytes = byteLength(code);
  const seenNames = new Set<string>();
  const sanitizedFiles: RunFilePayload[] = [];

  for (const entry of rawFiles) {
    if (
      !isPlainObject(entry) ||
      typeof entry.name !== "string" ||
      typeof entry.content !== "string"
    ) {
      return NextResponse.json(
        { error: "Each helper file must have string 'name' and 'content'." },
        { status: 400 }
      );
    }

    const normalizedName = normalizePath(entry.name);
    if (!normalizedName) {
      return NextResponse.json(
        { error: `Invalid helper file path: "${entry.name}".` },
        { status: 400 }
      );
    }

    const lower = normalizedName.toLowerCase();
    if (seenNames.has(lower)) {
      return NextResponse.json(
        { error: `Duplicate helper file path: "${normalizedName}".` },
        { status: 400 }
      );
    }
    seenNames.add(lower);

    totalBytes += byteLength(normalizedName) + byteLength(entry.content);
    if (totalBytes > RUN_LIMITS.maxTotalBytes) {
      return NextResponse.json(
        { error: "Total source size exceeds the 1 MB limit." },
        { status: 413 }
      );
    }

    sanitizedFiles.push({ name: normalizedName, content: entry.content });
  }

  if (totalBytes > RUN_LIMITS.maxTotalBytes) {
    return NextResponse.json(
      { error: "Source code exceeds the 1 MB limit." },
      { status: 413 }
    );
  }

  const upstreamPayload: {
    compiler: string;
    code: string;
    input?: string;
    files?: RunFilePayload[];
  } = {
    compiler,
    code,
  };

  if (input.length > 0) {
    upstreamPayload.input = input;
  }
  if (sanitizedFiles.length > 0) {
    upstreamPayload.files = sanitizedFiles;
  }

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(ONLINECOMPILER_URL, {
      method: "POST",
      headers: {
        // OnlineCompiler.io expects the raw API key (no "Bearer " prefix).
        Authorization: apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(upstreamPayload),
      signal: AbortSignal.timeout(RUN_LIMITS.timeoutMs),
    });
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === "TimeoutError";
    return NextResponse.json(
      {
        error: isTimeout
          ? "Code execution timed out while waiting for the compiler service."
          : "Failed to reach the compiler service.",
      },
      { status: isTimeout ? 504 : 502 }
    );
  }

  let rawData: UpstreamRunResponse;
  try {
    rawData = (await upstreamResponse.json()) as UpstreamRunResponse;
  } catch {
    return NextResponse.json(
      { error: "Compiler service returned an invalid response." },
      { status: 502 }
    );
  }

  if (!upstreamResponse.ok) {
    const upstreamMessage =
      typeof rawData.error === "string"
        ? rawData.error
        : typeof rawData.detail === "string"
          ? rawData.detail
          : typeof rawData.message === "string"
            ? rawData.message
            : `Compiler service returned HTTP ${upstreamResponse.status}.`;
    const status = upstreamResponse.status === 429 ? 429 : 502;
    const finalError =
      status === 429
        ? "Cloud compiler free-tier rate limit reached (HTTP 429). Wait a moment and retry, or use Browser · Pyodide mode for Python."
        : upstreamMessage;
    return NextResponse.json({ error: finalError }, { status });
  }

  const exitCode = toNullableNumber(rawData.exit_code);
  const normalized: RunResponse = {
    output: typeof rawData.output === "string" ? rawData.output : "",
    error: typeof rawData.error === "string" ? rawData.error : "",
    status:
      typeof rawData.status === "string" && rawData.status.trim() !== ""
        ? rawData.status
        : exitCode === 0
          ? "success"
          : "error",
    exitCode,
    time: toNullableNumber(rawData.time),
    memory: toNullableNumber(rawData.memory),
  };

  return NextResponse.json(normalized, { status: 200 });
}
