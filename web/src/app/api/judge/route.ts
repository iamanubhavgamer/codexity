import { NextResponse } from "next/server";
import { RUN_LIMITS, getCompilerId } from "@/lib/compilers";
import {
  normalizeJudgeOutput,
  type JudgeSummary,
  type JudgeVerdict,
  type TestCase,
  type TestCaseResult,
} from "@/types/judge";

export const maxDuration = 60;

const ONLINECOMPILER_TESTS_URL = "https://api.onlinecompiler.io/api/run-tests/";
const MAX_TESTS = 50;

interface UpstreamTestResult {
  test?: unknown;
  verdict?: unknown;
  status?: unknown;
  output?: unknown;
  error?: unknown;
  exit_code?: unknown;
  time?: unknown;
  memory?: unknown;
  hidden?: unknown;
}

interface UpstreamJudgeResponse {
  status?: unknown;
  verdict?: unknown;
  error?: unknown;
  detail?: unknown;
  message?: unknown;
  passed?: unknown;
  total?: unknown;
  tests?: unknown;
  results?: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toNumberOrZero(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function toOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function mapVerdict(rawVerdict: unknown, exitCode?: number): JudgeVerdict {
  const value = typeof rawVerdict === "string" ? rawVerdict.trim().toLowerCase() : "";

  if (value === "ac" || value === "accepted" || value === "passed" || value === "ok") {
    return "AC";
  }
  if (value === "wa" || value.includes("wrong")) {
    return "WA";
  }
  if (value === "tle" || value.includes("time")) {
    return "TLE";
  }
  if (value === "ce" || value.includes("compil")) {
    return "CE";
  }
  if (
    value === "re" ||
    value.includes("runtime") ||
    value.includes("memory") ||
    value.includes("output_limit")
  ) {
    return "RE";
  }
  if (typeof exitCode === "number" && exitCode === 124) return "TLE";
  if (typeof exitCode === "number" && exitCode !== 0) return "RE";
  return "ERR";
}

function computeOverallVerdict(results: TestCaseResult[], fallback?: string): string {
  if (results.length === 0) return fallback || "ERR";
  const allPassed = results.every((r) => r.verdict === "AC");
  if (allPassed) return "AC";
  const firstFail = results.find((r) => r.verdict !== "AC");
  return firstFail?.verdict ?? (fallback || "WA");
}

function parseTestCases(raw: unknown): TestCase[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_TESTS) {
    return null;
  }

  const parsed: TestCase[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isPlainObject(item)) return null;
    if (typeof item.input !== "string" || typeof item.expectedOutput !== "string") {
      return null;
    }
    parsed.push({
      id: typeof item.id === "string" && item.id.trim() ? item.id : `tc-${i + 1}`,
      name:
        typeof item.name === "string" && item.name.trim()
          ? item.name.trim()
          : `Test ${i + 1}`,
      input: item.input,
      expectedOutput: item.expectedOutput,
      hidden: false,
    });
  }
  return parsed;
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
  if (new TextEncoder().encode(rawText).byteLength > 256 * 1024) {
    return NextResponse.json(
      { error: "Judge request payload exceeds 256 KB limit." },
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
      { error: `Unsupported judge language: "${language}".` },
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

  const tests = parseTestCases(body.tests);
  if (!tests) {
    return NextResponse.json(
      { error: `Field 'tests' must contain 1–${MAX_TESTS} valid test cases.` },
      { status: 400 }
    );
  }

  const timeLimitSec =
    typeof body.timeLimitSec === "number" &&
    Number.isFinite(body.timeLimitSec) &&
    body.timeLimitSec > 0 &&
    body.timeLimitSec <= 15
      ? body.timeLimitSec
      : undefined;

  const upstreamPayload: {
    compiler: string;
    code: string;
    tests: { input: string; expected_output: string; hidden: boolean }[];
    time_limit?: number;
  } = {
    compiler,
    code,
    tests: tests.map((t) => ({
      input: t.input,
      expected_output: t.expectedOutput,
      hidden: false,
    })),
  };
  if (timeLimitSec !== undefined) {
    upstreamPayload.time_limit = timeLimitSec;
  }

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(ONLINECOMPILER_TESTS_URL, {
      method: "POST",
      headers: {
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
          ? "Judge request timed out while waiting for OnlineCompiler.io."
          : "Failed to reach OnlineCompiler.io judge service.",
      },
      { status: isTimeout ? 504 : 502 }
    );
  }

  let rawData: UpstreamJudgeResponse;
  try {
    rawData = (await upstreamResponse.json()) as UpstreamJudgeResponse;
  } catch {
    return NextResponse.json(
      { error: "Judge service returned an invalid JSON response." },
      { status: 502 }
    );
  }

  if (!upstreamResponse.ok) {
    const message =
      typeof rawData.error === "string"
        ? rawData.error
        : typeof rawData.detail === "string"
          ? rawData.detail
          : typeof rawData.message === "string"
            ? rawData.message
            : `Judge service returned HTTP ${upstreamResponse.status}.`;
    const finalMessage =
      upstreamResponse.status === 429
        ? "Cloud compiler free-tier rate limit reached (HTTP 429). Wait a few seconds and retry, or switch Python runs to Browser · Pyodide mode."
        : message;
    return NextResponse.json(
      { error: finalMessage },
      { status: upstreamResponse.status === 429 ? 429 : 502 }
    );
  }

  const rawArray = Array.isArray(rawData.tests)
    ? (rawData.tests as UpstreamTestResult[])
    : Array.isArray(rawData.results)
      ? (rawData.results as UpstreamTestResult[])
      : [];

  const topVerdict = mapVerdict(rawData.verdict ?? rawData.status);
  const topError = typeof rawData.error === "string" ? rawData.error : "";

  const results: TestCaseResult[] = tests.map((tc, index) => {
    const upstream =
      rawArray.find((entry) => entry.test === index) ?? rawArray[index];

    if (!upstream) {
      return {
        id: tc.id,
        name: tc.name,
        verdict: topVerdict === "CE" ? "CE" : "ERR",
        actualOutput: "",
        expectedOutput: tc.expectedOutput,
        error: topError || "No result returned for this test case.",
        timeSec: 0,
      };
    }

    const exitCode = toOptionalNumber(upstream.exit_code);
    const actualOutput = typeof upstream.output === "string" ? upstream.output : "";
    const rawErr =
      typeof upstream.error === "string" ? upstream.error : topError;

    let verdict = mapVerdict(upstream.verdict ?? upstream.status, exitCode);
    if (
      verdict === "WA" &&
      normalizeJudgeOutput(actualOutput) === normalizeJudgeOutput(tc.expectedOutput) &&
      !rawErr.trim()
    ) {
      verdict = "AC";
    }

    return {
      id: tc.id,
      name: tc.name,
      verdict,
      actualOutput,
      expectedOutput: tc.expectedOutput,
      error: rawErr,
      timeSec: toNumberOrZero(upstream.time),
      ...(toOptionalNumber(upstream.memory) !== undefined
        ? { memoryKb: toOptionalNumber(upstream.memory) }
        : {}),
    };
  });

  const passed = results.filter((r) => r.verdict === "AC").length;
  const maxTimeSec = results.reduce(
    (max, item) => (item.timeSec > max ? item.timeSec : max),
    0
  );

  const summary: JudgeSummary = {
    passed,
    total: results.length,
    overallVerdict: computeOverallVerdict(results, topVerdict),
    maxTimeSec,
    results,
    runtime: "cloud",
  };

  return NextResponse.json(summary, { status: 200 });
}
