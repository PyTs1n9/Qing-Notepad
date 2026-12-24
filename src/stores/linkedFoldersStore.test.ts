import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkedFoldersState } from "@/types/linkedFolders";

vi.mock("@/stores/toastStore", () => ({ toast: vi.fn() }));

const client = vi.hoisted(() => ({
  listLinkedFolders: vi.fn(),
  addLinkedFolder: vi.fn(),
  removeLinkedFolder: vi.fn(),
  setLinkedCurrent: vi.fn(),
  setLinkedReadOnly: vi.fn(),
  pickLinkedFolder: vi.fn(),
  LinkedFoldersError: class LinkedFoldersError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));

vi.mock("@/utils/linkedFolders/client", () => client);

import { useLinkedFoldersStore } from "@/stores/linkedFoldersStore";
import { toast } from "@/stores/toastStore";

const builtin: LinkedFoldersState = { current: "builtin", folders: [] };
const withFolder: LinkedFoldersState = {
  current: "builtin",
  folders: [
    {
      id: "lf-0000000000000001",
      path: "D:\\Notes",
      name: "Notes",
      addedAt: 1,
      readOnly: false,
      exists: true,
    },
  ],
};

describe("linkedFoldersStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLinkedFoldersStore.setState({
      folders: [],
      current: "builtin",
      loaded: false,
      loading: false,
      error: null,
    });
  });

  it("keeps the current view when a folder is added (import appends, never switches)", async () => {
    client.addLinkedFolder.mockResolvedValue({ ...withFolder, current: "builtin" });
    useLinkedFoldersStore.setState({ folders: [], current: "builtin", loaded: true });

    const added = await useLinkedFoldersStore.getState().addFolder("D:\\Notes");

    expect(client.addLinkedFolder).toHaveBeenCalledWith("D:\\Notes");
    expect(added?.id).toBe("lf-0000000000000001");
    const state = useLinkedFoldersStore.getState();
    expect(state.folders).toHaveLength(1);
    expect(state.current).toBe("builtin");
  });

  it("does not call the picker when a path is supplied", async () => {
    client.addLinkedFolder.mockResolvedValue(withFolder);
    await useLinkedFoldersStore.getState().addFolder("D:\\Notes");
    expect(client.pickLinkedFolder).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/已添加文件夹|Added folder/), "success");
  });

  it("toasts that the folder is already listed instead of duplicating it", async () => {
    useLinkedFoldersStore.setState({ folders: withFolder.folders, current: "builtin", loaded: true });
    client.addLinkedFolder.mockResolvedValue(withFolder);

    const added = await useLinkedFoldersStore.getState().addFolder("D:\\Notes");

    expect(added?.id).toBe("lf-0000000000000001");
    expect(useLinkedFoldersStore.getState().folders).toHaveLength(1);
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/已在列表中|already in the list/i), "info");
  });

  it("returns null when the picker is cancelled", async () => {
    client.pickLinkedFolder.mockResolvedValue(null);
    const added = await useLinkedFoldersStore.getState().addFolder();
    expect(added).toBeNull();
    expect(client.addLinkedFolder).not.toHaveBeenCalled();
  });

  it("falls back to builtin when the current folder is removed", async () => {
    useLinkedFoldersStore.setState({ folders: withFolder.folders, current: "lf-0000000000000001" });
    client.removeLinkedFolder.mockResolvedValue(builtin);

    const ok = await useLinkedFoldersStore.getState().removeFolder("lf-0000000000000001");

    expect(ok).toBe(true);
    expect(useLinkedFoldersStore.getState().folders).toHaveLength(0);
    expect(useLinkedFoldersStore.getState().current).toBe("builtin");
  });

  it("rolls back the optimistic current change when the backend rejects it", async () => {
    client.setLinkedCurrent.mockRejectedValue(new Error("folder missing"));
    await useLinkedFoldersStore.getState().setCurrent("lf-missing");
    expect(useLinkedFoldersStore.getState().current).toBe("builtin");
  });

  it("shows a registry error instead of an empty list", async () => {
    client.listLinkedFolders.mockRejectedValue(
      new client.LinkedFoldersError("LINKED_STATE_CORRUPT", "清单损坏"),
    );
    await useLinkedFoldersStore.getState().load();
    const state = useLinkedFoldersStore.getState();
    expect(state.loaded).toBe(true);
    expect(state.error).toBe("清单损坏");
  });
});
