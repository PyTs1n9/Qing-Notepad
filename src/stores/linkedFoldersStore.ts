/**
 * Linked folders registry: the persistent list of external folders plus the
 * single current view (`"builtin"` or a folder id).
 *
 * Invariant (docs/decisions-linked-folders-v3.md D1/D2): adding a folder only
 * appends to the list. It never changes `current`, so importing never pulls the
 * sidebar away from what the user is looking at.
 */

import { create } from "zustand";
import { toast } from "@/stores/toastStore";
import { useLocalDocsStore } from "@/stores/localDocsStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { t, tWithParams } from "@/utils/i18n";
import {
  addLinkedFolder,
  listLinkedFolders,
  pickLinkedFolder,
  removeLinkedFolder,
  setLinkedCurrent,
  setLinkedReadOnly,
  LinkedFoldersError,
} from "@/utils/linkedFolders/client";
import { folderNameFromPath } from "@/utils/linkedFolders/paths";
import { BUILTIN_LOCATION, type LinkedFolder } from "@/types/linkedFolders";

interface LinkedFoldersStore {
  folders: LinkedFolder[];
  /** `"builtin"` or a folder id. */
  current: string;
  loaded: boolean;
  loading: boolean;
  error: string | null;

  load: () => Promise<void>;
  refresh: () => Promise<void>;
  /** Picks a folder when `path` is omitted. Returns the added folder, or null when cancelled/failed. */
  addFolder: (path?: string) => Promise<LinkedFolder | null>;
  removeFolder: (id: string) => Promise<boolean>;
  setCurrent: (current: string) => Promise<void>;
  setReadOnly: (id: string, readOnly: boolean) => Promise<void>;
}

function currentLang() {
  return useSettingsStore.getState().lang;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const useLinkedFoldersStore = create<LinkedFoldersStore>((set, get) => ({
  folders: [],
  current: BUILTIN_LOCATION,
  loaded: false,
  loading: false,
  error: null,

  load: async () => {
    if (get().loading) return;
    set({ loading: true, error: null });
    try {
      const state = await listLinkedFolders();
      set({
        folders: state.folders,
        current: state.current,
        loaded: true,
        loading: false,
        error: null,
      });
    } catch (error) {
      // A missing desktop bridge (plain browser dev) simply means no folders.
      // A corrupt registry keeps its error visible instead of looking empty.
      const message = error instanceof LinkedFoldersError && error.code !== "LINKED_IO"
        ? errorText(error)
        : null;
      set({
        folders: [],
        current: BUILTIN_LOCATION,
        loaded: true,
        loading: false,
        error: message,
      });
    }
  },

  refresh: async () => {
    try {
      const state = await listLinkedFolders();
      set({ folders: state.folders, current: state.current, loaded: true, error: null });
    } catch (error) {
      set({ error: errorText(error) });
    }
  },

  addFolder: async (path) => {
    let target = path;
    if (!target) {
      try {
        target = (await pickLinkedFolder()) ?? undefined;
      } catch (error) {
        toast(errorText(error), "danger");
        return null;
      }
      if (!target) return null;
    }
    const before = get().folders;
    try {
      const state = await addLinkedFolder(target);
      set({ folders: state.folders, current: state.current, loaded: true, error: null });
      if (state.folders.length === before.length) {
        toast(t(currentLang(), "linkedFolderAlreadyAdded"), "info");
        return state.folders.find((folder) => folder.path.toLowerCase() === target!.toLowerCase()) ?? null;
      }
      const added = state.folders.find((folder) => !before.some((item) => item.id === folder.id)) ?? null;
      toast(
        tWithParams(currentLang(), "linkedFolderAdded", {
          name: added?.name ?? folderNameFromPath(target),
        }),
        "success",
      );
      return added;
    } catch (error) {
      toast(errorText(error), "danger");
      return null;
    }
  },

  removeFolder: async (id) => {
    const target = get().folders.find((folder) => folder.id === id);
    try {
      const state = await removeLinkedFolder(id);
      set({ folders: state.folders, current: state.current });
      if (target) {
        toast(
          tWithParams(currentLang(), "linkedFolderRemoved", { name: target.name }),
          "info",
        );
      }
      return true;
    } catch (error) {
      toast(errorText(error), "danger");
      return false;
    }
  },

  setCurrent: async (current) => {
    const previous = get().current;
    if (previous === current) return;
    set({ current });
    try {
      const state = await setLinkedCurrent(current);
      set({ folders: state.folders, current: state.current });
    } catch (error) {
      set({ current: previous });
      toast(errorText(error), "danger");
    }
  },

  setReadOnly: async (id, readOnly) => {
    const previous = get().folders;
    set({ folders: previous.map((folder) => (folder.id === id ? { ...folder, readOnly } : folder)) });
    // Open buffers of this folder must refuse saves immediately, not only in
    // the view: keep the document-level flag in step with the folder switch.
    useLocalDocsStore.getState().setFolderReadOnly(id, readOnly);
    try {
      const state = await setLinkedReadOnly(id, readOnly);
      set({ folders: state.folders });
    } catch (error) {
      set({ folders: previous });
      useLocalDocsStore.getState().setFolderReadOnly(id, !readOnly);
      toast(errorText(error), "danger");
    }
  },
}));

export function currentFolderOf(state: Pick<LinkedFoldersStore, "folders" | "current">): LinkedFolder | null {
  if (state.current === BUILTIN_LOCATION) return null;
  return state.folders.find((folder) => folder.id === state.current) ?? null;
}
