# Codexity — ARCHITECTURE

> **Status:** v1 contract (`CONTRACT_VERSION = 1`). Anything marked **MUST** is enforced by code or CI; changing it requires bumping the contract version.

Codexity is a ₹0-cost, browser-first AI coding IDE and self-healing engineering platform. The same sandbox that runs a user's code also verifies training data and produces RL rewards for our own model, **Codexity-Coder**.

---

## 0. Invariants

1. **₹0.** No paid GPU, no card on file with any provider. Free-tier exhaustion must *degrade* service (failover, throttling), never bill.
2. **Browser-first execution.** Untrusted code **MUST NOT** run on Vercel functions. It runs in the browser (WebContainers / Pyodide / sandboxed iframe) or on the isolated judge host.
3. **One edit contract.** `VfsMap` + unified diffs. Models emit patches, not whole files (single gated exception in §3.6).
4. **One model door.** UI code imports `streamChat()` only. No UI file imports Groq, Gemini, OpenRouter, Ollama, WebLLM or any vendor SDK.
5. **One sandbox, two consumers.** The IDE and `/ai` use identical `ExecutionRequest` / `ExecutionResult` shapes.
6. **Contracts are canonical in `web/src/lib/contracts/`.** `/sandbox` and `/ai` consume generated JSON Schema (§6.3). Vercel builds with Root Directory `web`, so `/web` never imports from sibling folders.

---

## 1. System Overview & Data Flow

```mermaid
flowchart LR
  subgraph Browser["Browser — /web (Next.js App Router)"]
    UI["Monaco editor + chat panel"]
    VFS["VFS: VfsMap<br/>localStorage codexity_vfs_v1"]
    PARSE["Patch parser + applier"]
    ROUTER["Execution Router"]
    WC["WebContainers<br/>JS / TS / React + preview"]
    PY["Pyodide worker<br/>Python"]
    BLLM["Browser ModelProvider<br/>WebLLM / WebGPU Coder"]
  end

  subgraph Vercel["Vercel — /web/src/app/api"]
    CHAT["/api/chat<br/>Model Router (SSE)"]
    EXEC["/api/execute<br/>validating, rate-limited proxy"]
  end

  subgraph Providers["Model providers (swappable)"]
    FREE["Groq / Gemini / OpenRouter"]
    OLL["Ollama qwen3:8b (dev only)"]
    ZG["Codexity-Coder 8B<br/>HF ZeroGPU endpoint"]
  end

  subgraph Sandbox["/sandbox — judge"]
    JUDGE["Judge API<br/>C, C++, Java, Rust, Go, C#, SQL, Bash…"]
  end

  subgraph AI["/ai — training & reward loop"]
    FACTORY["Dataset factory<br/>(execution-verified)"]
    TRAIN["QLoRA → GRPO"]
    HF["Hugging Face Hub"]
  end

  UI -->|edit| VFS
  UI -->|"streamChat()"| CHAT
  CHAT -->|"SSE StreamChunk"| UI
  CHAT --> FREE
  CHAT --> OLL
  CHAT --> ZG
  UI -->|"```diff blocks"| PARSE
  PARSE -->|"FilePatch[] → PatchSetResult"| VFS
  VFS -->|snapshot| ROUTER
  ROUTER --> WC
  ROUTER --> PY
  ROUTER --> EXEC
  EXEC -->|"HMAC-signed"| JUDGE
  UI -.->|"browser-located provider"| BLLM

  FACTORY -->|ExecutionRequest| JUDGE
  TRAIN -->|"reward = f(ExecutionResult)"| JUDGE
  TRAIN --> HF
  HF -.->|"ModelProviderConfig swap"| ZG
  HF -.->|"WebLLM artifact"| BLLM
```

### 1.1 Edit loop (happy path)

1. User prompt → `streamChat()` → `POST /api/chat` → provider → SSE `StreamChunk`s.
2. Client accumulates `delta` text, extracts fenced `diff` blocks → `FilePatch[]`.
3. `applyPatchSet()` runs on a **draft copy** of the VFS; Monaco shows an inline diff preview.
4. User accepts → draft is committed to the VFS as **one undo step**.
5. User hits Run → Execution Router picks a runtime → `ExecutionResult` in the output panel.
6. If it failed and healing is on → self-healing loop (§4.4).

### 1.2 Repo layout

```
~/projects/codexity
├── web/        Next.js (App Router, TS, Tailwind, @monaco-editor/react, lucide-react) → Vercel, Root Directory: web
│   └── src/
│       ├── app/api/{chat,execute}/route.ts
│       └── lib/{contracts,vfs,patch,exec,model}/
├── sandbox/    Judge API + TS client; same contracts as the IDE
└── ai/
    ├── nano/       from-scratch PyTorch learning labs
    ├── data/       legal, execution-verified dataset factory
    └── train/      QLoRA SFT → GRPO (reward from /sandbox)
```

---

## 2. Virtual File System (VFS) Contract

### 2.1 Types

```ts
// web/src/lib/contracts/vfs.ts
export type VfsPath = string; // normalized: relative, "/" separators, no leading "/" or "./"

export type LanguageId =
  | 'javascript' | 'typescript' | 'jsx' | 'tsx' | 'html' | 'css' | 'json'
  | 'python' | 'c' | 'cpp' | 'java' | 'rust' | 'go' | 'csharp'
  | 'sql' | 'bash' | 'markdown' | 'plaintext';

export interface VfsFile {
  path: VfsPath;        // MUST equal its key in VfsMap
  content: string;      // LF line endings, UTF-8
  language: LanguageId; // derived via languageFromPath(); overridable
  version: number;      // starts at 1; +1 on every committed write
  updatedAt: number;    // epoch ms (never rendered during SSR)
  readOnly?: boolean;
}

export type VfsMap = Record<VfsPath, VfsFile>; // flat; "folders" are just path prefixes

export const VFS_LIMITS = {
  maxFiles: 500,
  maxFileBytes: 1_000_000,   // 1 MB
  maxTotalBytes: 4_000_000,  // stays under the ~5 MB localStorage quota
  maxPathLength: 512,
  maxSegmentLength: 255,
} as const;
```

### 2.2 Path normalization

`normalizePath(input: string): VfsPath | null` is the **only** way a path enters the system (UI, persistence load, patch parser, execution snapshots). `null` means reject.

Rules, applied in order:

1. Input **MUST** be a string; apply Unicode NFC; trim.
2. Convert `\` → `/`; collapse repeated `/`; drop `.` segments; strip leading `/` and trailing `/`.
3. Reject if empty, contains control chars (`\x00–\x1f`), or starts with `~` or a drive letter (`/^[a-zA-Z]:/`).
4. **Reject any `..` segment** (never resolve it — models must not be able to "walk").
5. Reject segments containing `<>:"|?*`; reject segment length > 255 or total length > 512.
6. Reject writes under reserved prefixes `.git/` and `node_modules/` (managed by the runtime, not the user).
7. Paths are **case-sensitive**; creating a path that differs from an existing one only by case is rejected (`PATH_COLLISION`) so exports work on case-insensitive filesystems.

### 2.3 Persistence — SSR-safe `localStorage`

Storage key: **`codexity_vfs_v1`**. Envelope:

```ts
interface PersistedVfs { v: 1; savedAt: number; files: VfsMap }
```

Hydration rules (these prevent Next.js hydration mismatches):

- **Server render and first client render use the identical `DEFAULT_VFS`.** Never read `localStorage` in render or in a `useState` initializer.
- Load in `useEffect` after mount, then flip `hydrated = true`.
- **Do not write until `hydrated`** (otherwise the default VFS overwrites the user's saved work).
- Editor and any content derived from persisted data render client-only (`dynamic(..., { ssr: false })`) or behind a skeleton until `hydrated`.
- No `Date.now()`, `Math.random()` or `localStorage`-derived values in SSR-rendered markup.
- Saves are debounced (500 ms), wrapped in `try/catch` (quota / private mode), and refused if over `maxTotalBytes`; on failure surface a non-blocking "not saved" indicator.
- On load: `JSON.parse` in `try/catch` → validate shape → **re-normalize every key** and drop invalid entries → enforce limits → else fall back to `DEFAULT_VFS` and keep the corrupt blob under `codexity_vfs_v1_corrupt` for recovery.
- Multi-tab: listen to the `storage` event; last-writer-wins at file level using `version`/`updatedAt`.
- Schema changes bump the key (`_v2`) with a one-way migration from `_v1`.

```ts
// web/src/lib/vfs/useVfs.ts
'use client';
import { useEffect, useState } from 'react';

const STORAGE_KEY = 'codexity_vfs_v1';

export function useVfs() {
  const [vfs, setVfs] = useState<VfsMap>(DEFAULT_VFS);   // identical on server + first client render
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    const loaded = loadVfs(STORAGE_KEY);                 // guarded: typeof window, try/catch, validate
    if (loaded) setVfs(loaded);
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    const t = setTimeout(() => saveVfs(STORAGE_KEY, vfs), 500);
    return () => clearTimeout(t);
  }, [vfs, hydrated]);

  return { vfs, setVfs, hydrated };
}
```

---

## 3. Unified Diff / Patch Protocol

Models **MUST** emit minimal unified diffs. The patch layer is pure, deterministic and has no I/O, so it is unit-testable and reusable in `/ai` evals.

### 3.1 Types

```ts
// web/src/lib/contracts/patch.ts
export type PatchOp = 'create' | 'modify' | 'delete' | 'rename' | 'replace';

export interface FilePatch {
  id: string;
  path: VfsPath;            // target (old path for rename)
  op: PatchOp;
  baseVersion?: number;     // if set, MUST equal VfsFile.version or VERSION_CONFLICT
  diff?: string;            // modify / rename-with-edits: hunks only (no file headers)
  content?: string;         // create / replace: full text
  newPath?: VfsPath;        // rename
  origin: 'model' | 'user' | 'fallback'; // 'replace' is legal only with origin 'fallback'
}

export type PatchErrorCode =
  | 'PATH_INVALID' | 'PATH_OUT_OF_BOUNDS' | 'PATH_COLLISION'
  | 'FILE_NOT_FOUND' | 'FILE_EXISTS' | 'READ_ONLY'
  | 'HUNK_MALFORMED' | 'HUNK_CONTEXT_MISMATCH' | 'HUNK_AMBIGUOUS' | 'HUNK_ORDER'
  | 'VERSION_CONFLICT' | 'LIMIT_EXCEEDED' | 'OP_NOT_ALLOWED';

export interface PatchResult {
  id: string;
  path: VfsPath;
  ok: boolean;
  newVersion?: number;
  hunksApplied: number;
  hunksRejected: number;
  fuzz: 0 | 1;                         // 0 = exact, 1 = trailing-whitespace/CRLF tolerant
  warnings: string[];                  // e.g. 'COUNT_RECOMPUTED', 'OFFSET_APPLIED:+7'
  error?: { code: PatchErrorCode; message: string; hunkIndex?: number };
}

export interface PatchSetResult {
  ok: boolean;                         // true only if EVERY patch applied
  results: PatchResult[];
  vfs: VfsMap;                         // new map if ok, otherwise the unchanged input
}

export function parsePatches(modelText: string): { patches: FilePatch[]; errors: PatchResult[] };
export function applyPatchSet(vfs: VfsMap, patches: FilePatch[], opts?: { strictCounts?: boolean }): PatchSetResult;
```

### 3.2 Wire format (what the model emits)

Only fenced `diff` (or `patch`) blocks are parsed; surrounding prose is ignored. One section per file:

```diff
--- a/src/main.py
+++ b/src/main.py
@@ -3,4 +3,5 @@
 def add(a, b):
-    return a - b
+    return a + b
+
 print(add(1, 2))
```

- `a/` and `b/` prefixes are stripped by the parser (not by `normalizePath`).
- `--- /dev/null` → `create` (single hunk `@@ -0,0 +1,N @@`, all `+` lines). `+++ /dev/null` → `delete`. Different old/new paths → `rename`.
- The same format is the SFT/GRPO target format in `/ai`, so the model is trained on exactly what the parser accepts.

### 3.3 Path validation (before any hunk is touched)

- Every path (including `newPath`) passes `normalizePath`; any `..`, absolute path or reserved prefix → `PATH_OUT_OF_BOUNDS` / `PATH_INVALID`.
- `modify` / `delete` / `rename` require an existing file (`FILE_NOT_FOUND`); `create` requires a non-existing path (`FILE_EXISTS`); rename targets must not exist.
- `readOnly` files reject all ops (`READ_ONLY`).
- One patch per path per set; duplicates are rejected.
- Limits: ≤ 20 files per set, ≤ 64 KB total diff text, resulting file ≤ 1 MB, resulting VFS ≤ 4 MB (`LIMIT_EXCEEDED`).

### 3.4 Hunk validation & application

1. Header must match `^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@`; otherwise `HUNK_MALFORMED`.
2. Body lines **MUST** start with ` `, `+`, `-` or `\`. A bare empty line is treated as an empty context line (models strip trailing space).
3. A hunk with no `+`/`-` line is rejected. Hunks must be in ascending, non-overlapping order (`HUNK_ORDER`).
4. **Header counts are recomputed from the body** (the body is the source of truth); a mismatch is accepted with warning `COUNT_RECOMPUTED`. `strictCounts: true` (used by `/ai` evals and CI golden tests) rejects it instead.
5. Context/removed lines are **verified against the file**: exact match at the hinted line → else nearest exact match within ±40 lines (`OFFSET_APPLIED`) → else retry once ignoring trailing whitespace/CRLF (`fuzz: 1`) → else `HUNK_CONTEXT_MISMATCH`. Two equally-near candidates → `HUNK_AMBIGUOUS`.
6. Line endings are normalized to LF on ingest.
7. `baseVersion` mismatch → `VERSION_CONFLICT` (the user edited while the model was streaming).

**Atomicity:** `applyPatchSet` is all-or-nothing. A file with any rejected hunk is never half-applied, and one failing file fails the set.

### 3.5 Commit semantics

`applyPatchSet` always runs against a draft copy. Commit to the live VFS happens only on user accept (or `autoApply` inside a heal run, §4.4), as a single undo snapshot; `version` increments once per file.

### 3.6 Failure fallback ladder

1. **Repair turn (≤ 2):** re-prompt with the structured `PatchResult.error`, ±30 lines of current file around the failing hunk, and the original request; demand a corrected diff for the failing files only.
2. **Gated rewrite:** if the file is ≤ 300 lines / 16 KB, ask for full content; emitted as `op: 'replace'`, `origin: 'fallback'`. It is shown as a full-file diff and **always requires explicit user confirmation**, even in heal runs.
3. **Surface:** keep the VFS untouched, show the rejected hunk and error code, offer "copy diff". Log the code and `purpose` (no file content).

---

## 4. Multi-Language Execution Router

### 4.1 Types

```ts
// web/src/lib/contracts/exec.ts
export type RuntimeId = 'webcontainer' | 'pyodide' | 'iframe-static' | 'judge';

export interface ExecutionLimits {
  timeoutMs: number;   // default 5_000; judge cap 10_000
  memoryMb: number;    // default 128;  judge cap 256
  outputBytes: number; // default 64_000 (stdout+stderr each; truncated, flagged)
}

export type TestSpec =
  | { kind: 'stdio'; cases: { name?: string; stdin: string; expected: string; compare?: 'exact' | 'trim' | 'tokens' }[] }
  | { kind: 'harness'; path: VfsPath; command?: string }; // e.g. pytest / jest file already in the VFS

export interface ExecutionRequest {
  id: string;
  language: LanguageId;
  entry: VfsPath;
  files: VfsMap;                    // immutable snapshot; the runtime never mutates the live VFS
  mode: 'run' | 'test' | 'preview';
  stdin?: string;
  args?: string[];
  command?: string;                 // WebContainer only, e.g. 'npm run dev'
  tests?: TestSpec;
  limits: ExecutionLimits;
  runtimeHint?: RuntimeId;          // advisory; router may override
  heal?: HealPolicy;
}

export type ExecutionStatus =
  | 'ok' | 'compile_error' | 'runtime_error' | 'test_failed'
  | 'timeout' | 'memory_limit' | 'output_limit'
  | 'infra_error' | 'rate_limited' | 'aborted';

export interface TestReport {
  total: number; passed: number; failed: number;
  cases: { name: string; passed: boolean; message?: string }[];
}

export interface ExecutionResult {
  id: string;
  runtime: RuntimeId;
  status: ExecutionStatus;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  compileOutput?: string;
  durationMs: number;
  memoryKb?: number;
  tests?: TestReport;
  previewUrl?: string;              // webcontainer / iframe-static only
  truncated: boolean;
  attempts?: HealAttempt[];         // present when a heal loop ran
}

export interface BrowserCaps {
  crossOriginIsolated: boolean;
  webContainer: boolean;
  wasm: boolean;
  webgpu: boolean;
}

export function selectRuntime(req: ExecutionRequest, caps: BrowserCaps): RuntimeId;
```

### 4.2 Routing rules

| Language / mode | Primary | Fallback |
|---|---|---|
| `javascript` `typescript` `jsx` `tsx` `html` `css`, any `preview` or `command` (npm) | **WebContainers** | No `crossOriginIsolated`: `html`/`css`/`js` → **iframe-static** (`srcdoc`, sandboxed). Plain no-dependency `javascript`/`typescript` `run` → **judge** (Node). `jsx`/`tsx`/npm → `infra_error` ("requires WebContainers"). |
| `python` | **Pyodide** (Web Worker) | → **judge** when the code imports unsupported modules (`socket`, `subprocess`, `multiprocessing`, packages outside the Pyodide/`micropip` allowlist), needs interactive stdin, or exceeds Wasm memory. |
| `c` `cpp` `java` `rust` `go` `csharp` `sql` `bash` and any other judge-supported language | **Judge** | `infra_error` / `rate_limited` surfaced to the user; never silently dropped. |
| `json` `markdown` `plaintext` | not executable | — |

Router rules:
- `selectRuntime` is a **pure function** of `(request, caps)` — unit-tested table, no I/O.
- Browser runtimes enforce `limits` by `worker.terminate()` / process kill on timeout; Pyodide **always** runs in a Worker so the UI thread can't hang.
- The router returns `ExecutionResult` for every outcome; it never throws across the contract.

### 4.3 Runtime notes

**WebContainers (JS/TS/React + live preview) — Sprint 2**
- Requires cross-origin isolation. Serve **only the IDE route(s)** (e.g. `/ide/:path*`) with:
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Cross-Origin-Embedder-Policy: require-corp` (or `credentialless` where supported)
- Set in `web/next.config.ts` `headers()`; keep the marketing/landing routes un-isolated so third-party embeds there keep working.
- **Gotcha:** under COEP, every cross-origin subresource needs CORP/CORS. `@monaco-editor/react` loads Monaco from a CDN by default — **bundle Monaco locally** (`loader.config({ monaco })`) for isolated routes. No third-party fonts/scripts/iframes on those routes unless they send CORP/CORS.
- Feature-detect (`crossOriginIsolated`, `SharedArrayBuffer`); never hard-code a browser matrix.
- Check WebContainer API licensing terms for public/commercial launch before shipping to non-hobby traffic.
- Previews render in a separate origin iframe provided by the runtime.

**Pyodide (Python / Wasm)**
- Worker + pinned Pyodide version; stdout/stderr streamed to the output panel; stdin pre-seeded from `ExecutionRequest.stdin`.
- No sockets, no subprocess, no threads; package installs limited to an allowlist.
- No COOP/COEP required for the basic path.

**Judge (`/sandbox`)**
- Browser never talks to the judge directly: `POST /api/execute` validates (zod), enforces caps, rate-limits, signs (HMAC) and proxies.
- `/sandbox` defines a `JudgeClient` adapter so the backend (Judge0 CE or Piston, self-hosted on an always-free VM) is swappable; the adapter maps judge-native statuses → `ExecutionStatus`.
- Judge caps: ≤ 20 files, ≤ 256 KB total source, no network, read-only root FS, cgroup CPU/memory limits, wall-clock kill, output truncation.

### 4.4 Self-healing loop

```ts
export interface HealPolicy {
  enabled: boolean;
  maxRetries: number;                  // default 3, hard cap 5
  healOn: ExecutionStatus[];           // default ['compile_error','runtime_error','test_failed']
  autoApply: boolean;                  // commit draft on success without a click; default false
  maxPatchFiles: number;               // default 5
  promptBudget: { stderrBytes: number; fileBytes: number; maxFiles: number }; // 4_096 / 24_576 / 6
}

export interface HealAttempt {
  attempt: number;                     // 1-based
  result: ExecutionResult;             // result of the run that triggered this attempt
  patches?: FilePatch[];
  patchResult?: PatchSetResult;
  providerId?: string;
  stderrHash: string;                  // for no-progress detection
}
```

```mermaid
sequenceDiagram
  participant U as UI
  participant R as Execution Router
  participant M as streamChat (/api/chat)
  participant A as Patch Applier
  U->>R: run(ExecutionRequest + HealPolicy)
  R-->>U: ExecutionResult (failed)
  loop attempt < maxRetries and progress
    U->>M: HealPrompt (stderr tail, failing tests, relevant files, prior diffs)
    M-->>U: SSE unified diff
    U->>A: applyPatchSet(draftVfs, patches)
    A-->>U: PatchSetResult
    U->>R: re-run(draftVfs)
    R-->>U: ExecutionResult
    alt status = ok
      U->>U: break
    end
  end
  U->>U: commit draft (one undo step) or discard
```

Contract:
1. **Capture:** `stderr` tail (≤ 4 KB), `compileOutput`, failing test names/messages, exit code.
2. **Context selection:** `entry`, files named in stack traces (`path:line`), files touched by earlier attempts; bounded by `promptBudget`.
3. **Prompt:** `purpose: 'heal'`, demands a unified diff only; includes a compact summary of earlier attempts so the model doesn't repeat itself.
4. **Apply** on a draft VFS (never the live one) → **re-run** the same `ExecutionRequest` against the draft.
5. **Stop** on any of: `ok`; `attempt === maxRetries`; identical `stderrHash` twice (no progress); two consecutive patch rejections; `rate_limited` / `infra_error` / `aborted`; user cancel; heal daily cap reached.
6. **Commit:** on success the draft becomes one undo step (`autoApply` or click). On failure the draft is discarded and the user sees the attempt history. `replace` ops (§3.6) are never auto-applied.
7. Each attempt counts against `/api/chat` **and** `/api/execute` limits (§6.2).

### 4.5 Reuse by `/ai` (reward signal)

`/ai` calls the same Judge API with the same `ExecutionRequest` JSON (validated against generated schemas). Default reward mapping (tunable in `/ai/train`):

| `ExecutionResult` | Reward |
|---|---|
| `compile_error` | `0.0` |
| compiled, tests run | `0.1 + 0.9 × passed/total` |
| `ok` with all tests passing | `1.0` |
| `timeout` / `memory_limit` / `runtime_error` | `0.0` |
| `infra_error` / `rate_limited` / `aborted` | **no reward — resample** |

Dataset rows are accepted only if the reference solution passes the sandbox; each row stores `license`, `source`, and a content hash.

---

## 5. Pluggable Model Router

**Rule:** UI imports `streamChat()` from `web/src/lib/model/client.ts` and nothing else. `streamChat` POSTs to `/api/chat` for server providers and, for `location: 'browser'` providers (WebLLM / WebGPU Coder), invokes the same `ModelProvider` interface in a Web Worker. Both emit the same `StreamChunk` stream.

### 5.1 Types

```ts
// web/src/lib/contracts/model.ts
export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage { role: ChatRole; content: string }

export interface ChatRequest {
  id: string;
  purpose: 'chat' | 'edit' | 'heal' | 'explain';
  messages: ChatMessage[];
  providerId?: string;        // must be in the server allowlist; omitted = router chain
  temperature?: number;
  maxTokens?: number;
  stop?: string[];
  // AbortSignal is client-side only; the server uses the request's own signal
}

export type ProviderErrorCode =
  | 'rate_limited' | 'timeout' | 'unavailable' | 'auth'
  | 'bad_request' | 'context_length' | 'aborted' | 'unknown';

export type StreamChunk =
  | { type: 'start'; id: string; providerId: string; model: string }
  | { type: 'delta'; text: string }
  | { type: 'usage'; promptTokens: number; completionTokens: number }
  | { type: 'error'; code: ProviderErrorCode; message: string; retryable: boolean; retryAfterMs?: number }
  | { type: 'done'; finishReason: 'stop' | 'length' | 'abort' | 'error' };

export type ProviderKind = 'groq' | 'gemini' | 'openrouter' | 'ollama' | 'hf-zerogpu' | 'webllm';

export interface ModelProviderConfig {
  id: string;                         // stable: 'groq-llama', 'ollama-qwen3', 'codexity-coder-8b'
  kind: ProviderKind;
  label: string;                      // UI display only
  location: 'server' | 'browser';
  model: string;                      // upstream model id, e.g. 'qwen3:8b'
  baseUrl?: string;                   // from env, never from the client
  apiKeyEnv?: string;                 // NAME of the env var, never the key
  priority: number;                   // lower = tried first
  enabled: boolean;
  devOnly?: boolean;                  // Ollama: unreachable from Vercel
  capabilities: { streaming: true; maxContextTokens: number; supportsDiffMode: boolean };
  limits: { rpm?: number; rpd?: number; tpm?: number };
  timeoutMs: { firstToken: number; total: number };
}

export interface ProviderHealth { ok: boolean; latencyMs?: number; cooldownUntil?: number }

export interface ModelProvider {
  readonly config: ModelProviderConfig;
  stream(req: ChatRequest, signal: AbortSignal): AsyncIterable<StreamChunk>;
  health?(): Promise<ProviderHealth>;
}
```

### 5.2 SSE wire format (`POST /api/chat`)

- `Content-Type: text/event-stream`; each event is `data: <JSON StreamChunk>\n\n`; heartbeat comment `: ping` every 15 s.
- Stream always starts with `start` and ends with exactly one `done`. Errors are `error` chunks followed by `done` — never a dropped connection with no terminator.
- First byte is sent immediately (`start`) to keep the connection alive within Vercel's function limits; set `maxDuration` explicitly on the route.
- Server validates the body with zod: ≤ 60 messages, ≤ 120 000 total chars, `providerId` must be in the allowlist (prevents arbitrary-model and SSRF abuse).

### 5.3 Failover & rate-limit handling

Provider chain comes from `MODEL_CHAIN` (env), e.g. `codexity-coder-8b,groq-llama,gemini-flash,openrouter-free,ollama-qwen3`, filtered by `enabled` / `devOnly`.

| Condition | Behavior |
|---|---|
| `rate_limited` (429 or local token-bucket empty) | Honor `Retry-After`; mark provider cooling down; **fail over** to next provider. |
| `timeout` / `unavailable` before first token | Fail over. |
| `context_length` | Try next provider with a larger `maxContextTokens`, else truncate oldest non-system messages once and retry. |
| `auth` | Disable provider for this process lifetime; fail over; log (no secrets). |
| `bad_request` | Do **not** fail over; return the error. |
| Failure **after** first `delta` | Do **not** fail over mid-stream; emit `error` (`retryable`) + `done`; client may re-issue the whole turn (edit turns are idempotent). |

Circuit breaker: 3 failures in 60 s → open for 60 s (configurable). Per-provider token buckets are derived from `limits` so we stop *before* the free tier rejects us. If every provider is unavailable the user gets a clear `rate_limited` / `unavailable` error with `retryAfterMs`.

### 5.4 Plugging in Codexity-Coder (zero UI changes)

| Variant | Provider config | Notes |
|---|---|---|
| **8B flagship (remote)** | `kind: 'hf-zerogpu'`, `location: 'server'`, `id: 'codexity-coder-8b'` | Adapter calls the HF Space endpoint and normalizes output to `StreamChunk`. ZeroGPU is quota- and queue-bound: use a generous `firstToken` timeout and keep a free-API fallback behind it in `MODEL_CHAIN`. |
| **Small WebGPU sibling** | `kind: 'webllm'`, `location: 'browser'`, `id: 'codexity-coder-mini'` | Runs in a Web Worker; requires `navigator.gpu`; weights fetched from HF and cached (Cache Storage); download is opt-in with a size warning. Export to the WebLLM format is `/ai`'s deliverable. |

Swap procedure:
1. `/ai` publishes the model and it passes the **promotion gate** (see below).
2. Add/enable its `ModelProviderConfig`.
3. Move it to the front of `MODEL_CHAIN` (or let users pick it by `providerId`).

The UI only knows `providerId`, `label` and `capabilities`, so no component changes.

**Provider conformance suite** (`web/src/lib/model/__tests__/conformance.ts`; every provider, including Codexity-Coder, must pass):
- emits `start` → ≥ 1 `delta` → `done`; honors `AbortSignal` within 1 s;
- maps upstream errors to `ProviderErrorCode` correctly;
- **diff-mode golden prompts:** produce patches that `parsePatches` + `applyPatchSet(strictCounts: true)` accept above a threshold (set per release).

**Promotion gate for Codexity-Coder:** held-out pass@1 (executed via `/sandbox`) and patch-validity rate each beat the current default free provider on the same prompt set.

---

## 6. Security, Rate Limiting & Repo Boundaries

### 6.1 Security

- **Untrusted code:** never executes on Vercel. Browser runtimes are sandboxed (Wasm / WebContainers / `<iframe sandbox="allow-scripts">` **without** `allow-same-origin`). The judge host is isolated, network-less, resource-capped, not publicly reachable except via HMAC-signed requests from `/api/execute`.
- **Secrets:** provider keys and `JUDGE_HMAC_SECRET` are server env only — never `NEXT_PUBLIC_*`, never in the repo. `.env.example` lists names only: `GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `OLLAMA_BASE_URL`, `HF_ZEROGPU_URL`, `JUDGE_URL`, `JUDGE_HMAC_SECRET`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `MODEL_CHAIN`.
- **Model output is untrusted input.** It is only ever parsed into `FilePatch[]` and validated (§3). It cannot trigger network calls, file access outside the VFS, or execution without a user-initiated run or an enabled `HealPolicy` (which itself runs only inside the sandbox).
- **Prompt-injection hygiene:** file contents are sent as data in a delimited block; system prompts are versioned (`PROMPT_VERSION`); `.env*` and common secret patterns are redacted from VFS context before it leaves the browser.
- **Privacy:** the VFS lives in the user's browser. It is sent to `/api/chat` only when the user prompts, with no server-side persistence in v1. Logs hold metadata only (route, provider, status, latency, token counts) — never code or prompts.
- **Headers:** strict CSP; `X-Content-Type-Options: nosniff`; `Referrer-Policy: strict-origin-when-cross-origin`; COOP/COEP on IDE routes only (§4.3).
- **Input hardening:** zod on every API body; hard size caps; reject unknown `providerId` and `language`.
- **Dataset legality (`/ai`):** ingest only permissively licensed or self-authored code; record license + source per row; exclude anything not verifiable.

### 6.2 Rate limiting

Implemented with Upstash Redis free tier (`@upstash/ratelimit`, sliding window), in-memory limiter in local dev. Key = anonymous client-id cookie **+** IP. Defaults (tunable by env):

| Scope | Limit | Notes |
|---|---|---|
| `/api/chat` | 20 / min, 200 / day | counted at stream start |
| `/api/execute` | 30 / min, 300 / day | judge-routed runs only; browser runtimes are free |
| Heal loop | ≤ 5 retries / run, 10 heal runs / day | each attempt also consumes chat + execute budget |
| Per provider | from `ModelProviderConfig.limits` | token bucket + circuit breaker (§5.3) |
| Global kill-switch | env flag | disables judge and/or remote providers instantly |

Over limit → HTTP 429 with `Retry-After`; the UI shows the remaining budget rather than failing silently. No provider may have a payment method attached (invariant 1).

### 6.3 Repo boundaries

| Dir | Owns | May depend on | **Must not** |
|---|---|---|---|
| `/web` | UI, VFS, patch layer, execution router, `/api/*`, canonical contracts | npm packages only | import from `/sandbox` or `/ai` (Vercel root = `web`); import any vendor model SDK outside `src/lib/model/providers/` |
| `/sandbox` | Judge API, `JudgeClient` adapters, isolation config | generated JSON Schema from `web` | import `/web` source; expose the judge without HMAC |
| `/ai` | `nano` labs, dataset factory, QLoRA/GRPO, HF export | `/sandbox` **over HTTP** with generated schemas | import `/web` or `/sandbox` source; train on unlicensed data; commit weights or datasets to git |

Contract flow: `npm run gen:schemas` (in `/web`) emits JSON Schema to `/sandbox/schemas` and `/ai/schemas` (Python side validates with `pydantic`/`jsonschema`). CI fails if generated files are out of date.

Adding a model provider checklist: (1) implement `ModelProvider` under `web/src/lib/model/providers/`; (2) add its `ModelProviderConfig`; (3) pass the conformance suite; (4) add to `MODEL_CHAIN`. **No UI file changes.**

Adding a language checklist: (1) add `LanguageId` + `languageFromPath` mapping; (2) add a routing-table row and `selectRuntime` test; (3) for judge languages, add the adapter mapping in `/sandbox`.
