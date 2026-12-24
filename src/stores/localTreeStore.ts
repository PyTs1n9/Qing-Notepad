/**
 * Per-folder lazy directory cache for the sidebar tree.
 *
 * Only directly listed directories are cached; expanding a directory triggers
 * its own one-level listing. Errors keep the code so the tree can tell an
 * offline folder apart from a generic read failure.
 */

import { create } from "zustand";
import { LINKED_ERROR_CODES, LinkedFoldersError, listLinkedDir } from "@/utils/linkedFolders/client";
import { normalizeRelPath } from "@/utils/linkedFolders/paths";
import type { DirEntry } from "@/types/linkedFolders";

export type TreeFilter = "notes" | "all";

export interface DirNode {
  entries: DirEntry[];
  loading: boolean;
  loaded: boolean;
  errorCode: string | null;
  errorMessage: string | null;
}

export function treeKey(folderId: string, relDir: string): string {
  return `${folderId}:${normalizeRelPath(relDir)}`;
}

interface LocalTreeStore {
  dirs: Record<string, DirNode>;
  /** Expanded subdirectories, keyed by `folderId:relDir`. The root is always open. */
  expanded: Record<string, boolean>;
  filter: TreeFilter;
  loadDir: (folderId: string, relDir: string, force?: boolean) => Promise<void>;
  toggleExpanded: (folderId: string, relDir: string) => void;
  collapseAll: (folderId: string) => void;
  resetFolder: (folderId: string) => void;
  setFilter: (filter: TreeFilter) => void;
}

const EMPTY_NODE: DirNode = {
  entries: [],
  loading: false,
  loaded: false,
  errorCode: null,
  errorMessage: null,
};

/** UI preference shared with the Graph panel's localStorage convention. */
const FILTER_STORAGE_KEY = "qing-linked-folder-filter";

function readStoredFilter(): TreeFilter {
  try {
    if (typeof window === "undefined") return "notes";
    return window.localStorage.getItem(FILTER_STORAGE_KEY) === "all" ? "all" : "notes";
  } catch {
    return "notes";
  }
}

function storeFilter(filter: TreeFilter): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(FILTER_STORAGE_KEY, filter);
    }
  } catch {
    // A blocked storage area only costs the preference, never the tree.
  }
}

export const useLocalTreeStore = create<LocalTreeStore>((set, get) => ({
  dirs: {},
  expanded: {},
  filter: readStoredFilter(),

  loadDir: async (folderId, relDir, force = false) => {
    const normalized = normalizeRelPath(relDir);
    const key = treeKey(folderId, normalized);
    const node = get().dirs[key] ?? EMPTY_NODE;
    if (node.loading) return;
    if (node.loaded && !force) return;
    set((state) => ({
      dirs: {
        ...state.dirs,
        [key]: {
          ...(state.dirs[key] ?? EMPTY_NODE),
          loading: true,
          errorCode: null,
          errorMessage: null,
        },
      },
    }));
    try {
      const entries = await listLinkedDir(folderId, normalized);
      set((state) => ({
        dirs: {
          ...state.dirs,
          [key]: {
            entries,
            loading: false,
            loaded: true,
            errorCode: null,
            errorMessage: null,
          },
        },
      }));
    } catch (error) {
      const linked = error instanceof LinkedFoldersError ? error : null;
      set((state) => ({
        dirs: {
          ...state.dirs,
          [key]: {
            entries: state.dirs[key]?.entries ?? [],
            loading: false,
            loaded: true,
            errorCode: linked?.code ?? "LINKED_IO",
            errorMessage: linked?.message ?? String(error),
          },
        },
      }));
    }
  },

  toggleExpanded: (folderId, relDir) => {
    const key = treeKey(folderId, relDir);
    const next = !get().expanded[key];
    set((state) => ({ expanded: { ...state.expanded, [key]: next } }));
    if (next) {
      void get().loadDir(folderId, relDir);
    }
  },

  collapseAll: (folderId) => {
    set((state) => {
      const next: Record<string, boolean> = {};
      for (const [key, value] of Object.entries(state.expanded)) {
        if (!key.startsWith(`${folderId}:`) || value) next[key] = value;
      }
      return { expanded: next };
    });
  },

  resetFolder: (folderId) => {
    set((state) => {
      const dirs: Record<string, DirNode> = {};
      for (const [key, value] of Object.entries(state.dirs)) {
        if (!key.startsWith(`${folderId}:`)) dirs[key] = value;
      }
      const expanded: Record<string, boolean> = {};
      for (const [key, value] of Object.entries(state.expanded)) {
        if (!key.startsWith(`${folderId}:`)) expanded[key] = value;
      }
      return { dirs, expanded };
    });
  },

  setFilter: (filter) => {
    set({ filter });
    storeFilter(filter);
  },
}));

/** Entries visible under the current filter (directories always stay visible). */
export function visibleEntries(entries: DirEntry[], filter: TreeFilter): DirEntry[] {
  if (filter === "all") return entries;
  return entries.filter((entry) => entry.isDir || entry.isNote);
}

export function isFolderOfflineCode(code: string | null): boolean {
  return code === LINKED_ERROR_CODES.offline || code === LINKED_ERROR_CODES.notFound;
}
