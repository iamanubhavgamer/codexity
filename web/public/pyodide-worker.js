/**
 * Codexity Pyodide Web Worker (ES module).
 * Loads Pyodide v314.0.8 from jsDelivr so heavy Python runs never block the UI thread.
 */

const PYODIDE_BASE_URL = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";
const PYODIDE_MODULE_URL = `${PYODIDE_BASE_URL}pyodide.mjs`;
const WORK_DIR = "/work";

let pyodidePromise = null;
const writtenFiles = new Set();

async function ensurePyodide(runId) {
  if (!pyodidePromise) {
    self.postMessage({
      type: "status",
      id: runId,
      message: "Loading Python runtime (Pyodide v314.0.8)…",
    });
    pyodidePromise = (async () => {
      const mod = await import(PYODIDE_MODULE_URL);
      const pyodide = await mod.loadPyodide({ indexURL: PYODIDE_BASE_URL });
      try {
        pyodide.FS.mkdirTree(WORK_DIR);
      } catch {
        // Directory may already exist.
      }
      return pyodide;
    })();
  }
  return pyodidePromise;
}

function makeStdinLines(rawStdin) {
  if (typeof rawStdin !== "string" || rawStdin.length === 0) return [];
  const normalized = rawStdin.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  if (normalized.endsWith("\n")) {
    lines.pop();
  }
  return lines;
}

function sanitizeRelativePath(rawPath) {
  if (typeof rawPath !== "string") return null;
  const cleaned = rawPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!cleaned) return null;
  const parts = cleaned.split("/").filter((seg) => seg && seg !== ".");
  if (parts.length === 0 || parts.some((seg) => seg === "..")) return null;
  return parts.join("/");
}

function syncVfsToFs(pyodide, files) {
  // Remove previously written files so deleted VFS modules cannot be imported.
  for (const prevPath of writtenFiles) {
    try {
      pyodide.FS.unlink(prevPath);
    } catch {
      // Ignore if already removed.
    }
  }
  writtenFiles.clear();

  pyodide.FS.mkdirTree(WORK_DIR);

  if (!Array.isArray(files)) return;
  for (const file of files) {
    if (!file || typeof file.path !== "string" || typeof file.content !== "string") {
      continue;
    }
    const relPath = sanitizeRelativePath(file.path);
    if (!relPath || !relPath.toLowerCase().endsWith(".py")) continue;

    const fullPath = `${WORK_DIR}/${relPath}`;
    const lastSlash = fullPath.lastIndexOf("/");
    if (lastSlash > 0) {
      pyodide.FS.mkdirTree(fullPath.slice(0, lastSlash));
    }
    pyodide.FS.writeFile(fullPath, file.content, { encoding: "utf8" });
    writtenFiles.add(fullPath);
  }
}

function resetPythonModules(pyodide, entryDir) {
  pyodide.runPython(`
import os, sys, importlib
work_dir = ${JSON.stringify(WORK_DIR)}
entry_dir = ${JSON.stringify(entryDir)}
if work_dir not in sys.path:
    sys.path.insert(0, work_dir)
if entry_dir and entry_dir not in sys.path:
    sys.path.insert(0, entry_dir)
os.chdir(work_dir)
importlib.invalidate_caches()
# Evict user modules loaded from /work so edits take effect on re-run.
for name, mod in list(sys.modules.items()):
    mod_file = getattr(mod, "__file__", None)
    if isinstance(mod_file, str) and mod_file.startswith(work_dir + "/"):
        del sys.modules[name]
`);
}

self.addEventListener("message", async (event) => {
  const msg = event.data;
  if (!msg || msg.type !== "run") return;

  const { id, code, entryPath, files, stdin } = msg;
  const stdoutChunks = [];
  const stderrChunks = [];

  let pyodide;
  try {
    pyodide = await ensurePyodide(id);
  } catch (err) {
    pyodidePromise = null;
    self.postMessage({
      type: "result",
      id,
      output: "",
      error: `Failed to load Pyodide from CDN (${PYODIDE_MODULE_URL}): ${err instanceof Error ? err.message : String(err)}`,
      status: "infra_error",
      exitCode: 1,
      time: 0,
      memory: 0,
    });
    return;
  }

  try {
    const safeEntry = sanitizeRelativePath(entryPath || "main.py") || "main.py";
    const entryFiles = Array.isArray(files) ? [...files] : [];
    // Ensure the entry file itself reflects the exact code snapshot being executed.
    const existingIdx = entryFiles.findIndex(
      (f) => sanitizeRelativePath(f.path) === safeEntry
    );
    if (existingIdx >= 0) {
      entryFiles[existingIdx] = { path: safeEntry, content: String(code ?? "") };
    } else {
      entryFiles.push({ path: safeEntry, content: String(code ?? "") });
    }

    syncVfsToFs(pyodide, entryFiles);

    const fullEntryPath = `${WORK_DIR}/${safeEntry}`;
    const lastSlash = fullEntryPath.lastIndexOf("/");
    const entryDir = lastSlash > 0 ? fullEntryPath.slice(0, lastSlash) : WORK_DIR;
    resetPythonModules(pyodide, entryDir);

    const lines = makeStdinLines(stdin);
    let lineIndex = 0;

    pyodide.setStdin({
      stdin: () => {
        if (lineIndex >= lines.length) return null; // EOF
        return lines[lineIndex++];
      },
    });
    pyodide.setStdout({
      batched: (text) => stdoutChunks.push(text),
    });
    pyodide.setStderr({
      batched: (text) => stderrChunks.push(text),
    });

    const startMs = performance.now();
    let exitCode = 0;
    let status = "success";

    try {
      await pyodide.runPythonAsync(String(code ?? ""), {
        filename: safeEntry,
      });
    } catch (err) {
      const errText = err instanceof Error ? err.message : String(err);
      // Handle Python sys.exit(code) cleanly.
      const exitMatch = /SystemExit:\s*(-?\d+)/.exec(errText);
      const emptyExitMatch = /SystemExit(?:\s*\(\s*\))?\s*$/m.test(errText);
      if (exitMatch) {
        exitCode = Number.parseInt(exitMatch[1], 10);
        status = exitCode === 0 ? "success" : "runtime_error";
      } else if (emptyExitMatch) {
        exitCode = 0;
        status = "success";
      } else {
        exitCode = 1;
        status = "runtime_error";
        stderrChunks.push(errText);
      }
    }

    const durationSec = Math.max(0, (performance.now() - startMs) / 1000);
    const output = stdoutChunks.length > 0 ? `${stdoutChunks.join("\n")}\n` : "";
    const error = stderrChunks.length > 0 ? `${stderrChunks.join("\n")}\n` : "";

    self.postMessage({
      type: "result",
      id,
      output,
      error,
      status,
      exitCode,
      time: durationSec,
      memory: 0,
    });
  } catch (err) {
    self.postMessage({
      type: "result",
      id,
      output: stdoutChunks.join("\n"),
      error: err instanceof Error ? err.message : String(err),
      status: "runtime_error",
      exitCode: 1,
      time: 0,
      memory: 0,
    });
  }
});
