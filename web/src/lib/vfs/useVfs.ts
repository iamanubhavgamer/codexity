"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  VFS_LIMITS,
  VFS_STORAGE_KEY,
  hasCaseCollision,
  languageFromPath,
  normalizeLineEndings,
  normalizePath,
  type VfsFile,
  type VfsMap,
  type VfsPath,
} from "@/types/vfs";
import { STARTER_PROJECT } from "@/lib/starter-project";
import {
  loadVfs,
  measureBytes,
  measureVfsBytes,
  mergeVfsMaps,
  parsePersistedVfs,
  saveVfs,
} from "@/lib/vfs/storage";

export type SaveStatus = "idle" | "saving" | "saved" | "error";

export type VfsMutationResult =
  | { ok: true; path: VfsPath }
  | { ok: false; error: string };

const SAVE_DEBOUNCE_MS = 500;

function cloneStarterProject(updatedAt: number = 0): VfsMap {
  const clone: VfsMap = {};
  for (const [key, file] of Object.entries(STARTER_PROJECT)) {
    clone[key] = { ...file, updatedAt };
  }
  return clone;
}

export function useVfs(storageKey: string = VFS_STORAGE_KEY) {
  // Identical on server and first client render to guarantee zero hydration mismatch.
  const [vfs, setVfs] = useState<VfsMap>(() => cloneStarterProject(0));
  const [hydrated, setHydrated] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);

  const vfsRef = useRef<VfsMap>(vfs);
  const skipNextSaveRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    vfsRef.current = vfs;
  }, [vfs]);

  const clearPendingSave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  // Hydrate from localStorage strictly after mount (never during SSR or render).
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const loaded = loadVfs(storageKey);
      if (loaded !== null) {
        skipNextSaveRef.current = true;
        vfsRef.current = loaded;
        setVfs(loaded);
      }
      setHydrated(true);
    });
    return () => {
      cancelled = true;
    };
  }, [storageKey]);

  // Debounced persistence — never runs before hydration completes.
  useEffect(() => {
    if (!hydrated) return;

    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }

    clearPendingSave();

    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      const result = saveVfs(vfs, storageKey);
      if (result.ok) {
        setSaveStatus("saved");
        setSaveError(null);
      } else {
        setSaveStatus("error");
        setSaveError(
          result.reason === "limit_exceeded"
            ? "Not saved: workspace exceeds 4 MB storage limit"
            : "Not saved: browser storage unavailable or full"
        );
      }
    }, SAVE_DEBOUNCE_MS);

    return clearPendingSave;
  }, [vfs, hydrated, storageKey, clearPendingSave]);

  // Multi-tab synchronization: last-writer-wins at file level.
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== storageKey || event.newValue === null) return;
      const incoming = parsePersistedVfs(event.newValue);
      if (!incoming) return;

      skipNextSaveRef.current = true;
      setVfs((prev) => {
        const merged = mergeVfsMaps(prev, incoming);
        vfsRef.current = merged;
        return merged;
      });
    };

    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [storageKey]);

  const createFile = useCallback(
    (rawPath: string, initialContent = ""): VfsMutationResult => {
      const normalized = normalizePath(rawPath);
      if (!normalized) {
        return {
          ok: false,
          error: "Invalid path (avoid .., absolute paths, .git/, node_modules/).",
        };
      }

      const content = normalizeLineEndings(initialContent);
      const fileBytes = measureBytes(content);
      if (fileBytes > VFS_LIMITS.maxFileBytes) {
        return { ok: false, error: "File exceeds the 1 MB size limit." };
      }

      const current = vfsRef.current;
      if (current[normalized]) {
        return { ok: false, error: `"${normalized}" already exists.` };
      }
      if (hasCaseCollision(current, normalized)) {
        return {
          ok: false,
          error: `"${normalized}" conflicts with an existing file's casing.`,
        };
      }
      if (Object.keys(current).length >= VFS_LIMITS.maxFiles) {
        return {
          ok: false,
          error: `Workspace limit of ${VFS_LIMITS.maxFiles} files reached.`,
        };
      }
      if (
        measureVfsBytes(current) + measureBytes(normalized) + fileBytes >
        VFS_LIMITS.maxTotalBytes
      ) {
        return {
          ok: false,
          error: "Workspace exceeds the 4 MB total size limit.",
        };
      }

      const newFile: VfsFile = {
        path: normalized,
        content,
        language: languageFromPath(normalized),
        version: 1,
        updatedAt: Date.now(),
      };

      const next = { ...current, [normalized]: newFile };
      vfsRef.current = next;
      setVfs(next);
      setSaveStatus("saving");
      return { ok: true, path: normalized };
    },
    []
  );

  const updateFileContent = useCallback((path: VfsPath, rawContent: string) => {
    const content = normalizeLineEndings(rawContent);
    const current = vfsRef.current;
    const existing = current[path];
    if (!existing || existing.readOnly) return;
    if (existing.content === content) return;

    const nextFileBytes = measureBytes(content);
    if (nextFileBytes > VFS_LIMITS.maxFileBytes) {
      setSaveStatus("error");
      setSaveError(`Not saved: "${path}" exceeds the 1 MB file size limit`);
      return;
    }

    const deltaBytes = nextFileBytes - measureBytes(existing.content);
    if (measureVfsBytes(current) + deltaBytes > VFS_LIMITS.maxTotalBytes) {
      setSaveStatus("error");
      setSaveError("Not saved: workspace exceeds 4 MB storage limit");
      return;
    }

    const updated: VfsFile = {
      ...existing,
      content,
      version: existing.version + 1,
      updatedAt: Date.now(),
    };

    const next = { ...current, [path]: updated };
    vfsRef.current = next;
    setVfs(next);
    setSaveStatus("saving");
  }, []);

  const deleteFile = useCallback((path: VfsPath): VfsMutationResult => {
    const current = vfsRef.current;
    const existing = current[path];
    if (!existing) {
      return { ok: false, error: `"${path}" was not found.` };
    }
    if (existing.readOnly) {
      return { ok: false, error: `"${path}" is read-only.` };
    }
    const next = { ...current };
    delete next[path];
    vfsRef.current = next;
    setVfs(next);
    setSaveStatus("saving");
    return { ok: true, path };
  }, []);

  const upsertFile = useCallback(
    (rawPath: string, rawContent: string): VfsMutationResult => {
      const normalized = normalizePath(rawPath);
      if (!normalized) {
        return {
          ok: false,
          error: "Invalid path (avoid .., absolute paths, .git/, node_modules/).",
        };
      }

      const content = normalizeLineEndings(rawContent);
      const fileBytes = measureBytes(content);
      if (fileBytes > VFS_LIMITS.maxFileBytes) {
        return { ok: false, error: `"${normalized}" exceeds the 1 MB file limit.` };
      }

      const current = vfsRef.current;
      const existing = current[normalized];
      if (existing?.readOnly) {
        return { ok: false, error: `"${normalized}" is read-only.` };
      }
      if (!existing && hasCaseCollision(current, normalized)) {
        return {
          ok: false,
          error: `"${normalized}" conflicts with an existing file's casing.`,
        };
      }
      if (!existing && Object.keys(current).length >= VFS_LIMITS.maxFiles) {
        return {
          ok: false,
          error: `Workspace limit of ${VFS_LIMITS.maxFiles} files reached.`,
        };
      }

      const deltaBytes = existing
        ? fileBytes - measureBytes(existing.content)
        : measureBytes(normalized) + fileBytes;
      if (measureVfsBytes(current) + deltaBytes > VFS_LIMITS.maxTotalBytes) {
        return {
          ok: false,
          error: "Workspace exceeds the 4 MB total size limit.",
        };
      }

      const nextFile: VfsFile = existing
        ? {
            ...existing,
            content,
            version: existing.version + 1,
            updatedAt: Date.now(),
          }
        : {
            path: normalized,
            content,
            language: languageFromPath(normalized),
            version: 1,
            updatedAt: Date.now(),
          };

      const next = { ...current, [normalized]: nextFile };
      vfsRef.current = next;
      setVfs(next);
      setSaveStatus("saving");
      return { ok: true, path: normalized };
    },
    []
  );

  const applyFiles = useCallback(
    (
      changes: { path: string; content: string }[]
    ): { applied: VfsPath[]; errors: string[] } => {
      const next: VfsMap = { ...vfsRef.current };
      const applied: VfsPath[] = [];
      const errors: string[] = [];
      const now = Date.now();
      let totalBytes = measureVfsBytes(next);

      for (const change of changes) {
        const normalized = normalizePath(change.path);
        if (!normalized) {
          errors.push(`Invalid path: "${change.path}".`);
          continue;
        }
        const content = normalizeLineEndings(change.content);
        const fileBytes = measureBytes(content);
        if (fileBytes > VFS_LIMITS.maxFileBytes) {
          errors.push(`"${normalized}" exceeds the 1 MB file limit.`);
          continue;
        }

        const existing = next[normalized];
        if (existing?.readOnly) {
          errors.push(`"${normalized}" is read-only.`);
          continue;
        }
        if (!existing && hasCaseCollision(next, normalized)) {
          errors.push(`"${normalized}" conflicts with an existing file's casing.`);
          continue;
        }
        if (!existing && Object.keys(next).length >= VFS_LIMITS.maxFiles) {
          errors.push(`Workspace limit of ${VFS_LIMITS.maxFiles} files reached.`);
          continue;
        }

        const deltaBytes = existing
          ? fileBytes - measureBytes(existing.content)
          : measureBytes(normalized) + fileBytes;
        if (totalBytes + deltaBytes > VFS_LIMITS.maxTotalBytes) {
          errors.push(`"${normalized}" would exceed the 4 MB workspace limit.`);
          continue;
        }

        next[normalized] = existing
          ? {
              ...existing,
              content,
              version: existing.version + 1,
              updatedAt: now,
            }
          : {
              path: normalized,
              content,
              language: languageFromPath(normalized),
              version: 1,
              updatedAt: now,
            };
        totalBytes += deltaBytes;
        applied.push(normalized);
      }

      if (applied.length > 0) {
        vfsRef.current = next;
        setVfs(next);
        setSaveStatus("saving");
      }

      return { applied, errors };
    },
    []
  );

  const replaceVfs = useCallback(
    (template: VfsMap) => {
      clearPendingSave();
      const now = Date.now();
      const fresh: VfsMap = {};
      for (const [key, file] of Object.entries(template)) {
        fresh[key] = { ...file, updatedAt: now };
      }
      skipNextSaveRef.current = true;
      vfsRef.current = fresh;
      setVfs(fresh);

      const result = saveVfs(fresh, storageKey);
      if (result.ok) {
        setSaveStatus("saved");
        setSaveError(null);
      } else {
        setSaveStatus("error");
        setSaveError("Not saved: browser storage unavailable or full");
      }
    },
    [clearPendingSave, storageKey]
  );

  const resetVfs = useCallback(() => {
    replaceVfs(STARTER_PROJECT);
  }, [replaceVfs]);

  return {
    vfs,
    hydrated,
    saveStatus,
    saveError,
    createFile,
    updateFileContent,
    deleteFile,
    upsertFile,
    applyFiles,
    replaceVfs,
    resetVfs,
  };
}
