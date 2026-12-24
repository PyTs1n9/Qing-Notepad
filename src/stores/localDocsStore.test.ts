import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TextDoc } from "@/types/linkedFolders";

const client = vi.hoisted(() => ({
  LINKED_ERROR_CODES: {
    conflict: "LINKED_CONFLICT",
    readOnly: "LINKED_READ_ONLY",
    mixedEol: "LINKED_MIXED_EOL",
    notFound: "LINKED_NOT_FOUND",
    offline: "LINKED_OFFLINE",
    tooLarge: "LINKED_TOO_LARGE",
    binary: "LINKED_BINARY",
    encoding: "LINKED_UNSUPPORTED_ENCODING",
    invalidPath: "LINKED_INVALID_PATH",
    reservedPath: "LINKED_RESERVED_PATH",
    stateCorrupt: "LINKED_STATE_CORRUPT",
  },
  LinkedFoldersError: class LinkedFoldersError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
  readLinkedDoc: vi.fn(),
  writeLinkedDoc: vi.fn(),
}));

vi.mock("@/utils/linkedFolders/client", () => client);

import { isDocDirty, useLocalDocsStore } from "@/stores/localDocsStore";
import { useTabStore } from "@/stores/tabStore";

const folderId = "lf-0000000000000001";
const key = `local:${folderId}:note.md`;

const doc = (content: string, revision = "rev-1"): TextDoc => ({
  content,
  encoding: "utf-8",
  eol: "lf",
  mixedEol: false,
  revision,
  size: content.length,
  modifiedMs: 1,
});

describe("localDocsStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocalDocsStore.setState({ docs: {} });
    useTabStore.setState({ tabs: [], dirtyIds: [], activeLocalId: null, hydrated: true });
  });

  it("opens a document into a local tab and loads its content", async () => {
    client.readLinkedDoc.mockResolvedValue(doc("hello"));
    await useLocalDocsStore.getState().openDoc(folderId, "note.md");

    const state = useLocalDocsStore.getState().docs[key];
    expect(state.status).toBe("ready");
    expect(state.content).toBe("hello");
    expect(isDocDirty(state)).toBe(false);
    expect(useTabStore.getState().tabs).toEqual([
      { id: key, preview: false, source: "local" },
    ]);
    expect(useTabStore.getState().activeLocalId).toBe(key);
  });

  it("marks a missing file instead of throwing", async () => {
    client.readLinkedDoc.mockRejectedValue(
      new client.LinkedFoldersError("LINKED_NOT_FOUND", "gone"),
    );
    await useLocalDocsStore.getState().openDoc(folderId, "note.md");
    const state = useLocalDocsStore.getState().docs[key];
    expect(state.status).toBe("missing");
  });

  it("tracks dirty state and saves with the opened revision", async () => {
    client.readLinkedDoc.mockResolvedValue(doc("hello"));
    client.writeLinkedDoc.mockResolvedValue(doc("hello world", "rev-2"));
    await useLocalDocsStore.getState().openDoc(folderId, "note.md");

    useLocalDocsStore.getState().updateContent(key, "hello world");
    expect(isDocDirty(useLocalDocsStore.getState().docs[key])).toBe(true);
    expect(useTabStore.getState().dirtyIds).toContain(key);

    const ok = await useLocalDocsStore.getState().saveDoc(key);
    expect(ok).toBe(true);
    expect(client.writeLinkedDoc).toHaveBeenCalledWith(folderId, "note.md", "hello world", "rev-1");
    const state = useLocalDocsStore.getState().docs[key];
    expect(state.revision).toBe("rev-2");
    expect(isDocDirty(state)).toBe(false);
    expect(useTabStore.getState().dirtyIds).not.toContain(key);
  });

  it("ignores EOL differences when deciding what is dirty", async () => {
    client.readLinkedDoc.mockResolvedValue({
      ...doc("a\r\nb\r\n"),
      eol: "crlf",
    });
    await useLocalDocsStore.getState().openDoc(folderId, "note.md");
    useLocalDocsStore.getState().updateContent(key, "a\nb\n");
    expect(isDocDirty(useLocalDocsStore.getState().docs[key])).toBe(false);
  });

  it("keeps the local buffer and exposes the disk version on conflict", async () => {
    client.readLinkedDoc.mockResolvedValue(doc("hello"));
    await useLocalDocsStore.getState().openDoc(folderId, "note.md");
    useLocalDocsStore.getState().updateContent(key, "local edit");
    client.writeLinkedDoc.mockRejectedValueOnce(
      new client.LinkedFoldersError("LINKED_CONFLICT", "changed elsewhere"),
    );
    client.readLinkedDoc.mockResolvedValue(doc("disk version", "rev-9"));

    const ok = await useLocalDocsStore.getState().saveDoc(key);
    expect(ok).toBe(false);
    let state = useLocalDocsStore.getState().docs[key];
    expect(state.content).toBe("local edit");
    expect(state.conflict?.content).toBe("disk version");
    expect(state.conflict?.revision).toBe("rev-9");

    // Auto-save stays paused while the conflict is unresolved.
    client.writeLinkedDoc.mockClear();
    expect(await useLocalDocsStore.getState().saveDoc(key)).toBe(false);
    expect(client.writeLinkedDoc).not.toHaveBeenCalled();

    await useLocalDocsStore.getState().resolveConflict(key, "reload");
    state = useLocalDocsStore.getState().docs[key];
    expect(state.content).toBe("disk version");
    expect(state.conflict).toBeNull();
    expect(isDocDirty(state)).toBe(false);
  });

  it("overwrites with the conflict revision when asked", async () => {
    client.readLinkedDoc.mockResolvedValue(doc("hello"));
    await useLocalDocsStore.getState().openDoc(folderId, "note.md");
    useLocalDocsStore.getState().updateContent(key, "local edit");
    client.writeLinkedDoc.mockRejectedValueOnce(
      new client.LinkedFoldersError("LINKED_CONFLICT", "changed elsewhere"),
    );
    client.readLinkedDoc.mockResolvedValue(doc("disk version", "rev-9"));
    await useLocalDocsStore.getState().saveDoc(key);

    client.writeLinkedDoc.mockResolvedValue(doc("local edit", "rev-10"));
    await useLocalDocsStore.getState().resolveConflict(key, "overwrite");
    expect(client.writeLinkedDoc).toHaveBeenLastCalledWith(folderId, "note.md", "local edit", "rev-9");
    const state = useLocalDocsStore.getState().docs[key];
    expect(state.conflict).toBeNull();
    expect(state.revision).toBe("rev-10");
    expect(isDocDirty(state)).toBe(false);
  });

  it("refuses to save a read-only folder", async () => {
    client.readLinkedDoc.mockResolvedValue(doc("hello"));
    await useLocalDocsStore.getState().openDoc(folderId, "note.md", { readOnly: true });
    useLocalDocsStore.getState().updateContent(key, "edit");
    expect(await useLocalDocsStore.getState().saveDoc(key)).toBe(false);
    expect(client.writeLinkedDoc).not.toHaveBeenCalled();
  });

  it("flushAll saves every dirty, writable document", async () => {
    client.readLinkedDoc.mockResolvedValue(doc("a"));
    client.writeLinkedDoc.mockResolvedValue(doc("a2", "rev-2"));
    await useLocalDocsStore.getState().openDoc(folderId, "note.md");
    useLocalDocsStore.getState().updateContent(key, "a2");
    await useLocalDocsStore.getState().flushAll();
    expect(client.writeLinkedDoc).toHaveBeenCalledTimes(1);
    expect(isDocDirty(useLocalDocsStore.getState().docs[key])).toBe(false);
  });

  it("closes the tab when the document is closed", async () => {
    client.readLinkedDoc.mockResolvedValue(doc("hello"));
    await useLocalDocsStore.getState().openDoc(folderId, "note.md");
    useLocalDocsStore.getState().closeDoc(key);
    expect(useLocalDocsStore.getState().docs[key]).toBeUndefined();
    expect(useTabStore.getState().tabs).toHaveLength(0);
  });
});
