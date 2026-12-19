import {
  VFS_CORRUPT_KEY,
  VFS_LIMITS,
  VFS_STORAGE_KEY,
  normalizeLanguageId,
  normalizeLineEndings,
  normalizePath,
  type PersistedVfs,
  type VfsFile,
  type VfsMap,
} from "@/lib/contracts/vfs";

const textEncoder = new TextEncoder();

export function measureBytes(value: string): number {
  return textEncoder.encode(value).byteLength;
}

export function measureVfsBytes(vfs: VfsMap): number {
  let total = 0;
  for (const file of Object.values(vfs)) {
    total += measureBytes(file.path) + measureBytes(file.content);
  }
  return total;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function backupCorruptBlob(raw: string): void {
  try {
    window.localStorage.setItem(VFS_CORRUPT_KEY, raw);
  } catch {
    // Ignore storage quota/privacy failures while backing up corrupt state.
  }
}

function sanitizeVfsMap(rawFiles: Record<string, unknown>): VfsMap | null {
  const sanitized: VfsMap = {};
  const seenLower = new Set<string>();
  let fileCount = 0;
  let totalBytes = 0;

  for (const [rawKey, rawEntry] of Object.entries(rawFiles)) {
    if (fileCount >= VFS_LIMITS.maxFiles) break;
    if (!isPlainObject(rawEntry)) continue;

    const normalized = normalizePath(rawKey);
    if (!normalized) continue;

    const lower = normalized.toLowerCase();
    if (seenLower.has(lower)) continue;

    if (typeof rawEntry.content !== "string") continue;
    const content = normalizeLineEndings(rawEntry.content);
    const fileBytes = measureBytes(content);
    if (fileBytes > VFS_LIMITS.maxFileBytes) continue;

    const nextTotal = totalBytes + measureBytes(normalized) + fileBytes;
    if (nextTotal > VFS_LIMITS.maxTotalBytes) break;

    const version =
      typeof rawEntry.version === "number" &&
      Number.isInteger(rawEntry.version) &&
      rawEntry.version >= 1
        ? rawEntry.version
        : 1;

    const updatedAt =
      typeof rawEntry.updatedAt === "number" && Number.isFinite(rawEntry.updatedAt)
        ? rawEntry.updatedAt
        : 0;

    const file: VfsFile = {
      path: normalized,
      content,
      language: normalizeLanguageId(rawEntry.language, normalized),
      version,
      updatedAt,
      ...(rawEntry.readOnly === true ? { readOnly: true } : {}),
    };

    sanitized[normalized] = file;
    seenLower.add(lower);
    fileCount += 1;
    totalBytes = nextTotal;
  }

  return sanitized;
}

export function parsePersistedVfs(raw: string): VfsMap | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) return null;
  if (parsed.v !== 1 || !isPlainObject(parsed.files)) return null;

  return sanitizeVfsMap(parsed.files);
}

export function loadVfs(storageKey: string = VFS_STORAGE_KEY): VfsMap | null {
  if (typeof window === "undefined") return null;

  let raw: string | null;
  try {
    raw = window.localStorage.getItem(storageKey);
  } catch {
    return null;
  }

  if (raw === null) return null;

  const files = parsePersistedVfs(raw);
  if (files === null) {
    backupCorruptBlob(raw);
    return null;
  }

  return files;
}

export type SaveVfsResult =
  | { ok: true }
  | { ok: false; reason: "unavailable" | "limit_exceeded" | "storage_error" };

export function saveVfs(
  vfs: VfsMap,
  storageKey: string = VFS_STORAGE_KEY
): SaveVfsResult {
  if (typeof window === "undefined") {
    return { ok: false, reason: "unavailable" };
  }

  const totalBytes = measureVfsBytes(vfs);
  if (
    Object.keys(vfs).length > VFS_LIMITS.maxFiles ||
    totalBytes > VFS_LIMITS.maxTotalBytes
  ) {
    return { ok: false, reason: "limit_exceeded" };
  }

  const envelope: PersistedVfs = {
    v: 1,
    savedAt: Date.now(),
    files: vfs,
  };

  try {
    window.localStorage.setItem(storageKey, JSON.stringify(envelope));
    return { ok: true };
  } catch {
    return { ok: false, reason: "storage_error" };
  }
}

/**
 * Multi-tab merge: last-writer-wins at file level using updatedAt / version.
 */
export function mergeVfsMaps(current: VfsMap, incoming: VfsMap): VfsMap {
  const merged: VfsMap = { ...current };

  for (const [path, incomingFile] of Object.entries(incoming)) {
    const existing = merged[path];
    if (!existing) {
      merged[path] = incomingFile;
      continue;
    }

    if (
      incomingFile.updatedAt > existing.updatedAt ||
      (incomingFile.updatedAt === existing.updatedAt &&
        incomingFile.version > existing.version)
    ) {
      merged[path] = incomingFile;
    }
  }

  return merged;
}
