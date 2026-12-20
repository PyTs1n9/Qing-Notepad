import { describe, expect, it } from "vitest";
import type { Note, NoteCategory } from "@/types";
import { UNCATEGORIZED_CATEGORY_ID } from "@/stores/noteStore";
import {
  TREE_INDENT_MIN_STEP,
  TREE_INDENT_STEPS,
  buildNoteTree,
  collectExplorerFolderIds,
  collectFolderIds,
  flattenNoteTree,
  getTreeIndent,
  isFolderExpanded,
  type NoteTreeFolder,
  type TreeRow,
} from "./noteTreeModel";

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

const NO_FILTER = { searchQuery: "", filterTag: null };

function hierarchy() {
  const categories = [
    category("work", { name: "Work", order: 1 }),
    category("archive", { name: "Archive", order: 0 }),
    category("child", { name: "Child", parentId: "work", order: 0 }),
    category("empty", { name: "Empty", order: 2 }),
  ];
  const notes = [
    note("n1", { title: "alpha task", categoryId: "work", order: 2 }),
    note("n2", { title: "beta", categoryId: "work", order: 1, pinned: true }),
    note("n3", { title: "gamma", content: "deep body", categoryId: "child" }),
    note("n4", { title: "delta", content: "has alpha inside", categoryId: "archive" }),
    note("n5", { title: "epsilon", content: "nothing", categoryId: "empty" }),
    note("n6", { title: "alpha loose" }),
  ];
  return { categories, notes };
}

const folder = (folders: NoteTreeFolder[], id: string): NoteTreeFolder | undefined =>
  folders.find((item) => item.id === id);
const rowIds = (rows: TreeRow[]): string[] =>
  rows.map((row) => (row.kind === "folder" ? `folder:${row.folder.id}` : `note:${row.note.id}`));

describe("getTreeIndent", () => {
  it("按 TREE_INDENT_STEPS 阶梯累加，超出后按最小步长", () => {
    expect([...TREE_INDENT_STEPS]).toEqual([14, 10, 7]);
    expect(getTreeIndent(0)).toBe(0);
    expect(getTreeIndent(1)).toBe(14);
    expect(getTreeIndent(2)).toBe(24);
    expect(getTreeIndent(3)).toBe(31);
    expect(getTreeIndent(6)).toBe(31 + 3 * TREE_INDENT_MIN_STEP);
  });
});

describe("buildNoteTree — 结构与排序", () => {
  const { categories, notes } = hierarchy();
  const tree = buildNoteTree(notes, categories, NO_FILTER, "未分类");

  it("根文件夹按 order 升序，未分类虚拟文件夹排末尾", () => {
    expect(tree.map((item) => item.id)).toEqual(["archive", "work", "empty", UNCATEGORIZED_CATEGORY_ID]);
    const uncategorized = tree[tree.length - 1];
    expect(uncategorized.virtual).toBe(true);
    expect(uncategorized.name).toBe("未分类");
    expect(uncategorized.parentId).toBeNull();
  });

  it("子文件夹挂在 parentId 下，笔记按置顶优先 + order 排序", () => {
    const work = folder(tree, "work")!;
    expect(work.folders.map((item) => item.id)).toEqual(["child"]);
    expect(work.folders[0].parentId).toBe("work");
    expect(work.notes.map((item) => item.id)).toEqual(["n2", "n1"]);
  });

  it("descendantNoteCount 递归统计", () => {
    expect(folder(tree, "work")!.descendantNoteCount).toBe(3);
    expect(folder(folder(tree, "work")!.folders, "child")!.descendantNoteCount).toBe(1);
    expect(folder(tree, "archive")!.descendantNoteCount).toBe(1);
  });

  it("缺失 categoryId 的笔记落入未分类", () => {
    const orphanTree = buildNoteTree(
      [note("o1", { categoryId: "gone" }), note("o2")],
      [category("real")],
      NO_FILTER,
      "未分类",
    );
    const uncategorized = orphanTree[orphanTree.length - 1];
    expect(uncategorized.id).toBe(UNCATEGORIZED_CATEGORY_ID);
    expect(uncategorized.notes.map((item) => item.id)).toEqual(["o1", "o2"]);
  });

  it("parentId 悬空的文件夹回到根，循环父链不可达的文件夹被丢弃", () => {
    const danglingTree = buildNoteTree(
      [],
      [
        category("dangling", { parentId: "ghost" }),
        category("loopA", { parentId: "loopB" }),
        category("loopB", { parentId: "loopA" }),
        category("normal"),
      ],
      NO_FILTER,
      "未分类",
    );
    expect(danglingTree.map((item) => item.id)).toEqual(["dangling", "normal", UNCATEGORIZED_CATEGORY_ID]);

    const loopTree = buildNoteTree(
      [],
      [
        category("loopA", { parentId: "loopB" }),
        category("loopB", { parentId: "loopA" }),
        category("normal"),
      ],
      NO_FILTER,
      "未分类",
    );
    const ids = collectFolderIds(loopTree);
    expect(ids).toContain("normal");
    expect(ids).not.toContain("loopA");
    expect(ids).not.toContain("loopB");
  });
});

describe("buildNoteTree — 过滤", () => {
  const { categories, notes } = hierarchy();

  it("标题或正文命中（大小写不敏感），无命中的文件夹隐藏", () => {
    const filtered = buildNoteTree(notes, categories, { searchQuery: "ALPHA", filterTag: null }, "未分类");
    expect(filtered.map((item) => item.id)).toEqual(["archive", "work", UNCATEGORIZED_CATEGORY_ID]);
    expect(folder(filtered, "work")!.notes.map((item) => item.id)).toEqual(["n1"]);
    expect(folder(filtered, "work")!.folders).toEqual([]);
    expect(folder(filtered, "archive")!.notes.map((item) => item.id)).toEqual(["n4"]);
    const uncategorized = filtered[filtered.length - 1];
    expect(uncategorized.notes.map((item) => item.id)).toEqual(["n6"]);
  });

  it("文件夹名命中时整棵子树保留（包含不匹配的笔记）", () => {
    const filtered = buildNoteTree(notes, categories, { searchQuery: "archive", filterTag: null }, "未分类");
    expect(filtered.map((item) => item.id)).toEqual(["archive"]);
    expect(folder(filtered, "archive")!.matchedByName).toBe(true);
    expect(folder(filtered, "archive")!.notes.map((item) => item.id)).toEqual(["n4"]);
  });

  it("标签过滤只保留含该标签的笔记", () => {
    const tagged = [
      note("t1", { title: "a", tags: ["x"], categoryId: "work" }),
      note("t2", { title: "b", tags: ["y"], categoryId: "work" }),
      note("t3", { title: "c", tags: ["x"] }),
    ];
    const filtered = buildNoteTree(tagged, categories, { searchQuery: "", filterTag: "x" }, "未分类");
    expect(folder(filtered, "work")!.notes.map((item) => item.id)).toEqual(["t1"]);
    const uncategorized = filtered[filtered.length - 1];
    expect(uncategorized.notes.map((item) => item.id)).toEqual(["t3"]);
  });

  it("无过滤条件时所有文件夹（含空文件夹）都在树上", () => {
    const tree = buildNoteTree([], categories, NO_FILTER, "未分类");
    expect(tree.map((item) => item.id)).toEqual(["archive", "work", "empty", UNCATEGORIZED_CATEGORY_ID]);
    expect(folder(tree, "empty")!.notes).toEqual([]);
  });
});

describe("flattenNoteTree", () => {
  const { categories, notes } = hierarchy();
  const tree = buildNoteTree(notes, categories, NO_FILTER, "未分类");

  it("展开时行序为 文件夹 → 子文件夹 → 子笔记 → 本层笔记", () => {
    const rows = flattenNoteTree(tree, () => true);
    expect(rowIds(rows)).toEqual([
      "folder:archive",
      "note:n4",
      "folder:work",
      "folder:child",
      "note:n3",
      "note:n2",
      "note:n1",
      "folder:empty",
      "note:n5",
      `folder:${UNCATEGORIZED_CATEGORY_ID}`,
      "note:n6",
    ]);
    expect(rows.map((row) => row.depth)).toEqual([0, 1, 0, 1, 2, 1, 1, 0, 1, 0, 1]);
  });

  it("行属性：文件夹带 noteCount/folderCount/expanded，笔记带所在 folderId", () => {
    const rows = flattenNoteTree(tree, () => true);
    const workRow = rows.find((row) => row.kind === "folder" && row.folder.id === "work")!;
    expect(workRow.kind === "folder" && workRow.noteCount === 3 && workRow.folderCount === 1 && workRow.expanded === true).toBe(true);
    const n3Row = rows.find((row) => row.kind === "note" && row.note.id === "n3")!;
    expect(n3Row.kind === "note" && n3Row.folderId === "child" && n3Row.depth === 2).toBe(true);
    const n6Row = rows.find((row) => row.kind === "note" && row.note.id === "n6")!;
    expect(n6Row.kind === "note" && n6Row.folderId === null).toBe(true);
  });

  it("折叠的文件夹只保留自身行，不产生子行", () => {
    const rows = flattenNoteTree(tree, (id) => id !== "work");
    expect(rowIds(rows)).toEqual([
      "folder:archive",
      "note:n4",
      "folder:work",
      "folder:empty",
      "note:n5",
      `folder:${UNCATEGORIZED_CATEGORY_ID}`,
      "note:n6",
    ]);
    const workRow = rows.find((row) => row.kind === "folder" && row.folder.id === "work")!;
    expect(workRow.kind === "folder" && workRow.expanded === false).toBe(true);
  });
});

describe("文件夹辅助函数", () => {
  it("collectFolderIds 深度优先收集", () => {
    const { categories, notes } = hierarchy();
    const tree = buildNoteTree(notes, categories, NO_FILTER, "未分类");
    const ids = collectFolderIds(tree);
    expect(ids).toContain("archive");
    expect(ids).toContain("work");
    expect(ids).toContain("child");
    expect(ids.indexOf("work")).toBeLessThan(ids.indexOf("child"));
  });

  it("collectExplorerFolderIds 含真实文件夹与未分类，不受过滤影响", () => {
    const categories = [category("a"), category("b")];
    expect(collectExplorerFolderIds(categories)).toEqual(["a", "b", UNCATEGORIZED_CATEGORY_ID]);
  });

  it("isFolderExpanded：null 视为全部展开，否则看列表", () => {
    expect(isFolderExpanded(null, "any")).toBe(true);
    expect(isFolderExpanded(["a"], "a")).toBe(true);
    expect(isFolderExpanded(["a"], "b")).toBe(false);
    expect(isFolderExpanded([], "a")).toBe(false);
  });
});
