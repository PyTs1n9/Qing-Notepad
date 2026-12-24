import { beforeEach, describe, expect, it } from "vitest";
import { useNoteStore } from "@/stores/noteStore";
import { useTabStore } from "@/stores/tabStore";

const reset = () => {
  useTabStore.setState({ tabs: [], dirtyIds: [], activeLocalId: null, hydrated: false });
  useNoteStore.setState({ notes: [], categories: [], activeNoteId: null });
};

describe("tabStore — linked-folder tabs", () => {
  beforeEach(reset);

  it("opens a local tab and makes it the active view without clearing the built-in active note", () => {
    useNoteStore.setState({ activeNoteId: "note-1" });
    useTabStore.getState().openTab("note-1");
    const key = "local:lf-1:a.md";
    useTabStore.getState().openLocalTab(key);

    expect(useTabStore.getState().tabs).toEqual([
      { id: "note-1", preview: false },
      { id: key, preview: false, source: "local" },
    ]);
    expect(useTabStore.getState().activeLocalId).toBe(key);
    expect(useNoteStore.getState().activeNoteId).toBe("note-1");
  });

  it("switching back to a built-in tab clears the local active id", () => {
    useTabStore.getState().openTab("note-1");
    useTabStore.getState().openLocalTab("local:lf-1:a.md");
    useTabStore.getState().setActiveLocal(null);

    expect(useTabStore.getState().activeLocalId).toBeNull();
  });

  it("pruneMissing never drops local tabs", () => {
    useTabStore.getState().restoreTabs(["note-1"], "note-1", ["note-1"]);
    useTabStore.getState().restoreLocalTabs(["local:lf-1:a.md"], null);

    useTabStore.getState().pruneMissing(["note-2"]);

    const ids = useTabStore.getState().tabs.map((tab) => tab.id);
    expect(ids).toEqual(["local:lf-1:a.md"]);
    // The deleted built-in note was active; the local tab takes over.
    expect(useTabStore.getState().activeLocalId).toBe("local:lf-1:a.md");
  });

  it("closing the active local tab falls back to the neighbouring built-in tab", () => {
    useTabStore.getState().openTab("note-1");
    useTabStore.getState().openLocalTab("local:lf-1:a.md");
    useTabStore.getState().closeTab("local:lf-1:a.md");

    expect(useTabStore.getState().activeLocalId).toBeNull();
    expect(useNoteStore.getState().activeNoteId).toBe("note-1");
  });

  it("restores local tabs and honours the persisted active local tab", () => {
    useTabStore.getState().restoreTabs(["note-1"], "note-1", ["note-1"]);
    useTabStore.getState().restoreLocalTabs(["local:lf-1:a.md"], "local:lf-1:a.md");

    expect(useTabStore.getState().tabs).toHaveLength(2);
    expect(useTabStore.getState().activeLocalId).toBe("local:lf-1:a.md");
  });

  it("closeAllTabs clears local tabs and the active local id", () => {
    useTabStore.getState().openLocalTab("local:lf-1:a.md");
    useTabStore.getState().closeAllTabs();
    expect(useTabStore.getState().tabs).toHaveLength(0);
    expect(useTabStore.getState().activeLocalId).toBeNull();
  });
});
