import { create } from "zustand";
import { useNoteStore } from "@/stores/noteStore";

/**
 * A single open tab.
 *
 * `preview` mirrors the editor convention popularised by VS Code: a single
 * click in the sidebar opens a *preview* tab that the next single click
 * replaces, while a double click (or any content edit) promotes it to a
 * pinned tab. Preview tabs are never persisted, so a restart never restores a
 * half-open note the user never really committed to.
 *
 * `source` is `"local"` for documents opened from a linked folder (their `id`
 * is the document key `local:<folderId>:<relPath>`); omitted means a built-in
 * note. Built-in tabs stay in `noteStore.activeNoteId`; when a local tab is
 * active `activeLocalId` is non-null and wins over the built-in active note.
 */
export interface NoteTab {
  id: string;
  preview: boolean;
  source?: "builtin" | "local";
}

export type TabDropPosition = "before" | "after";

const isLocalTab = (tab: NoteTab | undefined | null): boolean => tab?.source === "local";

interface TabState {
  tabs: NoteTab[];
  /** Note ids whose editor content differs from what is on disk. */
  dirtyIds: string[];
  /** Active linked-folder document key, or null when a built-in note is active. */
  activeLocalId: string | null;
  /** False until the persisted session has been read, so the initial empty
   *  state never overwrites a real session on disk. */
  hydrated: boolean;

  openTab: (noteId: string, options?: { preview?: boolean }) => void;
  /** Opens (or activates) a linked-folder document tab. */
  openLocalTab: (tabId: string, options?: { preview?: boolean }) => void;
  setActiveLocal: (tabId: string | null) => void;
  pinTab: (noteId: string) => void;
  closeTab: (noteId: string) => void;
  closeOtherTabs: (noteId: string) => void;
  closeTabsToRight: (noteId: string) => void;
  closeAllTabs: () => void;
  /** Drops `fromId` at `index` measured against the tabs that stay in place. */
  moveTabToIndex: (fromId: string, index: number) => void;
  moveTab: (fromId: string, toId: string, position?: TabDropPosition) => void;
  markDirty: (noteId: string, dirty: boolean) => void;
  /** Drop built-in tabs (and dirty flags) whose note no longer exists. Local tabs stay. */
  pruneMissing: (validIds: Iterable<string>) => void;
  restoreTabs: (ids: string[], activeId: string | null, validIds: Iterable<string>) => void;
  /** Restores persisted linked-folder tabs after `restoreTabs`. */
  restoreLocalTabs: (ids: string[], activeId: string | null) => void;
  markHydrated: () => void;
}

const withoutId = (ids: string[], noteId: string) => ids.filter((id) => id !== noteId);

/** Activating the already-active note must not churn the note store. */
function activateIfNeeded(noteId: string) {
  const noteStore = useNoteStore.getState();
  if (noteStore.activeNoteId !== noteId) noteStore.setActiveNoteId(noteId);
}

export const useTabStore = create<TabState>((set, get) => ({
  tabs: [],
  dirtyIds: [],
  activeLocalId: null,
  hydrated: false,

  openTab: (noteId, options) => {
    const preview = options?.preview ?? false;
    const { tabs } = get();
    const existing = tabs.find((tab) => tab.id === noteId);

    if (existing) {
      // Re-opening an already open note activates it; asking for a pinned open
      // promotes an existing preview tab in place, keeping its position.
      if (!preview && existing.preview) {
        set({ tabs: tabs.map((tab) => (tab.id === noteId ? { ...tab, preview: false } : tab)) });
      }
    } else if (preview) {
      // A preview open reuses the preview slot instead of growing the strip.
      const previewIndex = tabs.findIndex((tab) => tab.preview);
      set({
        tabs: previewIndex >= 0
          ? tabs.map((tab, index) => (index === previewIndex ? { id: noteId, preview: true } : tab))
          : [...tabs, { id: noteId, preview: true }],
      });
    } else {
      set({ tabs: [...tabs, { id: noteId, preview: false }] });
    }

    set({ activeLocalId: null });
    activateIfNeeded(noteId);
  },

  openLocalTab: (tabId, options) => {
    const preview = options?.preview ?? false;
    const { tabs } = get();
    const existing = tabs.find((tab) => tab.id === tabId);
    if (existing) {
      if (!preview && existing.preview) {
        set({
          tabs: tabs.map((tab) =>
            tab.id === tabId ? { ...tab, preview: false, source: "local" } : tab,
          ),
        });
      }
    } else if (preview) {
      const previewIndex = tabs.findIndex((tab) => tab.preview);
      set({
        tabs: previewIndex >= 0
          ? tabs.map((tab, index) =>
            index === previewIndex ? { id: tabId, preview: true, source: "local" } : tab,
          )
          : [...tabs, { id: tabId, preview: true, source: "local" }],
      });
    } else {
      set({ tabs: [...tabs, { id: tabId, preview: false, source: "local" }] });
    }
    set({ activeLocalId: tabId });
  },

  setActiveLocal: (tabId) => {
    if (tabId === null) {
      set({ activeLocalId: null });
      return;
    }
    if (!get().tabs.some((tab) => tab.id === tabId)) return;
    set({ activeLocalId: tabId });
  },

  pinTab: (noteId) => {
    const { tabs } = get();
    const existing = tabs.find((tab) => tab.id === noteId);
    if (!existing) {
      set({ tabs: [...tabs, { id: noteId, preview: false }] });
    } else {
      set({
        tabs: tabs.map((tab) => (tab.id === noteId ? { ...tab, preview: false } : tab)),
      });
    }
    if (isLocalTab(existing)) {
      set({ activeLocalId: noteId });
      return;
    }
    set({ activeLocalId: null });
    activateIfNeeded(noteId);
  },

  closeTab: (noteId) => {
    const { tabs, dirtyIds, activeLocalId } = get();
    const index = tabs.findIndex((tab) => tab.id === noteId);
    if (index < 0) return;

    const closing = tabs[index];
    const closingLocal = isLocalTab(closing);
    const builtinActiveId = useNoteStore.getState().activeNoteId;
    const wasActive = closingLocal
      ? activeLocalId === noteId
      : activeLocalId === null && builtinActiveId === noteId;

    const nextTabs = tabs.filter((tab) => tab.id !== noteId);
    set({ tabs: nextTabs, dirtyIds: withoutId(dirtyIds, noteId) });

    if (!wasActive) return;
    // Closing the active tab falls through to its right neighbour, then left.
    const fallback = nextTabs[index] ?? nextTabs[index - 1] ?? null;
    if (isLocalTab(fallback)) {
      set({ activeLocalId: fallback!.id });
      if (!closingLocal) useNoteStore.getState().setActiveNoteId(null);
    } else if (fallback) {
      set({ activeLocalId: null });
      useNoteStore.getState().setActiveNoteId(fallback.id);
    } else {
      set({ activeLocalId: null });
      useNoteStore.getState().setActiveNoteId(null);
    }
  },

  closeOtherTabs: (noteId) => {
    const { tabs, dirtyIds } = get();
    const kept = tabs.find((tab) => tab.id === noteId);
    if (!kept) return;
    const nextTabs = tabs.filter((tab) => tab.id === noteId);
    if (nextTabs.length === tabs.length) return;
    set({ tabs: nextTabs, dirtyIds: dirtyIds.filter((id) => id === noteId) });

    if (isLocalTab(kept)) {
      set({ activeLocalId: noteId });
      if (useNoteStore.getState().activeNoteId) useNoteStore.getState().setActiveNoteId(null);
    } else {
      set({ activeLocalId: null });
      useNoteStore.getState().setActiveNoteId(noteId);
    }
  },

  closeTabsToRight: (noteId) => {
    const { tabs, dirtyIds, activeLocalId } = get();
    const index = tabs.findIndex((tab) => tab.id === noteId);
    if (index < 0 || index === tabs.length - 1) return;
    const nextTabs = tabs.slice(0, index + 1);
    const keptIds = new Set(nextTabs.map((tab) => tab.id));
    set({ tabs: nextTabs, dirtyIds: dirtyIds.filter((id) => keptIds.has(id)) });

    const target = nextTabs.find((tab) => tab.id === noteId)!;
    const builtinActiveId = useNoteStore.getState().activeNoteId;
    if (activeLocalId && !keptIds.has(activeLocalId)) {
      if (isLocalTab(target)) {
        set({ activeLocalId: noteId });
      } else {
        set({ activeLocalId: null });
        useNoteStore.getState().setActiveNoteId(noteId);
      }
    } else if (!activeLocalId && builtinActiveId && !keptIds.has(builtinActiveId)) {
      if (isLocalTab(target)) {
        set({ activeLocalId: noteId });
        useNoteStore.getState().setActiveNoteId(null);
      } else {
        useNoteStore.getState().setActiveNoteId(noteId);
      }
    }
  },

  closeAllTabs: () => {
    set({ tabs: [], dirtyIds: [], activeLocalId: null });
    useNoteStore.getState().setActiveNoteId(null);
  },

  moveTabToIndex: (fromId, index) => {
    const tabs = [...get().tabs];
    const fromIndex = tabs.findIndex((tab) => tab.id === fromId);
    if (fromIndex < 0) return;

    const [moved] = tabs.splice(fromIndex, 1);
    const target = Math.max(0, Math.min(index, tabs.length));
    if (target === fromIndex) return;
    tabs.splice(target, 0, moved);
    set({ tabs });
  },

  moveTab: (fromId, toId, position = "before") => {
    if (fromId === toId) return;
    const without = get().tabs.filter((tab) => tab.id !== fromId);
    const targetIndex = without.findIndex((tab) => tab.id === toId);
    if (targetIndex < 0) return;
    get().moveTabToIndex(fromId, targetIndex + (position === "after" ? 1 : 0));
  },

  markDirty: (noteId, dirty) => {
    const { dirtyIds, tabs } = get();
    const isDirty = dirtyIds.includes(noteId);
    // Editing a preview tab promotes it, matching the "any content change pins
    // the tab" rule so a half-typed note can never be replaced by a stray click.
    const needsPin = dirty && tabs.some((tab) => tab.id === noteId && tab.preview);
    if (dirty === isDirty && !needsPin) return;
    set({
      dirtyIds: dirty
        ? isDirty ? dirtyIds : [...dirtyIds, noteId]
        : withoutId(dirtyIds, noteId),
      tabs: needsPin
        ? tabs.map((tab) => (tab.id === noteId ? { ...tab, preview: false } : tab))
        : tabs,
    });
  },

  pruneMissing: (validIds) => {
    const valid = new Set(validIds);
    const { tabs, dirtyIds } = get();
    // Linked-folder tabs are not part of the built-in note index; their own
    // store marks a document missing when the file is gone.
    const removedIndex = tabs.findIndex((tab) => !isLocalTab(tab) && !valid.has(tab.id));
    if (removedIndex < 0) return;

    const builtinActiveId = useNoteStore.getState().activeNoteId;
    const nextTabs = tabs.filter((tab) => isLocalTab(tab) || valid.has(tab.id));
    const keptIds = new Set(nextTabs.map((tab) => tab.id));
    set({
      tabs: nextTabs,
      dirtyIds: dirtyIds.filter((id) => keptIds.has(id)),
    });

    // The deleted note may have been the active one; fall through to a
    // neighbour so the editor does not appear empty while tabs remain.
    if (builtinActiveId && !valid.has(builtinActiveId)) {
      const fallback = nextTabs[Math.min(removedIndex, nextTabs.length - 1)] ?? null;
      if (isLocalTab(fallback)) {
        set({ activeLocalId: fallback!.id });
        useNoteStore.getState().setActiveNoteId(null);
      } else if (fallback) {
        useNoteStore.getState().setActiveNoteId(fallback.id);
      }
    }
  },

  restoreTabs: (ids, activeId, validIds) => {
    const valid = new Set(validIds);
    const seen = new Set<string>();
    const tabs: NoteTab[] = [];
    for (const id of ids) {
      if (!valid.has(id) || seen.has(id)) continue;
      seen.add(id);
      tabs.push({ id, preview: false });
    }
    set({ tabs, hydrated: true, activeLocalId: null });

    const target = activeId && seen.has(activeId) ? activeId : tabs[0]?.id ?? null;
    useNoteStore.getState().setActiveNoteId(target);
  },

  restoreLocalTabs: (ids, activeId) => {
    const { tabs } = get();
    const seen = new Set<string>();
    const extra: NoteTab[] = [];
    for (const id of ids) {
      if (!id || seen.has(id) || tabs.some((tab) => tab.id === id)) continue;
      seen.add(id);
      extra.push({ id, preview: false, source: "local" });
    }
    const allIds = new Set([...tabs.map((tab) => tab.id), ...extra.map((tab) => tab.id)]);
    set({
      tabs: [...tabs, ...extra],
      activeLocalId: activeId && allIds.has(activeId) ? activeId : null,
    });
  },

  markHydrated: () => set({ hydrated: true }),
}));
