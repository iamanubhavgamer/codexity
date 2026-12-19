/**
 * Competitive Programming / DSA Judge types & localStorage helpers.
 */

export type JudgeVerdict = "AC" | "WA" | "TLE" | "RE" | "CE" | "ERR";

export interface TestCase {
  id: string;
  name: string;
  input: string;
  expectedOutput: string;
  hidden?: boolean;
}

export interface TestCaseResult {
  id: string;
  name: string;
  verdict: JudgeVerdict;
  actualOutput: string;
  expectedOutput: string;
  error: string;
  timeSec: number;
  memoryKb?: number;
}

export interface JudgeSummary {
  passed: number;
  total: number;
  overallVerdict: string;
  maxTimeSec: number;
  results: TestCaseResult[];
  runtime: "pyodide" | "cloud";
}

export const TESTCASES_STORAGE_KEY = "codexity_testcases_v1" as const;

/**
 * Starter DSA preset ("Two Sum / Overflow Sum") with 3 sample cases
 * including a 64-bit integer boundary case.
 */
export const STARTER_DSA_TEST_CASES: TestCase[] = [
  {
    id: "dsa-sample-1",
    name: "Sample 1 · Basic",
    input: "2 7\n",
    expectedOutput: "9\n",
  },
  {
    id: "dsa-sample-2",
    name: "Sample 2 · Zero & Negative",
    input: "-15 15\n",
    expectedOutput: "0\n",
  },
  {
    id: "dsa-sample-3",
    name: "Sample 3 · 64-bit Boundary",
    input: "9007199254740992 1\n",
    expectedOutput: "9007199254740993\n",
  },
];

/**
 * Normalizes line endings and trims trailing whitespace per line and overall
 * for competitive programming output comparison.
 */
export function normalizeJudgeOutput(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .trim();
}

export function createTestCaseId(prefix = "tc"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 6)}`;
}

type PersistedTestMap = Record<string, TestCase[]>;

function readAllStoredTestCases(): PersistedTestMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(TESTCASES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    return parsed as PersistedTestMap;
  } catch {
    return {};
  }
}

export function loadTestCasesForFile(filePath: string): TestCase[] {
  if (typeof window === "undefined") return [];
  const all = readAllStoredTestCases();
  const list = all[filePath];
  if (!Array.isArray(list)) return [];

  return list
    .filter(
      (item): item is TestCase =>
        typeof item === "object" &&
        item !== null &&
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        typeof item.input === "string" &&
        typeof item.expectedOutput === "string"
    )
    .map((item) => ({
      id: item.id,
      name: item.name,
      input: item.input,
      expectedOutput: item.expectedOutput,
      ...(item.hidden === true ? { hidden: true } : {}),
    }));
}

export function saveTestCasesForFile(filePath: string, tests: TestCase[]): void {
  if (typeof window === "undefined") return;
  try {
    const all = readAllStoredTestCases();
    all[filePath] = tests;
    window.localStorage.setItem(TESTCASES_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}
