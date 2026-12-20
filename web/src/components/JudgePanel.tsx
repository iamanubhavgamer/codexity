"use client";

import { getActiveAiRequestConfig } from "@/lib/byok";

import { useCallback, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Wrench,
  XCircle,
} from "lucide-react";
import { parseAiResponse } from "@/lib/ai-response";
import {
  STARTER_DSA_TEST_CASES,
  createTestCaseId,
  normalizeJudgeOutput,
  type JudgeSummary,
  type JudgeVerdict,
  type TestCase,
  type TestCaseResult,
} from "@/types/judge";
import type { VfsFile } from "@/types/vfs";

interface JudgePanelProps {
  activeFile: VfsFile | null;
  testCases: TestCase[];
  onTestCasesChange: (next: TestCase[]) => void;
  summary: JudgeSummary | null;
  isJudging: boolean;
  judgeProgress: string | null;
  judgeError: string | null;
  runtimeLabel: string;
  onRunAllTests: () => void;
  onFixFailingTest: (tc: TestCase, result: TestCaseResult) => void;
}

const VERDICT_STYLES: Readonly<Record<JudgeVerdict, string>> = {
  AC: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  WA: "border-red-500/40 bg-red-500/15 text-red-300",
  TLE: "border-amber-500/40 bg-amber-500/15 text-amber-300",
  RE: "border-rose-500/40 bg-rose-500/15 text-rose-300",
  CE: "border-rose-500/40 bg-rose-500/15 text-rose-300",
  ERR: "border-zinc-600 bg-zinc-800 text-zinc-300",
};

function parseGeneratedTests(rawJson: string): TestCase[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }

  const list = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" &&
        parsed !== null &&
        "tests" in parsed &&
        Array.isArray((parsed as { tests?: unknown }).tests)
      ? (parsed as { tests: unknown[] }).tests
      : null;

  if (!list || list.length === 0) return null;

  const valid: TestCase[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.input !== "string" || typeof record.expectedOutput !== "string") {
      continue;
    }
    const name =
      typeof record.name === "string" && record.name.trim()
        ? record.name.trim()
        : `AI Edge Case ${i + 1}`;
    valid.push({
      id: createTestCaseId("ai"),
      name,
      input: record.input,
      expectedOutput: record.expectedOutput,
    });
  }

  return valid.length > 0 ? valid : null;
}

function ExpectedVsActualDiff({
  expected,
  actual,
}: {
  expected: string;
  actual: string;
}) {
  const expectedLines = normalizeJudgeOutput(expected).split("\n");
  const actualLines = normalizeJudgeOutput(actual).split("\n");
  const maxLines = Math.max(expectedLines.length, actualLines.length);

  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <div className="overflow-hidden rounded border border-zinc-800 bg-zinc-950">
        <div className="border-b border-zinc-800 bg-zinc-900/70 px-2 py-1 text-[10px] font-semibold tracking-wider text-emerald-400 uppercase">
          Expected Output
        </div>
        <div className="max-h-32 overflow-auto font-mono text-[11px]">
          {Array.from({ length: maxLines }).map((_, idx) => {
            const expLine = expectedLines[idx];
            const actLine = actualLines[idx];
            const mismatch = expLine !== actLine;
            return (
              <div
                key={idx}
                className={`flex gap-2 px-2 py-0.5 ${
                  mismatch ? "bg-emerald-950/40 text-emerald-200" : "text-zinc-400"
                }`}
              >
                <span className="w-5 shrink-0 select-none text-right text-zinc-600">
                  {idx + 1}
                </span>
                <span className="whitespace-pre-wrap break-all">
                  {expLine ?? ""}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="overflow-hidden rounded border border-zinc-800 bg-zinc-950">
        <div className="border-b border-zinc-800 bg-zinc-900/70 px-2 py-1 text-[10px] font-semibold tracking-wider text-red-400 uppercase">
          Actual Output
        </div>
        <div className="max-h-32 overflow-auto font-mono text-[11px]">
          {Array.from({ length: maxLines }).map((_, idx) => {
            const expLine = expectedLines[idx];
            const actLine = actualLines[idx];
            const mismatch = expLine !== actLine;
            return (
              <div
                key={idx}
                className={`flex gap-2 px-2 py-0.5 ${
                  mismatch ? "bg-red-950/45 text-red-200" : "text-zinc-400"
                }`}
              >
                <span className="w-5 shrink-0 select-none text-right text-zinc-600">
                  {idx + 1}
                </span>
                <span className="whitespace-pre-wrap break-all">
                  {actLine ?? ""}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function JudgePanel({
  activeFile,
  testCases,
  onTestCasesChange,
  summary,
  isJudging,
  judgeProgress,
  judgeError,
  runtimeLabel,
  onRunAllTests,
  onFixFailingTest,
}: JudgePanelProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [isGenerating, setIsGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [problemNote, setProblemNote] = useState("");

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleAddCase = () => {
    const id = createTestCaseId("tc");
    const next: TestCase = {
      id,
      name: `Test ${testCases.length + 1}`,
      input: "",
      expectedOutput: "",
    };
    onTestCasesChange([...testCases, next]);
    setExpandedIds((prev) => ({ ...prev, [id]: true }));
  };

  const handleLoadPreset = () => {
    const cloned = STARTER_DSA_TEST_CASES.map((tc) => ({
      ...tc,
      id: createTestCaseId("dsa"),
    }));
    onTestCasesChange(cloned);
    setExpandedIds({ [cloned[0].id]: true });
  };

  const handleUpdateCase = (id: string, patch: Partial<TestCase>) => {
    onTestCasesChange(
      testCases.map((tc) => (tc.id === id ? { ...tc, ...patch } : tc))
    );
  };

  const handleDeleteCase = (id: string) => {
    onTestCasesChange(testCases.filter((tc) => tc.id !== id));
  };

  const handleMoveCase = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= testCases.length) return;
    const next = [...testCases];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onTestCasesChange(next);
  };

  const handleGenerateEdgeCases = useCallback(async () => {
    if (!activeFile || isGenerating) return;
    setIsGenerating(true);
    setGenError(null);

    try {
      const prompt = problemNote.trim()
        ? `Generate 5-8 edge-case test cases for this problem and code:\n${problemNote.trim()}`
        : `Generate 5-8 high-value edge-case test cases (basic, minimum bounds, zero/negative, duplicates, 64-bit overflow/large boundary) matching the stdin/stdout format of \`${activeFile.path}\`.`;

      const aiCfg = getActiveAiRequestConfig();
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: aiCfg.headers,
        body: JSON.stringify({
          mode: "generate-tests",
          provider: aiCfg.provider,
          model: aiCfg.model,
          stream: false,
          messages: [{ role: "user", content: prompt }],
          activeFile: {
            path: activeFile.path,
            language: activeFile.language,
            content: activeFile.content,
          },
        }),
      });

      const data = (await response.json()) as {
        answer?: string;
        thinking?: string;
        extractedCode?: string | null;
        error?: string;
      };

      if (!response.ok) {
        setGenError(
          typeof data.error === "string"
            ? data.error
            : `Failed to generate test cases (HTTP ${response.status}).`
        );
        return;
      }

      const parsed = parseAiResponse(data.answer ?? "", data.thinking, "json");
      const jsonCandidate =
        (typeof data.extractedCode === "string" && data.extractedCode.trim()) ||
        (parsed.extractedCode?.trim() ?? "") ||
        parsed.answer.trim();

      const generated = parseGeneratedTests(jsonCandidate);
      if (!generated) {
        setGenError(
          "AI response did not contain valid JSON test cases. Expected an array of { name, input, expectedOutput }."
        );
        return;
      }

      onTestCasesChange([...testCases, ...generated]);
      setExpandedIds((prev) => ({
        ...prev,
        [generated[0].id]: true,
      }));
    } catch {
      setGenError("Network error while calling /api/chat for edge cases.");
    } finally {
      setIsGenerating(false);
    }
  }, [activeFile, isGenerating, problemNote, testCases, onTestCasesChange]);

  const resultById = new Map<string, TestCaseResult>(
    (summary?.results ?? []).map((res) => [res.id, res])
  );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-zinc-950 text-xs">
      {/* Toolbar & Summary Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-900/50 px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onRunAllTests}
            disabled={isJudging || !activeFile || testCases.length === 0}
            className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isJudging ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Play className="h-3 w-3 fill-current" />
            )}
            {isJudging ? (judgeProgress ?? "Judging…") : "Run All Tests"}
          </button>

          <button
            type="button"
            onClick={() => void handleGenerateEdgeCases()}
            disabled={isGenerating || !activeFile}
            className="inline-flex items-center gap-1.5 rounded border border-violet-500/40 bg-violet-600/20 px-2.5 py-1 text-[11px] font-medium text-violet-200 transition-colors hover:bg-violet-600/35 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isGenerating ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3" />
            )}
            {isGenerating ? "Generating…" : "Generate Edge Cases with AI"}
          </button>

          <button
            type="button"
            onClick={handleAddCase}
            className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            <Plus className="h-3 w-3" />
            Add Case
          </button>

          <button
            type="button"
            onClick={handleLoadPreset}
            title="Load Two Sum / Overflow Sum sample cases"
            className="rounded border border-zinc-800 bg-zinc-900/70 px-2 py-1 text-[11px] text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
          >
            DSA Preset
          </button>

          <span className="rounded bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-500">
            {runtimeLabel}
          </span>
        </div>

        {summary && (
          <div className="flex items-center gap-2 font-mono text-[11px]">
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                summary.passed === summary.total
                  ? VERDICT_STYLES.AC
                  : VERDICT_STYLES[
                      (summary.overallVerdict as JudgeVerdict) in VERDICT_STYLES
                        ? (summary.overallVerdict as JudgeVerdict)
                        : "WA"
                    ]
              }`}
            >
              {summary.passed === summary.total ? (
                <CheckCircle2 className="h-3 w-3" />
              ) : (
                <XCircle className="h-3 w-3" />
              )}
              Passed {summary.passed} / {summary.total}
            </span>
            <span className="inline-flex items-center gap-1 text-[10px] text-zinc-400">
              <Clock className="h-3 w-3 text-zinc-500" />
              max {summary.maxTimeSec.toFixed(3)}s
            </span>
          </div>
        )}
      </div>

      {/* Optional Problem Statement for AI Edge-Case Generator */}
      <div className="shrink-0 border-b border-zinc-800/60 bg-zinc-950 px-3 py-1.5">
        <input
          type="text"
          value={problemNote}
          onChange={(event) => setProblemNote(event.target.value)}
          placeholder="Optional problem statement hint for AI edge-case generation (e.g. 'read two ints a b, print a+b')…"
          aria-label="Problem statement hint"
          className="w-full rounded border border-zinc-800 bg-zinc-900/70 px-2.5 py-1 text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:border-violet-500/60 focus:outline-none"
        />
      </div>

      {/* Errors */}
      {(judgeError || genError) && (
        <div className="flex shrink-0 items-center gap-2 border-b border-rose-500/35 bg-rose-950/30 px-3 py-1.5 text-[11px] text-rose-200">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span className="flex-1 whitespace-pre-wrap break-words">
            {judgeError || genError}
          </span>
          {genError && (
            <button
              type="button"
              onClick={() => setGenError(null)}
              className="text-rose-300 underline hover:text-rose-100"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Test Cases List */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {testCases.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-zinc-500">
            <p>
              No test cases for{" "}
              <code className="font-mono text-zinc-300">
                {activeFile?.path ?? "this file"}
              </code>
              .
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleLoadPreset}
                className="rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
              >
                Load DSA Preset
              </button>
              <button
                type="button"
                onClick={handleAddCase}
                className="rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
              >
                Add Empty Case
              </button>
            </div>
          </div>
        ) : (
          <ul className="space-y-1.5">
            {testCases.map((tc, index) => {
              const result = resultById.get(tc.id);
              const isExpanded = Boolean(expandedIds[tc.id]) || (result !== undefined && result.verdict !== "AC" && expandedIds[tc.id] !== false);
              const failed = result !== undefined && result.verdict !== "AC";

              return (
                <li
                  key={tc.id}
                  className="overflow-hidden rounded-md border border-zinc-800 bg-zinc-900/50"
                >
                  {/* Row Header */}
                  <div className="flex items-center justify-between gap-2 px-2 py-1.5">
                    <button
                      type="button"
                      onClick={() => toggleExpand(tc.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      )}
                      <span className="truncate font-medium text-zinc-200">
                        {tc.name}
                      </span>
                      {result && (
                        <span
                          className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${VERDICT_STYLES[result.verdict]}`}
                        >
                          {result.verdict}
                        </span>
                      )}
                      {result && (
                        <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                          {result.timeSec.toFixed(3)}s
                        </span>
                      )}
                    </button>

                    <div className="flex shrink-0 items-center gap-0.5">
                      {failed && result && (
                        <button
                          type="button"
                          onClick={() => onFixFailingTest(tc, result)}
                          className="mr-1 inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] font-medium text-rose-200 transition-colors hover:bg-rose-500/25"
                        >
                          <Wrench className="h-3 w-3" />
                          Fix Failing Test with AI
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleMoveCase(index, -1)}
                        disabled={index === 0}
                        title="Move Up"
                        aria-label={`Move ${tc.name} up`}
                        className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-30"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMoveCase(index, 1)}
                        disabled={index === testCases.length - 1}
                        title="Move Down"
                        aria-label={`Move ${tc.name} down`}
                        className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-30"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteCase(tc.id)}
                        title="Delete Test Case"
                        aria-label={`Delete ${tc.name}`}
                        className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {/* Expanded Editor + Result Diff */}
                  {isExpanded && (
                    <div className="space-y-2 border-t border-zinc-800/80 bg-zinc-950/60 p-2.5">
                      <div className="flex items-center gap-2">
                        <label className="text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
                          Name
                        </label>
                        <input
                          type="text"
                          value={tc.name}
                          onChange={(event) =>
                            handleUpdateCase(tc.id, { name: event.target.value })
                          }
                          className="flex-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-200 focus:border-blue-500/60 focus:outline-none"
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="space-y-1">
                          <label className="text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
                            Input (stdin)
                          </label>
                          <textarea
                            value={tc.input}
                            onChange={(event) =>
                              handleUpdateCase(tc.id, { input: event.target.value })
                            }
                            rows={2}
                            spellCheck={false}
                            className="w-full resize-y rounded border border-zinc-800 bg-zinc-900 p-2 font-mono text-[11px] text-zinc-100 focus:border-blue-500/60 focus:outline-none"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
                            Expected Output
                          </label>
                          <textarea
                            value={tc.expectedOutput}
                            onChange={(event) =>
                              handleUpdateCase(tc.id, {
                                expectedOutput: event.target.value,
                              })
                            }
                            rows={2}
                            spellCheck={false}
                            className="w-full resize-y rounded border border-zinc-800 bg-zinc-900 p-2 font-mono text-[11px] text-zinc-100 focus:border-blue-500/60 focus:outline-none"
                          />
                        </div>
                      </div>

                      {result && result.verdict === "WA" && (
                        <ExpectedVsActualDiff
                          expected={result.expectedOutput}
                          actual={result.actualOutput}
                        />
                      )}

                      {result && result.error && (
                        <div className="space-y-1">
                          <span className="text-[10px] font-semibold tracking-wider text-rose-400 uppercase">
                            Diagnostics / stderr
                          </span>
                          <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-words rounded border border-rose-500/35 bg-rose-950/35 p-2 font-mono text-[11px] text-rose-200">
                            {result.error}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
