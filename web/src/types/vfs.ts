import {
  languageFromPath,
  toMonacoLanguage,
  type MonacoLanguageId,
} from "@/lib/contracts/vfs";

export {
  CONTRACT_VERSION,
  VFS_CORRUPT_KEY,
  VFS_LIMITS,
  VFS_STORAGE_KEY,
  VALID_LANGUAGE_IDS,
  hasCaseCollision,
  languageFromPath,
  normalizeLanguageId,
  normalizeLineEndings,
  normalizePath,
  toMonacoLanguage,
  type LanguageId,
  type MonacoLanguageId,
  type PersistedVfs,
  type VfsFile,
  type VfsMap,
  type VfsPath,
} from "@/lib/contracts/vfs";

/**
 * Maps a file path to its corresponding Monaco Editor language ID.
 * Supports: .ts/.tsx, .js/.jsx, .py, .cpp/.cc/.h, .c, .rs, .go, .java,
 * .cs, .html, .css, .json, .sql, .sh, .md (defaults to "plaintext").
 */
export function detectLanguage(path: string): MonacoLanguageId {
  return toMonacoLanguage(languageFromPath(path));
}
