/**
 * Open documents from linked folders: buffers, dirty state, saves and conflicts.
 *
 * Every document is keyed by `local:<folderId>:<relPath>` (also its tab id).
 * The buffer lives here; the file on disk stays the authority. Saving compares
 * the on-disk revision first — a mismatch surfaces as a conflict instead of
 * overwriting whatever an external editor wrote.
 */

import { create } from "zustand";
import { useTabStore } from "@/stores/tabStore";
import {
  LINKED_ERROR_CODES,
  LinkedFoldersError,
  readLinkedDoc,
  writeLinkedDoc,
} from "@/utils/linkedFolders/client";
import {
  localDocKey,
  normalizeEol,
  titleOfRelPath,
} from "@/utils/linkedFolders/paths";

export interface LocalDocConflict {
  content: string;
  revision: string;
  encoding: string;
  eol: string;
  mixedEol: boolean;
}

export type LocalDocStatus = "loading" | "ready" | "missing" | "error";

export interface LocalDoc {
  key: string;
  folderId: string;
  relPath: string;
  title: string;
  content: string;
  /** Last content known to be on disk (kept in the file's own EOL form). */
  savedContent: string;
  revision: string;
  encoding: string;
  eol: string;
  mixedEol: boolean;
  readOnly: boolean;
  status: LocalDocStatus;
  error: string | null;
  saving: boolean;
  conflict: LocalDocConflict | null;
  lastSavedAt: number | null;
}

export function isDocDirty(doc: LocalDoc): boolean {
  return doc.status === "ready" && normalizeEol(doc.content) !== normalizeEol(doc.savedContent);
}

interface LocalDocsStore {
  docs: Record<string, LocalDoc>;
  openDoc: (
    folderId: string,
    relPath: string,
    options?: { readOnly?: boolean; activate?: boolean },
  ) => Promise<void>;
  /** Loads a document for a restored tab id. No-op when already loaded. */
  openByKey: (key: string, readOnly?: boolean) => Promise<void>;
  closeDoc: (key: string) => void;
  closeDocsForFolder: (folderId: string) => void;
  updateContent: (key: string, content: string) => void;
  saveDoc: (key: string, options?: { force?: boolean }) => Promise<boolean>;
  reloadDoc: (key: string) => Promise<void>;
  resolveConflict: (key: string, choice: "reload" | "overwrite") => Promise<void>;
  flushAll: () => Promise<void>;
  setFolderReadOnly: (folderId: string, readOnly: boolean) => void;
  /** Drops buffers whose tabs are gone (after close-other / close-all). */
  pruneDocs: () => void;
  dirtyDocsForFolder: (folderId: string) => LocalDoc[];
}

function blankDoc(
  key: string,
  folderId: string,
  relPath: string,
  readOnly: boolean,
): LocalDoc {
  return {
    key,
    folderId,
    relPath,
    title: titleOfRelPath(relPath),
    content: "",
    savedContent: "",
    revision: "",
    encoding: "utf-8",
    eol: "lf",
    mixedEol: false,
    readOnly,
    status: "loading",
    error: null,
    saving: false,
    conflict: null,
    lastSavedAt: null,
  };
}

function syncDirtyFlag(doc: LocalDoc | undefined): void {
  if (!doc) return;
  useTabStore.getState().markDirty(doc.key, isDocDirty(doc));
}

function isMissingCode(code: string | undefined): boolean {
  return code === LINKED_ERROR_CODES.notFound || code === LINKED_ERROR_CODES.offline;
}

export const useLocalDocsStore = create<LocalDocsStore>((set, get) => ({
  docs: {},

  openDoc: async (folderId, relPath, options) => {
    const key = localDocKey(folderId, relPath);
    const existing = get().docs[key];
    if (existing) {
      if (options?.activate !== false) {
        useTabStore.getState().openLocalTab(key);
      }
      return;
    }
    set((state) => ({
      docs: {
        ...state.docs,
        [key]: blankDoc(key, folderId, relPath, options?.readOnly ?? false),
      },
    }));
    if (options?.activate !== false) {
      useTabStore.getState().openLocalTab(key);
    }
    try {
      const doc = await readLinkedDoc(folderId, relPath);
      set((state) => {
        const current = state.docs[key];
        if (!current) return state;
        return {
          docs: {
            ...state.docs,
            [key]: {
              ...current,
              content: doc.content,
              savedContent: doc.content,
              revision: doc.revision,
              encoding: doc.encoding,
              eol: doc.eol,
              mixedEol: doc.mixedEol,
              status: "ready",
              error: null,
            },
          },
        };
      });
      syncDirtyFlag(get().docs[key]);
    } catch (error) {
      const linked = error instanceof LinkedFoldersError ? error : null;
      set((state) => {
        const current = state.docs[key];
        if (!current) return state;
        return {
          docs: {
            ...state.docs,
            [key]: {
              ...current,
              status: isMissingCode(linked?.code) ? "missing" : "error",
              error: linked?.message ?? String(error),
            },
          },
        };
      });
    }
  },

  openByKey: async (key, readOnly) => {
    const separator = key.indexOf("local:");
    const rest = separator === 0 ? key.slice("local:".length) : "";
    const split = rest.indexOf(":");
    if (split <= 0) return;
    const folderId = rest.slice(0, split);
    const relPath = rest.slice(split + 1);
    if (!folderId || !relPath) return;
    await get().openDoc(folderId, relPath, { readOnly, activate: false });
  },

  closeDoc: (key) => {
    set((state) => {
      if (!(key in state.docs)) return state;
      const next = { ...state.docs };
      delete next[key];
      return { docs: next };
    });
    useTabStore.getState().closeTab(key);
  },

  closeDocsForFolder: (folderId) => {
    const keys = Object.values(get().docs)
      .filter((doc) => doc.folderId === folderId)
      .map((doc) => doc.key);
    for (const key of keys) get().closeDoc(key);
  },

  updateContent: (key, content) => {
    const doc = get().docs[key];
    if (!doc || doc.status !== "ready") return;
    const next = { ...doc, content };
    set((state) => ({ docs: { ...state.docs, [key]: next } }));
    syncDirtyFlag(next);
  },

  saveDoc: async (key, options) => {
    const doc = get().docs[key];
    if (!doc || doc.status !== "ready" || doc.saving || doc.readOnly) return false;
    if (doc.conflict && !options?.force) return false;
    if (!isDocDirty(doc) && !options?.force) {
      syncDirtyFlag(doc);
      return true;
    }
    const contentAtSave = doc.content;
    const normalizedAtSave = normalizeEol(contentAtSave);
    set((state) => {
      const current = state.docs[key];
      if (!current) return state;
      return { docs: { ...state.docs, [key]: { ...current, saving: true } } };
    });
    try {
      const result = await writeLinkedDoc(doc.folderId, doc.relPath, contentAtSave, doc.revision);
      set((state) => {
        const current = state.docs[key];
        if (!current) return state;
        const unchangedWhileSaving = normalizeEol(current.content) === normalizedAtSave;
        return {
          docs: {
            ...state.docs,
            [key]: {
              ...current,
              saving: false,
              // Keep the buffer's own (LF) form when it equals what was saved;
              // otherwise the user kept typing during the write and we must not
              // overwrite that newer text.
              content: unchangedWhileSaving ? result.content : current.content,
              savedContent: result.content,
              revision: result.revision,
              encoding: result.encoding,
              eol: result.eol,
              mixedEol: result.mixedEol,
              lastSavedAt: Date.now(),
              conflict: null,
              error: null,
              status: "ready",
            },
          },
        };
      });
      syncDirtyFlag(get().docs[key]);
      return true;
    } catch (error) {
      const linked = error instanceof LinkedFoldersError ? error : null;
      if (linked?.code === LINKED_ERROR_CODES.conflict) {
        let conflict: LocalDocConflict | null = null;
        try {
          const disk = await readLinkedDoc(doc.folderId, doc.relPath);
          conflict = {
            content: disk.content,
            revision: disk.revision,
            encoding: disk.encoding,
            eol: disk.eol,
            mixedEol: disk.mixedEol,
          };
        } catch {
          conflict = null;
        }
        set((state) => {
          const current = state.docs[key];
          if (!current) return state;
          return {
            docs: { ...state.docs, [key]: { ...current, saving: false, conflict } },
          };
        });
        syncDirtyFlag(get().docs[key]);
        return false;
      }
      set((state) => {
        const current = state.docs[key];
        if (!current) return state;
        return {
          docs: {
            ...state.docs,
            [key]: {
              ...current,
              saving: false,
              status: isMissingCode(linked?.code) ? "missing" : current.status,
              error: linked?.message ?? String(error),
            },
          },
        };
      });
      return false;
    }
  },

  reloadDoc: async (key) => {
    const doc = get().docs[key];
    if (!doc) return;
    try {
      const disk = await readLinkedDoc(doc.folderId, doc.relPath);
      set((state) => {
        const current = state.docs[key];
        if (!current) return state;
        return {
          docs: {
            ...state.docs,
            [key]: {
              ...current,
              content: disk.content,
              savedContent: disk.content,
              revision: disk.revision,
              encoding: disk.encoding,
              eol: disk.eol,
              mixedEol: disk.mixedEol,
              status: "ready",
              error: null,
              conflict: null,
            },
          },
        };
      });
      syncDirtyFlag(get().docs[key]);
    } catch (error) {
      const linked = error instanceof LinkedFoldersError ? error : null;
      set((state) => {
        const current = state.docs[key];
        if (!current) return state;
        return {
          docs: {
            ...state.docs,
            [key]: {
              ...current,
              status: isMissingCode(linked?.code) ? "missing" : "error",
              error: linked?.message ?? String(error),
            },
          },
        };
      });
    }
  },

  resolveConflict: async (key, choice) => {
    const doc = get().docs[key];
    if (!doc || !doc.conflict) return;
    if (choice === "reload") {
      const conflict = doc.conflict;
      set((state) => {
        const current = state.docs[key];
        if (!current) return state;
        return {
          docs: {
            ...state.docs,
            [key]: {
              ...current,
              content: conflict.content,
              savedContent: conflict.content,
              revision: conflict.revision,
              encoding: conflict.encoding,
              eol: conflict.eol,
              mixedEol: conflict.mixedEol,
              conflict: null,
              error: null,
              status: "ready",
            },
          },
        };
      });
      syncDirtyFlag(get().docs[key]);
      return;
    }
    // Overwrite: write the local buffer against the conflict's disk revision.
    const contentAtSave = doc.content;
    const normalizedAtSave = normalizeEol(contentAtSave);
    const expected = doc.conflict.revision;
    set((state) => {
      const current = state.docs[key];
      if (!current) return state;
      return { docs: { ...state.docs, [key]: { ...current, saving: true } } };
    });
    try {
      const result = await writeLinkedDoc(doc.folderId, doc.relPath, contentAtSave, expected);
      set((state) => {
        const current = state.docs[key];
        if (!current) return state;
        const unchangedWhileSaving = normalizeEol(current.content) === normalizedAtSave;
        return {
          docs: {
            ...state.docs,
            [key]: {
              ...current,
              saving: false,
              content: unchangedWhileSaving ? result.content : current.content,
              savedContent: result.content,
              revision: result.revision,
              encoding: result.encoding,
              eol: result.eol,
              mixedEol: result.mixedEol,
              conflict: null,
              error: null,
              status: "ready",
              lastSavedAt: Date.now(),
            },
          },
        };
      });
      syncDirtyFlag(get().docs[key]);
    } catch (error) {
      const linked = error instanceof LinkedFoldersError ? error : null;
      set((state) => {
        const current = state.docs[key];
        if (!current) return state;
        return {
          docs: {
            ...state.docs,
            [key]: {
              ...current,
              saving: false,
              error: linked?.message ?? String(error),
            },
          },
        };
      });
    }
  },

  flushAll: async () => {
    const keys = Object.values(get().docs)
      .filter((doc) => isDocDirty(doc) && !doc.readOnly && doc.status === "ready" && !doc.conflict)
      .map((doc) => doc.key);
    for (const key of keys) {
      await get().saveDoc(key);
    }
  },

  setFolderReadOnly: (folderId, readOnly) => {
    set((state) => {
      let changed = false;
      const next: Record<string, LocalDoc> = { ...state.docs };
      for (const [key, doc] of Object.entries(next)) {
        if (doc.folderId === folderId && doc.readOnly !== readOnly) {
          next[key] = { ...doc, readOnly };
          changed = true;
        }
      }
      return changed ? { docs: next } : state;
    });
  },

  pruneDocs: () => {
    const tabIds = new Set(useTabStore.getState().tabs.map((tab) => tab.id));
    set((state) => {
      let changed = false;
      const next: Record<string, LocalDoc> = {};
      for (const [key, doc] of Object.entries(state.docs)) {
        if (tabIds.has(key)) next[key] = doc;
        else changed = true;
      }
      return changed ? { docs: next } : state;
    });
  },

  dirtyDocsForFolder: (folderId) => {
    return Object.values(get().docs).filter(
      (doc) => doc.folderId === folderId && isDocDirty(doc),
    );
  },
}));
