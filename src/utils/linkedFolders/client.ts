/** Typed wrappers for the `linked_*` Tauri commands. */

import { invoke, isTauri } from "@tauri-apps/api/core";
import type {
  LinkedErrorPayload,
  LinkedFoldersState,
  DirEntry,
  TextDoc,
} from "@/types/linkedFolders";
import { LINKED_ERROR_CODES } from "@/types/linkedFolders";

export class LinkedFoldersError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "LinkedFoldersError";
    this.code = code;
  }
}

function normalizeError(error: unknown): LinkedFoldersError {
  if (error && typeof error === "object") {
    const payload = error as Partial<LinkedErrorPayload>;
    if (typeof payload.code === "string" && typeof payload.message === "string") {
      return new LinkedFoldersError(payload.code, payload.message);
    }
  }
  // Tauri can surface an already-parsed string error when a command fails
  // before the typed error is constructed.
  if (typeof error === "string") {
    try {
      const parsed = JSON.parse(error) as Partial<LinkedErrorPayload>;
      if (typeof parsed.code === "string" && typeof parsed.message === "string") {
        return new LinkedFoldersError(parsed.code, parsed.message);
      }
    } catch {
      // fall through with the raw message
    }
    return new LinkedFoldersError("LINKED_IO", error);
  }
  return new LinkedFoldersError("LINKED_IO", String(error));
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) {
    throw new LinkedFoldersError("LINKED_IO", "Linked folders are only available in the desktop app.");
  }
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw normalizeError(error);
  }
}

export function listLinkedFolders(): Promise<LinkedFoldersState> {
  return call<LinkedFoldersState>("linked_folders_list");
}

export function addLinkedFolder(path: string): Promise<LinkedFoldersState> {
  return call<LinkedFoldersState>("linked_folders_add", { path });
}

export function removeLinkedFolder(id: string): Promise<LinkedFoldersState> {
  return call<LinkedFoldersState>("linked_folders_remove", { id });
}

export function setLinkedCurrent(current: string): Promise<LinkedFoldersState> {
  return call<LinkedFoldersState>("linked_folders_set_current", { current });
}

export function setLinkedReadOnly(id: string, readOnly: boolean): Promise<LinkedFoldersState> {
  return call<LinkedFoldersState>("linked_folders_set_read_only", { id, readOnly });
}

export function pickLinkedFolder(): Promise<string | null> {
  return call<string | null>("linked_folders_pick");
}

export function listLinkedDir(folderId: string, relDir: string): Promise<DirEntry[]> {
  return call<DirEntry[]>("linked_folders_list_dir", { folderId, relDir });
}

export function readLinkedDoc(folderId: string, relPath: string): Promise<TextDoc> {
  return call<TextDoc>("linked_folders_read", { folderId, relPath });
}

export function writeLinkedDoc(
  folderId: string,
  relPath: string,
  content: string,
  expectedRevision: string,
): Promise<TextDoc> {
  return call<TextDoc>("linked_folders_write", {
    folderId,
    relPath,
    content,
    expectedRevision,
  });
}

export function isLinkedError(error: unknown, code: string): error is LinkedFoldersError {
  return error instanceof LinkedFoldersError && error.code === code;
}

export { LINKED_ERROR_CODES };
