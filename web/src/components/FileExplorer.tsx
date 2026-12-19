"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  FileCode2,
  FileJson,
  FilePlus2,
  FileText,
  Lock,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  detectLanguage,
  type VfsFile,
  type VfsMap,
  type VfsPath,
} from "@/types/vfs";
import type { VfsMutationResult } from "@/lib/vfs/useVfs";

interface FileExplorerProps {
  files: VfsMap;
  activePath: VfsPath | null;
  onSelectFile: (path: VfsPath) => void;
  onCreateFile: (rawPath: string) => VfsMutationResult;
  onDeleteFile: (path: VfsPath) => void;
}

function FileIcon({ file }: { file: VfsFile }) {
  const monacoLang = detectLanguage(file.path);
  const iconClass = "h-4 w-4 shrink-0";

  switch (monacoLang) {
    case "json":
      return <FileJson className={`${iconClass} text-amber-400`} />;
    case "markdown":
    case "plaintext":
      return <FileText className={`${iconClass} text-zinc-400`} />;
    case "shell":
      return <Terminal className={`${iconClass} text-emerald-400`} />;
    case "python":
      return <FileCode2 className={`${iconClass} text-sky-400`} />;
    case "typescript":
      return <FileCode2 className={`${iconClass} text-blue-400`} />;
    case "javascript":
      return <FileCode2 className={`${iconClass} text-yellow-400`} />;
    case "cpp":
    case "c":
      return <FileCode2 className={`${iconClass} text-indigo-400`} />;
    case "rust":
      return <FileCode2 className={`${iconClass} text-orange-400`} />;
    case "go":
      return <FileCode2 className={`${iconClass} text-cyan-400`} />;
    default:
      return <FileCode2 className={`${iconClass} text-zinc-300`} />;
  }
}

export function FileExplorer({
  files,
  activePath,
  onSelectFile,
  onCreateFile,
  onDeleteFile,
}: FileExplorerProps) {
  const [isCreating, setIsCreating] = useState(false);
  const [newFileName, setNewFileName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const sortedPaths = useMemo(
    () => Object.keys(files).sort((a, b) => a.localeCompare(b)),
    [files]
  );

  useEffect(() => {
    if (isCreating) {
      inputRef.current?.focus();
    }
  }, [isCreating]);

  const cancelCreate = () => {
    setIsCreating(false);
    setNewFileName("");
    setError(null);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const result = onCreateFile(newFileName);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setNewFileName("");
    setError(null);
    setIsCreating(false);
  };

  const previewLanguage = newFileName.trim()
    ? detectLanguage(newFileName.trim())
    : null;

  return (
    <aside
      aria-label="File Explorer"
      className="flex w-60 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950 text-zinc-200"
    >
      <div className="flex h-10 items-center justify-between border-b border-zinc-800/80 px-3">
        <span className="text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
          Explorer
        </span>
        <button
          type="button"
          onClick={() => {
            setIsCreating(true);
            setError(null);
          }}
          title="New File"
          aria-label="Create new file"
          className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
        >
          <FilePlus2 className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto py-1.5">
        {isCreating && (
          <form onSubmit={handleSubmit} className="px-2 pb-2">
            <div className="flex items-center gap-1 rounded-md border border-blue-500/70 bg-zinc-900 px-2 py-1">
              <input
                ref={inputRef}
                type="text"
                value={newFileName}
                onChange={(event) => {
                  setNewFileName(event.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") cancelCreate();
                }}
                placeholder="e.g. src/utils.ts"
                aria-label="New file path"
                className="w-full min-w-0 bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={cancelCreate}
                aria-label="Cancel new file"
                className="shrink-0 rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="mt-1 flex items-center justify-between gap-2 px-0.5 text-[10px] text-zinc-500">
              <span>Enter to create · Esc to cancel</span>
              {previewLanguage && (
                <span className="truncate font-mono text-zinc-400">
                  {previewLanguage}
                </span>
              )}
            </div>
            {error && (
              <p role="alert" className="mt-1 px-0.5 text-[11px] text-rose-400">
                {error}
              </p>
            )}
          </form>
        )}

        {sortedPaths.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-zinc-500">
            No files in workspace.
            <button
              type="button"
              onClick={() => setIsCreating(true)}
              className="mt-2 block w-full rounded border border-zinc-800 px-2 py-1 text-zinc-300 transition-colors hover:bg-zinc-900"
            >
              Create a file
            </button>
          </div>
        ) : (
          <ul className="space-y-0.5 px-1.5">
            {sortedPaths.map((path) => {
              const file = files[path];
              const isActive = path === activePath;
              return (
                <li
                  key={path}
                  className={`group flex items-center rounded-md transition-colors ${
                    isActive
                      ? "bg-zinc-800/90 text-zinc-50"
                      : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectFile(path)}
                    title={path}
                    className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-xs"
                  >
                    <FileIcon file={file} />
                    <span className="truncate font-mono">{path}</span>
                    {file.readOnly && (
                      <Lock
                        className="h-3 w-3 shrink-0 text-zinc-500"
                        aria-label="Read-only"
                      />
                    )}
                  </button>
                  {!file.readOnly && (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        onDeleteFile(path);
                      }}
                      title={`Delete ${path}`}
                      aria-label={`Delete ${path}`}
                      className="mr-1 rounded p-1 text-zinc-500 opacity-0 transition-opacity hover:bg-zinc-800 hover:text-rose-400 focus:opacity-100 group-hover:opacity-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="border-t border-zinc-800/80 px-3 py-2 text-[11px] text-zinc-500">
        {sortedPaths.length} {sortedPaths.length === 1 ? "file" : "files"}
      </div>
    </aside>
  );
}
