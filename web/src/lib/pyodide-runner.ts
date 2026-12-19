"use client";

import type { RunResponse } from "@/lib/compilers";
import type { VfsMap } from "@/types/vfs";

interface PyodideWorkerMessage {
  type: "status" | "result";
  id: number;
  message?: string;
  output?: string;
  error?: string;
  status?: string;
  exitCode?: number | null;
  time?: number | null;
  memory?: number | null;
}

interface PendingRun {
  startedAt: number;
  resolve: (result: RunResponse) => void;
  onStatus?: (message: string) => void;
}

export interface RunPythonOptions {
  code: string;
  entryPath: string;
  files: VfsMap;
  stdin?: string;
  onStatus?: (message: string) => void;
}

/**
 * Manages a lazy module Web Worker running Pyodide v314.0.8.
 * Calling `stop()` / `terminate()` kills the worker immediately (stopping infinite loops)
 * and spins up a fresh worker lazily on the next run.
 */
class PyodideRunner {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRun>();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;

    const worker = new Worker("/pyodide-worker.js", { type: "module" });

    worker.addEventListener("message", (event: MessageEvent<PyodideWorkerMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg.id !== "number") return;

      const entry = this.pending.get(msg.id);
      if (!entry) return;

      if (msg.type === "status") {
        if (typeof msg.message === "string") {
          entry.onStatus?.(msg.message);
        }
        return;
      }

      if (msg.type === "result") {
        this.pending.delete(msg.id);
        entry.resolve({
          output: typeof msg.output === "string" ? msg.output : "",
          error: typeof msg.error === "string" ? msg.error : "",
          status: typeof msg.status === "string" ? msg.status : "success",
          exitCode: typeof msg.exitCode === "number" ? msg.exitCode : null,
          time: typeof msg.time === "number" ? msg.time : 0,
          memory: 0,
        });
      }
    });

    worker.addEventListener("error", (event) => {
      const message = event.message || "Pyodide worker crashed unexpectedly.";
      this.flushAll({
        output: "",
        error: message,
        status: "infra_error",
        exitCode: 1,
        time: 0,
        memory: 0,
      });
      this.terminate();
    });

    this.worker = worker;
    return worker;
  }

  private flushAll(fallback: RunResponse): void {
    for (const [, entry] of this.pending) {
      entry.resolve({
        ...fallback,
        time: Math.max(0, (performance.now() - entry.startedAt) / 1000),
      });
    }
    this.pending.clear();
  }

  run(options: RunPythonOptions): Promise<RunResponse> {
    if (typeof window === "undefined") {
      return Promise.resolve({
        output: "",
        error: "Pyodide can only run in the browser.",
        status: "infra_error",
        exitCode: 1,
        time: 0,
        memory: 0,
      });
    }

    const worker = this.ensureWorker();
    const id = this.nextId++;

    const pythonFiles = Object.values(options.files)
      .filter((file) => file.path.toLowerCase().endsWith(".py"))
      .map((file) => ({ path: file.path, content: file.content }));

    return new Promise<RunResponse>((resolve) => {
      this.pending.set(id, {
        startedAt: performance.now(),
        resolve,
        onStatus: options.onStatus,
      });

      worker.postMessage({
        type: "run",
        id,
        code: options.code,
        entryPath: options.entryPath,
        files: pythonFiles,
        stdin: options.stdin ?? "",
      });
    });
  }

  /** Terminates the running Pyodide worker immediately. */
  terminate(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.flushAll({
      output: "",
      error: "Python execution stopped by user.",
      status: "stopped",
      exitCode: 130,
      time: 0,
      memory: 0,
    });
  }

  /** Alias for terminate(). */
  stop(): void {
    this.terminate();
  }
}

export const pyodideRunner = new PyodideRunner();

export function runPythonInBrowser(
  options: RunPythonOptions
): Promise<RunResponse> {
  return pyodideRunner.run(options);
}

export function stopPythonRunner(): void {
  pyodideRunner.stop();
}
