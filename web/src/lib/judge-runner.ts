"use client";

import { runPythonInBrowser, stopPythonRunner } from "@/lib/pyodide-runner";
import {
  normalizeJudgeOutput,
  type JudgeSummary,
  type JudgeVerdict,
  type TestCase,
  type TestCaseResult,
} from "@/types/judge";
import type { VfsMap } from "@/types/vfs";

export interface RunPyodideJudgeOptions {
  code: string;
  entryPath: string;
  files: VfsMap;
  tests: TestCase[];
  timeLimitSec?: number;
  onProgress?: (completed: number, total: number, currentName: string) => void;
}

function classifyPythonError(errorText: string): JudgeVerdict {
  if (/SyntaxError|IndentationError|TabError/.test(errorText)) {
    return "CE";
  }
  return "RE";
}

/**
 * Runs a batch of test cases sequentially inside the local Pyodide Web Worker
 * with a per-case timeout (default 2s). On TLE, the worker is terminated and
 * recreated lazily on the next test case. Zero API cost.
 */
export async function runPyodideJudge(
  options: RunPyodideJudgeOptions
): Promise<JudgeSummary> {
  const timeLimitSec =
    typeof options.timeLimitSec === "number" && options.timeLimitSec > 0
      ? options.timeLimitSec
      : 2;
  const timeoutMs = Math.max(250, Math.round(timeLimitSec * 1000));

  const results: TestCaseResult[] = [];

  for (let i = 0; i < options.tests.length; i++) {
    const tc = options.tests[i];
    options.onProgress?.(i, options.tests.length, tc.name);

    let timedOut = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const runPromise = runPythonInBrowser({
      code: options.code,
      entryPath: options.entryPath,
      files: options.files,
      stdin: tc.input,
    });

    const timeoutPromise = new Promise<"timeout">((resolve) => {
      timerId = setTimeout(() => {
        timedOut = true;
        stopPythonRunner();
        resolve("timeout");
      }, timeoutMs);
    });

    const outcome = await Promise.race([runPromise, timeoutPromise]);
    if (timerId !== null) clearTimeout(timerId);

    if (outcome === "timeout" || timedOut) {
      results.push({
        id: tc.id,
        name: tc.name,
        verdict: "TLE",
        actualOutput: "",
        expectedOutput: tc.expectedOutput,
        error: `Time Limit Exceeded (${timeLimitSec.toFixed(1)}s). Pyodide worker was terminated and will restart for the next test.`,
        timeSec: timeLimitSec,
        memoryKb: 0,
      });
      continue;
    }

    const actualOutput = outcome.output ?? "";
    const errorText = outcome.error ?? "";
    const timeSec = typeof outcome.time === "number" ? outcome.time : 0;

    if (outcome.exitCode !== 0) {
      const verdict =
        outcome.status === "stopped"
          ? "TLE"
          : classifyPythonError(errorText);
      results.push({
        id: tc.id,
        name: tc.name,
        verdict,
        actualOutput,
        expectedOutput: tc.expectedOutput,
        error: errorText || `Exited with code ${outcome.exitCode ?? 1}.`,
        timeSec,
        memoryKb: 0,
      });
      continue;
    }

    const matches =
      normalizeJudgeOutput(actualOutput) ===
      normalizeJudgeOutput(tc.expectedOutput);

    results.push({
      id: tc.id,
      name: tc.name,
      verdict: matches ? "AC" : "WA",
      actualOutput,
      expectedOutput: tc.expectedOutput,
      error: errorText,
      timeSec,
      memoryKb: 0,
    });
  }

  options.onProgress?.(options.tests.length, options.tests.length, "Done");

  const passed = results.filter((r) => r.verdict === "AC").length;
  const maxTimeSec = results.reduce(
    (max, item) => (item.timeSec > max ? item.timeSec : max),
    0
  );
  const firstFail = results.find((r) => r.verdict !== "AC");
  const overallVerdict = firstFail ? firstFail.verdict : "AC";

  return {
    passed,
    total: results.length,
    overallVerdict,
    maxTimeSec,
    results,
    runtime: "pyodide",
  };
}
