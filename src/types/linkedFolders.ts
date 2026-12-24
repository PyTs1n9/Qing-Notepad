/** Shared types for linked external folders (docs/dev-guide-linked-folders-v3.md). */

/** Reserved location id for the built-in notebook in the location switcher. */
export const BUILTIN_LOCATION = "builtin";

export interface LinkedFolder {
  id: string;
  path: string;
  name: string;
  addedAt: number;
  readOnly: boolean;
  /** Runtime check: false when the directory is missing or its drive is offline. */
  exists: boolean;
}

export interface LinkedFoldersState {
  /** `"builtin"` or a folder id. */
  current: string;
  folders: LinkedFolder[];
}

export interface DirEntry {
  name: string;
  /** Relative to the linked folder root, `/` separated. */
  relPath: string;
  isDir: boolean;
  isNote: boolean;
  size: number;
  modifiedMs: number;
}

export type TextEncoding = "utf-8" | "utf-8-bom" | "gb18030";
export type LineEnding = "lf" | "crlf";

export interface TextDoc {
  content: string;
  encoding: string;
  eol: string;
  mixedEol: boolean;
  /** sha256 hex of the raw bytes at read time. */
  revision: string;
  size: number;
  modifiedMs: number;
}

export interface LinkedErrorPayload {
  code: string;
  message: string;
}

export const LINKED_ERROR_CODES = {
  conflict: "LINKED_CONFLICT",
  readOnly: "LINKED_READ_ONLY",
  mixedEol: "LINKED_MIXED_EOL",
  notFound: "LINKED_NOT_FOUND",
  offline: "LINKED_OFFLINE",
  tooLarge: "LINKED_TOO_LARGE",
  binary: "LINKED_BINARY",
  encoding: "LINKED_UNSUPPORTED_ENCODING",
  invalidPath: "LINKED_INVALID_PATH",
  reservedPath: "LINKED_RESERVED_PATH",
  stateCorrupt: "LINKED_STATE_CORRUPT",
} as const;
