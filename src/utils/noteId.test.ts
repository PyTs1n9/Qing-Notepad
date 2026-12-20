import { describe, expect, it } from "vitest";
import { assertSafeNoteId, isSafeNoteId } from "@/utils/noteId";

describe("isSafeNoteId", () => {
  it("接受 UUID、短 id、下划线与连字符，长度 1–64", () => {
    expect(isSafeNoteId("450bd5ef-efbf-43c8-9c45-2e8a49b2d4ce")).toBe(true);
    expect(isSafeNoteId("a")).toBe(true);
    expect(isSafeNoteId("note_1-2")).toBe(true);
    expect(isSafeNoteId("A".repeat(64))).toBe(true);
  });

  it("拒绝空串、超长、路径分隔符、点段与空白", () => {
    for (const bad of [
      "",
      "A".repeat(65),
      "../secret",
      "a/b",
      "a\\b",
      ".",
      "..",
      "a b",
      "note\u0000",
      "笔记",
      "a.md",
      "a:b",
      "a#b",
    ]) {
      expect(isSafeNoteId(bad)).toBe(false);
    }
  });

  it("拒绝非字符串输入", () => {
    for (const bad of [null, undefined, 42, true, {}, [], ["abc"]]) {
      expect(isSafeNoteId(bad)).toBe(false);
    }
  });
});

describe("assertSafeNoteId", () => {
  it("合法 id 原样返回", () => {
    expect(assertSafeNoteId("note-1")).toBe("note-1");
  });

  it("非法 id 抛出带原值的错误（写/删路径不能静默 no-op）", () => {
    expect(() => assertSafeNoteId("../x")).toThrowError("Invalid note id: ../x");
    expect(() => assertSafeNoteId("")).toThrowError("Invalid note id: ");
  });
});
