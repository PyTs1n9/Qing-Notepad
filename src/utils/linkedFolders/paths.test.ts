import { describe, expect, it } from "vitest";
import {
  folderNameFromPath,
  isNoteFileName,
  joinRelPath,
  localDocKey,
  normalizeEol,
  normalizeRelPath,
  parentRelDir,
  parseLocalKey,
  titleOfRelPath,
} from "@/utils/linkedFolders/paths";

describe("linked folder document keys", () => {
  it("builds and parses local keys", () => {
    const key = localDocKey("lf-0123456789abcdef", "notes\\daily/a.md");
    expect(key).toBe("local:lf-0123456789abcdef:notes/daily/a.md");
    expect(parseLocalKey(key)).toEqual({
      folderId: "lf-0123456789abcdef",
      relPath: "notes/daily/a.md",
    });
  });

  it("rejects non-local and malformed keys", () => {
    expect(parseLocalKey("note-123")).toBeNull();
    expect(parseLocalKey("local:missing-separator")).toBeNull();
    expect(parseLocalKey("local::")).toBeNull();
  });
});

describe("linked folder path helpers", () => {
  it("normalises relative paths and derives titles", () => {
    expect(normalizeRelPath("\\a\\b\\")).toBe("a/b");
    expect(titleOfRelPath("a/b.md")).toBe("b.md");
    expect(titleOfRelPath("")).toBe("untitled");
    expect(parentRelDir("a/b/c.md")).toBe("a/b");
    expect(parentRelDir("c.md")).toBe("");
    expect(joinRelPath("a/b", "c.md")).toBe("a/b/c.md");
    expect(joinRelPath("", "c.md")).toBe("c.md");
  });

  it("recognises note extensions case-insensitively", () => {
    expect(isNoteFileName("a.md")).toBe(true);
    expect(isNoteFileName("A.MD")).toBe(true);
    expect(isNoteFileName("b.markdown")).toBe(true);
    expect(isNoteFileName("c.txt")).toBe(true);
    expect(isNoteFileName("d.json")).toBe(false);
    expect(isNoteFileName("md")).toBe(false);
  });

  it("normalises line endings for dirty comparison", () => {
    expect(normalizeEol("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
  });

  it("derives folder names from Windows and POSIX paths", () => {
    expect(folderNameFromPath("D:\\Notes\\Project\\")).toBe("Project");
    expect(folderNameFromPath("/home/user/notes")).toBe("notes");
  });
});
