/**
 * Pure helpers for linked-folder document identity.
 *
 * A linked document's key doubles as its tab id: `local:<folderId>:<relPath>`.
 * Folder ids are `lf-<16 hex>` (no colon) and Windows paths cannot contain a
 * colon, so the first colon after the prefix is always the separator.
 */

import { BUILTIN_LOCATION } from "@/types/linkedFolders";

export const LOCAL_KEY_PREFIX = "local:";
export const NOTE_EXTENSIONS = [".md", ".markdown", ".txt"] as const;

export function localDocKey(folderId: string, relPath: string): string {
  return `${LOCAL_KEY_PREFIX}${folderId}:${normalizeRelPath(relPath)}`;
}

export function isLocalKey(id: string): boolean {
  return id.startsWith(LOCAL_KEY_PREFIX);
}

export function parseLocalKey(key: string): { folderId: string; relPath: string } | null {
  if (!key.startsWith(LOCAL_KEY_PREFIX)) return null;
  const rest = key.slice(LOCAL_KEY_PREFIX.length);
  const separator = rest.indexOf(":");
  if (separator <= 0 || separator === rest.length - 1) return null;
  return { folderId: rest.slice(0, separator), relPath: rest.slice(separator + 1) };
}

export function normalizeRelPath(relPath: string): string {
  return relPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

export function titleOfRelPath(relPath: string): string {
  const normalized = normalizeRelPath(relPath);
  const parts = normalized.split("/");
  return parts[parts.length - 1] || normalized || "untitled";
}

export function isNoteFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return NOTE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/** Parent directory of a relative path; empty string for root-level files. */
export function parentRelDir(relPath: string): string {
  const normalized = normalizeRelPath(relPath);
  const index = normalized.lastIndexOf("/");
  return index < 0 ? "" : normalized.slice(0, index);
}

export function joinRelPath(dir: string, name: string): string {
  const base = normalizeRelPath(dir);
  return base ? `${base}/${name}` : name;
}

/** Normalises CRLF/CR to LF so dirty checks and comparisons ignore EOL form. */
export function normalizeEol(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function locationLabelKey(current: string): string {
  return current === BUILTIN_LOCATION ? "builtin" : current;
}

export function isBuiltinLocation(current: string): boolean {
  return current === BUILTIN_LOCATION;
}

/** Human-readable folder name from an absolute Windows or POSIX path. */
export function folderNameFromPath(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
