import { beforeEach, describe, expect, it } from "vitest";
import type { Note, NoteCategory } from "@/types";
import { UNCATEGORIZED_CATEGORY_ID, useNoteStore } from "@/stores/noteStore";

const note = (id: string, extra: Partial<Note> = {}): Note => ({
  id,
  title: id,
  content: "",
  tags: [],
  categoryId: null,
  pinned: false,
  order: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...extra,
});

const category = (id: string, extra: Partial<NoteCategory> = {}): NoteCategory => ({
  id,
  name: id,
  order: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  parentId: null,
  pinned: false,
  ...extra,
});

const reset = () =>
  useNoteStore.setState({
    notes: [],
    categories: [],
    activeNoteId: null,
    searchQuery: "",
    filterTag: null,
    activeCategoryId: null,
  });

describe("noteStore — 笔记只保留元数据（正文不进入响应式状态）", () => {
  beforeEach(reset);

  it("addNote 丢弃传入的 content，元数据原样入库", () => {
    useNoteStore.getState().addNote(note("n1", { title: "标题", content: "正文不应进入 store", tags: ["a"], categoryId: "c1" }));
    const stored = useNoteStore.getState().notes[0];
    expect(stored.content).toBe("");
    expect(stored.title).toBe("标题");
    expect(stored.tags).toEqual(["a"]);
    expect(stored.categoryId).toBe("c1");
    expect(useNoteStore.getState().activeNoteId).toBe("n1");
  });

  it("updateNote 忽略 content 键，但元数据更新与 updatedAt 触达不受影响", () => {
    useNoteStore.getState().addNote(note("n1", { categoryId: "c1" }));
    const before = useNoteStore.getState().notes[0];

    useNoteStore.getState().updateNote("n1", { content: "被忽略的正文", title: "新标题" });
    const updated = useNoteStore.getState().notes[0];
    expect(updated.content).toBe("");
    expect(updated.title).toBe("新标题");
    expect(updated.updatedAt).not.toBe(before.updatedAt);

    // Content-only write: nothing but the stamp moves, and the body never enters.
    const stamped = updated.updatedAt;
    useNoteStore.getState().updateNote("n1", { content: "仍然被忽略" });
    const afterStamp = useNoteStore.getState().notes[0];
    expect(afterStamp.content).toBe("");
    expect(afterStamp.title).toBe("新标题");
    expect(afterStamp.updatedAt).not.toBe(stamped);

    // touchUpdatedAt:false preserves the stamp (reopening is not an edit).
    const frozen = afterStamp.updatedAt;
    useNoteStore.getState().updateNote("n1", { title: "仅标题" }, { touchUpdatedAt: false });
    expect(useNoteStore.getState().notes[0].updatedAt).toBe(frozen);
  });

  it("内容写入不改变笔记分组/顺序（只把 updatedAt 推进）", () => {
    useNoteStore.getState().loadNotes(
      [
        note("n1", { categoryId: "c1", order: 2 }),
        note("n2", { categoryId: "c1", order: 5 }),
      ],
      [category("c1")],
    );
    const ordersBefore = useNoteStore.getState().notes.map((item) => `${item.id}:${item.order}`);
    useNoteStore.getState().updateNote("n1", { content: "x" });
    const notes = useNoteStore.getState().notes;
    expect(notes.map((item) => `${item.id}:${item.order}`)).toEqual(ordersBefore);
    expect(notes.every((item) => item.content === "" && item.categoryId === "c1")).toBe(true);
  });

  it("loadNotes 剥离正文，保留元数据并规范化", () => {
    useNoteStore.getState().loadNotes(
      [
        note("n1", { content: "disk body", categoryId: UNCATEGORIZED_CATEGORY_ID }),
        note("n2", { content: "another body", categoryId: "c1" }),
      ],
      [category("c1")],
    );
    const { notes, categories } = useNoteStore.getState();
    expect(notes.every((item) => item.content === "")).toBe(true);
    expect(notes.find((item) => item.id === "n1")!.categoryId).toBeNull();
    expect(notes.find((item) => item.id === "n2")!.categoryId).toBe("c1");
    expect(categories.map((item) => item.id)).toEqual(["c1"]);
  });

  it("restoreNote 剥离正文", () => {
    useNoteStore.getState().restoreNote(note("n1", { content: "from trash", title: "恢复" }));
    const restored = useNoteStore.getState().notes[0];
    expect(restored.content).toBe("");
    expect(restored.title).toBe("恢复");
    expect(useNoteStore.getState().activeNoteId).toBe("n1");
  });

  it("getFilteredNotes 只按元数据匹配（标题/标签/分类）", () => {
    useNoteStore.getState().loadNotes(
      [
        note("n1", { title: "alpha 标题", tags: ["x"], categoryId: "c1" }),
        note("n2", { title: "beta", tags: ["y"], categoryId: "c1" }),
        note("n3", { title: "gamma", tags: ["x"], categoryId: null }),
      ],
      [category("c1")],
    );
    const store = useNoteStore.getState();
    store.setSearchQuery("alpha");
    expect(useNoteStore.getState().getFilteredNotes().map((item) => item.id)).toEqual(["n1"]);

    store.setSearchQuery("beta");
    store.setFilterTag("x");
    expect(useNoteStore.getState().getFilteredNotes()).toEqual([]);

    store.setSearchQuery("");
    store.setFilterTag(null);
    store.setActiveCategoryId("c1");
    expect(useNoteStore.getState().getFilteredNotes().map((item) => item.id).sort()).toEqual(["n1", "n2"]);
  });
});
