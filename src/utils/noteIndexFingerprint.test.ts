import { describe, expect, it } from "vitest";
import {
  noteIndexFingerprint,
  type IndexedCategoryMetadata,
  type IndexedNoteMetadata,
} from "@/utils/noteIndexFingerprint";

const note = (extra: Partial<IndexedNoteMetadata> = {}): IndexedNoteMetadata => ({
  id: "n1",
  title: "Title",
  tags: [],
  categoryId: null,
  sourcePath: null,
  pinned: false,
  order: 0,
  ...extra,
});

const category = (extra: Partial<IndexedCategoryMetadata> = {}): IndexedCategoryMetadata => ({
  id: "c1",
  name: "Folder",
  order: 0,
  parentId: null,
  pinned: false,
  ...extra,
});

const fp = (notes: IndexedNoteMetadata[], categories: IndexedCategoryMetadata[] = []): string =>
  noteIndexFingerprint(notes, categories);

describe("noteIndexFingerprint", () => {
  it("相同输入稳定同值，空列表也是确定值", () => {
    expect(fp([note()], [category()])).toBe(fp([note()], [category()]));
    expect(fp([], [])).toBe(fp([], []));
    expect(typeof fp([], [])).toBe("string");
  });

  it("笔记元数据每个字段变化都改变指纹", () => {
    const base = fp([note()]);
    const variants: Partial<IndexedNoteMetadata>[] = [
      { id: "n2" },
      { title: "Title2" },
      { tags: ["a"] },
      { categoryId: "c1" },
      { sourcePath: "C:/notes/a.md" },
      { pinned: true },
      { order: 1 },
    ];
    for (const variant of variants) {
      expect(fp([note(variant)])).not.toBe(base);
    }
  });

  it("文件夹元数据每个字段变化都改变指纹", () => {
    const base = fp([], [category()]);
    const variants: Partial<IndexedCategoryMetadata>[] = [
      { id: "c2" },
      { name: "Folder2" },
      { order: 1 },
      { parentId: "c2" },
      { pinned: true },
    ];
    for (const variant of variants) {
      expect(fp([], [category(variant)])).not.toBe(base);
    }
  });

  it("默认值归一：null 与 undefined 等价，pinned 缺省等价 false", () => {
    const explicit = fp([note()]);
    const omitted = fp([
      { id: "n1", title: "Title", tags: [], order: 0 },
    ]);
    expect(omitted).toBe(explicit);
    expect(fp([], [{ id: "c1", name: "Folder", order: 0 }])).toBe(fp([], [category()]));
  });

  it("updatedAt 与正文不入指纹：仅这些字段变化时指纹不变（每键不触发索引写）", () => {
    const typed = {
      ...note(),
      updatedAt: "2026-12-31T23:59:59.000Z",
      content: "typed body",
    } as IndexedNoteMetadata;
    expect(fp([typed])).toBe(fp([note()]));
  });

  it("笔记与文件夹分区隔离：同为 ids 的笔记/文件夹变动互不混淆", () => {
    expect(fp([note()], [category()])).not.toBe(fp([note()], [category({ name: "Other" })]));
    expect(fp([note()], [])).not.toBe(fp([], [category({ id: "n1", name: "Title" })]));
  });

  it("标签顺序参与指纹（数组顺序即存储顺序）", () => {
    expect(fp([note({ tags: ["a", "b"] })])).not.toBe(fp([note({ tags: ["b", "a"] })]));
    expect(fp([note({ tags: ["a", "b"] })])).toBe(fp([note({ tags: ["a", "b"] })]));
  });
});
