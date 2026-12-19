"use client";

import {
  WebContainer,
  type DirectoryNode,
  type FileSystemTree,
  type Unsubscribe,
  type WebContainerProcess,
} from "@webcontainer/api";
import { normalizePath, type VfsFile, type VfsMap } from "@/types/vfs";

/**
 * Strict module-level singleton promise for WebContainer.boot()
 * Prevents double-boot errors under React Strict Mode.
 */
let bootPromise: Promise<WebContainer> | null = null;
let bootedInstance: WebContainer | null = null;
let lastInstalledPackageJson: string | null = null;
let activeProcess: WebContainerProcess | null = null;
let unsubscribeServerReady: Unsubscribe | null = null;

const ANSI_ESCAPE_REGEX = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_REGEX, "");
}

function isDirectoryNode(node: unknown): node is DirectoryNode {
  return (
    typeof node === "object" &&
    node !== null &&
    "directory" in node &&
    typeof (node as { directory?: unknown }).directory === "object"
  );
}

/**
 * Converts flat VFS paths (e.g. `src/App.jsx`, `package.json`) into
 * WebContainer's nested `FileSystemTree` format.
 */
export function vfsToFileSystemTree(
  files: Record<string, VfsFile>
): FileSystemTree {
  const tree: FileSystemTree = {};

  const sortedPaths = Object.keys(files).sort((a, b) => a.localeCompare(b));

  for (const rawPath of sortedPaths) {
    const normalized = normalizePath(rawPath);
    if (!normalized) continue;

    const segments = normalized.split("/");
    let cursor: FileSystemTree = tree;

    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      const existing = cursor[seg];
      if (isDirectoryNode(existing)) {
        cursor = existing.directory;
      } else {
        const dirNode: DirectoryNode = { directory: {} };
        cursor[seg] = dirNode;
        cursor = dirNode.directory;
      }
    }

    const fileName = segments[segments.length - 1];
    cursor[fileName] = {
      file: {
        contents: files[rawPath].content,
      },
    };
  }

  return tree;
}

/**
 * Boots or returns the singleton WebContainer instance.
 */
export function getWebContainer(): Promise<WebContainer> {
  if (typeof window === "undefined") {
    return Promise.reject(
      new Error("WebContainer can only be booted in the browser.")
    );
  }

  if (!window.crossOriginIsolated) {
    return Promise.reject(
      new Error(
        "Cross-origin isolation is disabled (window.crossOriginIsolated is false). Ensure COOP: same-origin and COEP: credentialless headers are active and reload the page."
      )
    );
  }

  if (!bootPromise) {
    bootPromise = WebContainer.boot({ coep: "credentialless" })
      .then((instance) => {
        bootedInstance = instance;
        return instance;
      })
      .catch((err) => {
        // Allow retry on transient boot failure.
        bootPromise = null;
        bootedInstance = null;
        throw err;
      });
  }

  return bootPromise;
}

/**
 * Mounts the entire VFS into the WebContainer working directory.
 */
export async function mountVfs(
  files: Record<string, VfsFile>
): Promise<WebContainer> {
  const instance = await getWebContainer();
  const tree = vfsToFileSystemTree(files);
  await instance.mount(tree);
  return instance;
}

/**
 * Syncs a single edited file into the booted WebContainer instance so Vite HMR
 * updates live previews without remounting or re-running npm install.
 */
export async function syncFileToWebContainer(
  path: string,
  content: string
): Promise<void> {
  if (!bootedInstance) return;
  const normalized = normalizePath(path);
  if (!normalized) return;

  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash > 0) {
    await bootedInstance.fs.mkdir(normalized.slice(0, lastSlash), {
      recursive: true,
    });
  }
  await bootedInstance.fs.writeFile(normalized, content);
}

async function streamProcessOutput(
  proc: WebContainerProcess,
  onLog: (chunk: string) => void
): Promise<void> {
  const reader = proc.output.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        onLog(stripAnsi(value));
      }
    }
  } catch {
    // Process killed or stream closed.
  } finally {
    reader.releaseLock();
  }
}

/**
 * Runs `npm install` only if `package.json` has changed since the last
 * successful install inside this WebContainer session.
 */
export async function installDependenciesIfNeeded(
  instance: WebContainer,
  packageJsonContent: string,
  onLog: (chunk: string) => void
): Promise<number> {
  if (lastInstalledPackageJson === packageJsonContent) {
    onLog("package.json unchanged — skipping npm install.\n");
    return 0;
  }

  onLog("Running npm install…\n");
  const installProcess = await instance.spawn("npm", ["install"]);
  activeProcess = installProcess;

  const outputPromise = streamProcessOutput(installProcess, onLog);
  const exitCode = await installProcess.exit;
  await outputPromise;

  if (activeProcess === installProcess) {
    activeProcess = null;
  }

  if (exitCode === 0) {
    lastInstalledPackageJson = packageJsonContent;
    onLog("Dependencies installed.\n\n");
  } else {
    onLog(`\nnpm install exited with code ${exitCode}.\n`);
  }

  return exitCode;
}

/**
 * Kills any currently active WebContainer dev server or install process.
 */
export function stopWebContainerProcess(): void {
  if (activeProcess) {
    try {
      activeProcess.kill();
    } catch {
      // Ignore already-exited processes.
    }
    activeProcess = null;
  }
  if (unsubscribeServerReady) {
    unsubscribeServerReady();
    unsubscribeServerReady = null;
  }
}

export interface RunWebContainerOptions {
  entryPath?: string;
  onLog: (chunk: string) => void;
  onStatus?: (status: string) => void;
  onServerReady: (url: string, port: number) => void;
}

export interface RunWebContainerResult {
  exitCode: number | null;
  startedServer: boolean;
  previewUrl: string | null;
  commandLabel: string;
}

function resolveStartCommand(
  files: VfsMap,
  entryPath?: string
): { cmd: string; args: string[]; expectsServer: boolean; label: string } | null {
  const pkgFile = files["package.json"];
  if (pkgFile) {
    try {
      const parsed = JSON.parse(pkgFile.content) as {
        scripts?: Record<string, string>;
        main?: string;
      };
      if (parsed.scripts?.dev) {
        return {
          cmd: "npm",
          args: ["run", "dev"],
          expectsServer: true,
          label: "npm run dev",
        };
      }
      if (parsed.scripts?.start) {
        return {
          cmd: "npm",
          args: ["start"],
          expectsServer: true,
          label: "npm start",
        };
      }
      if (parsed.main && files[parsed.main]) {
        return {
          cmd: "node",
          args: [parsed.main],
          expectsServer: false,
          label: `node ${parsed.main}`,
        };
      }
    } catch {
      // Fall through to entryPath if package.json is temporarily invalid JSON.
    }
  }

  if (entryPath && /\.(?:m|c)?js$/i.test(entryPath)) {
    return {
      cmd: "node",
      args: [entryPath],
      expectsServer: false,
      label: `node ${entryPath}`,
    };
  }

  return null;
}

/**
 * Mounts the VFS, runs `npm install` when needed, spawns the dev server or Node
 * entry script, streams output chunks, and listens for `server-ready`.
 */
export async function startWebContainerProject(
  files: VfsMap,
  options: RunWebContainerOptions
): Promise<RunWebContainerResult> {
  stopWebContainerProcess();

  options.onStatus?.("Booting WebContainer…");
  options.onLog("Booting WebContainer…\n");
  const instance = await mountVfs(files);

  const pkgFile = files["package.json"];
  if (pkgFile) {
    options.onStatus?.("Installing dependencies (npm install)…");
    const installExit = await installDependenciesIfNeeded(
      instance,
      pkgFile.content,
      options.onLog
    );
    if (installExit !== 0) {
      return {
        exitCode: installExit,
        startedServer: false,
        previewUrl: null,
        commandLabel: "npm install",
      };
    }
  }

  const command = resolveStartCommand(files, options.entryPath);
  if (!command) {
    options.onLog(
      "No `dev` or `start` script found in package.json and no JS entry file selected.\n"
    );
    return {
      exitCode: 1,
      startedServer: false,
      previewUrl: null,
      commandLabel: "start",
    };
  }

  let resolvedPreviewUrl: string | null = null;
  if (command.expectsServer) {
    unsubscribeServerReady = instance.on("server-ready", (port, url) => {
      resolvedPreviewUrl = url;
      options.onLog(`\n[server-ready] Listening on port ${port}: ${url}\n`);
      options.onStatus?.(`Dev server ready (${url})`);
      options.onServerReady(url, port);
    });
  }

  options.onStatus?.(`Running ${command.label}…`);
  options.onLog(`> ${command.label}\n`);

  const proc = await instance.spawn(command.cmd, command.args);
  activeProcess = proc;

  if (command.expectsServer) {
    // Keep dev server running in background; stream logs until killed.
    void streamProcessOutput(proc, options.onLog);
    void proc.exit.then((code) => {
      if (activeProcess === proc) {
        activeProcess = null;
      }
      options.onLog(`\nProcess "${command.label}" exited with code ${code}.\n`);
    });

    return {
      exitCode: 0,
      startedServer: true,
      previewUrl: resolvedPreviewUrl,
      commandLabel: command.label,
    };
  }

  const outputPromise = streamProcessOutput(proc, options.onLog);
  const exitCode = await proc.exit;
  await outputPromise;

  if (activeProcess === proc) {
    activeProcess = null;
  }

  return {
    exitCode,
    startedServer: false,
    previewUrl: null,
    commandLabel: command.label,
  };
}
