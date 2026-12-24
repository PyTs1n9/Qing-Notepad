import { useEffect, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderCog,
  FolderOpen,
  RefreshCw,
} from "lucide-react";
import { useLinkedFoldersStore } from "@/stores/linkedFoldersStore";
import {
  isFolderOfflineCode,
  treeKey,
  useLocalTreeStore,
  visibleEntries,
  type TreeFilter,
} from "@/stores/localTreeStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useTabStore } from "@/stores/tabStore";
import { toast } from "@/stores/toastStore";
import { t } from "@/utils/i18n";
import { localDocKey } from "@/utils/linkedFolders/paths";
import type { DirEntry, LinkedFolder } from "@/types/linkedFolders";

interface LocalFolderTreeProps {
  folder: LinkedFolder;
  onOpenDocument: (relPath: string) => void;
  onOpenManager: () => void;
}

const MAX_INDENT_DEPTH = 6;
const indentOf = (depth: number) => 8 + Math.min(depth, MAX_INDENT_DEPTH) * 12;

/**
 * Sidebar tree for the current linked folder. One directory level is listed on
 * demand; the active filter hides non-note files without hiding directories or
 * claiming an empty folder. There are deliberately only two controls here
 * (notes/all + refresh) — add/remove/read-only live in the management page.
 */
const LocalFolderTree: React.FC<LocalFolderTreeProps> = ({
  folder,
  onOpenDocument,
  onOpenManager,
}) => {
  const lang = useSettingsStore((s) => s.lang);
  const filter = useLocalTreeStore((s) => s.filter);
  const setFilter = useLocalTreeStore((s) => s.setFilter);
  const dirs = useLocalTreeStore((s) => s.dirs);
  const expanded = useLocalTreeStore((s) => s.expanded);
  const loadDir = useLocalTreeStore((s) => s.loadDir);
  const toggleExpanded = useLocalTreeStore((s) => s.toggleExpanded);
  const refreshFolders = useLinkedFoldersStore((s) => s.refresh);
  const activeLocalId = useTabStore((s) => s.activeLocalId);

  const rootKey = treeKey(folder.id, "");
  const rootNode = dirs[rootKey];

  // Entering a folder always re-reads its root: the cached page may be stale
  // after another program (or the user in Explorer) changed the directory. The
  // previous entries stay on screen while the refresh is in flight.
  useEffect(() => {
    if (!folder.exists) return;
    void loadDir(folder.id, "", true);
  }, [folder.id, folder.exists, loadDir]);

  // Returning to the window refreshes the root and every expanded directory.
  useEffect(() => {
    if (!folder.exists) return;
    const handleFocus = () => {
      const state = useLocalTreeStore.getState();
      void state.loadDir(folder.id, "", true);
      for (const [key, isOpen] of Object.entries(state.expanded)) {
        if (!isOpen || !key.startsWith(`${folder.id}:`)) continue;
        void state.loadDir(folder.id, key.slice(folder.id.length + 1), true);
      }
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [folder.id, folder.exists]);

  const refreshAll = () => {
    if (!folder.exists) {
      void refreshFolders().then(() => {
        void loadDir(folder.id, "", true);
      });
      return;
    }
    void refreshFolders();
    void loadDir(folder.id, "", true);
    for (const [key, isOpen] of Object.entries(expanded)) {
      if (!isOpen || !key.startsWith(`${folder.id}:`)) continue;
      const relDir = key.slice(folder.id.length + 1);
      void loadDir(folder.id, relDir, true);
    }
  };

  const emptyHint = (text: string) => (
    <div className="px-3 py-3 text-xs leading-relaxed text-text-muted">{text}</div>
  );

  const renderEntry = (entry: DirEntry, depth: number): ReactNode => {
    const indent = indentOf(depth);
    const rowClass = "group flex h-7 w-full items-center gap-1.5 rounded-lg pr-2 text-left text-xs transition-colors cursor-pointer";

    if (entry.isDir) {
      const key = treeKey(folder.id, entry.relPath);
      const isExpanded = Boolean(expanded[key]);
      const childNode = dirs[key];
      let children: ReactNode = null;
      if (isExpanded) {
        if (!childNode || (childNode.loading && !childNode.loaded)) {
          children = (
            <div className="py-1 text-2xs text-text-muted" style={{ paddingLeft: indent + 24 }}>
              {t(lang, "loading")}
            </div>
          );
        } else if (childNode.errorCode) {
          children = (
            <div className="py-1 pr-2 text-2xs text-text-muted" style={{ paddingLeft: indent + 24 }}>
              {isFolderOfflineCode(childNode.errorCode)
                ? t(lang, "linkedFolderOfflineHint")
                : childNode.errorMessage}
            </div>
          );
        } else {
          const childVisible = visibleEntries(childNode.entries, filter);
          if (childVisible.length === 0) {
            children = (
              <div className="py-1 pr-2 text-2xs text-text-muted" style={{ paddingLeft: indent + 24 }}>
                {childNode.entries.length === 0
                  ? t(lang, "linkedTreeEmpty")
                  : t(lang, "linkedTreeFilteredEmpty")}
              </div>
            );
          } else {
            children = childVisible.map((child) => renderEntry(child, depth + 1));
          }
        }
      }
      return (
        <div key={entry.relPath}>
          <button
            type="button"
            role="treeitem"
            aria-expanded={isExpanded}
            title={entry.relPath}
            onClick={() => toggleExpanded(folder.id, entry.relPath)}
            style={{ paddingLeft: indent }}
            className={`${rowClass} text-text-secondary hover:bg-bg-hover hover:text-text-primary`}
          >
            {isExpanded ? (
              <ChevronDown size={13} className="flex-shrink-0 text-text-muted" aria-hidden="true" />
            ) : (
              <ChevronRight size={13} className="flex-shrink-0 text-text-muted" aria-hidden="true" />
            )}
            {isExpanded ? (
              <FolderOpen size={14} strokeWidth={1.8} className="flex-shrink-0 text-text-muted" aria-hidden="true" />
            ) : (
              <Folder size={14} strokeWidth={1.8} className="flex-shrink-0 text-text-muted" aria-hidden="true" />
            )}
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          </button>
          {children && <div role="group">{children}</div>}
        </div>
      );
    }

    const note = entry.isNote;
    const active = note && activeLocalId === localDocKey(folder.id, entry.relPath);
    return (
      <button
        key={entry.relPath}
        type="button"
        role="treeitem"
        aria-selected={active || undefined}
        title={note ? entry.relPath : `${entry.relPath} · ${t(lang, "linkedUnsupportedFile")}`}
        onClick={() => {
          if (note) onOpenDocument(entry.relPath);
          else toast(t(lang, "linkedUnsupportedFile"), "info");
        }}
        style={{ paddingLeft: indent + 20 }}
        className={`${rowClass} ${
          active
            ? "flat-active-row text-text-primary"
            : note
              ? "text-text-secondary hover:bg-bg-hover hover:text-text-primary"
              : "text-text-muted/75 hover:bg-bg-hover"
        }`}
      >
        <FileText size={13} strokeWidth={1.8} className="flex-shrink-0 opacity-70" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
      </button>
    );
  };

  const filterButton = (value: TreeFilter, label: string) => (
    <button
      type="button"
      aria-pressed={filter === value}
      onClick={() => setFilter(value)}
      className={`rounded px-2 py-0.5 text-xs font-medium transition-colors cursor-pointer ${
        filter === value
          ? "bg-bg-primary text-text-primary shadow-sm"
          : "text-text-muted hover:text-text-primary"
      }`}
    >
      {label}
    </button>
  );

  let body: ReactNode;
  if (!folder.exists) {
    body = (
      <div className="flex flex-col items-center justify-center px-5 py-10 text-center">
        <Folder size={22} className="mb-2 text-text-muted opacity-60" aria-hidden="true" />
        <div className="text-xs font-medium text-text-primary">{t(lang, "linkedFolderOfflineTitle")}</div>
        <p className="mt-1 text-xs leading-relaxed text-text-muted">{t(lang, "linkedFolderOfflineHint")}</p>
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={refreshAll}
            className="h-7 rounded-md border border-border px-2.5 text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
          >
            {t(lang, "retry")}
          </button>
          <button
            type="button"
            onClick={onOpenManager}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2.5 text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
          >
            <FolderCog size={13} aria-hidden="true" />
            {t(lang, "linkedManageFolders").replace(/…$/, "")}
          </button>
        </div>
      </div>
    );
  } else if (!rootNode || (rootNode.loading && !rootNode.loaded)) {
    body = emptyHint(t(lang, "loading"));
  } else if (rootNode.errorCode) {
    body = (
      <div className="flex flex-col items-center justify-center px-5 py-10 text-center">
        <div className="text-xs font-medium text-text-primary">
          {isFolderOfflineCode(rootNode.errorCode)
            ? t(lang, "linkedFolderOfflineTitle")
            : t(lang, "linkedFolderOfflineHint")}
        </div>
        <p className="mt-1 break-words text-xs leading-relaxed text-text-muted">
          {rootNode.errorMessage}
        </p>
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={refreshAll}
            className="h-7 rounded-md border border-border px-2.5 text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
          >
            {t(lang, "retry")}
          </button>
        </div>
      </div>
    );
  } else if (rootNode.entries.length === 0) {
    body = emptyHint(t(lang, "linkedTreeEmpty"));
  } else {
    const visible = visibleEntries(rootNode.entries, filter);
    if (visible.length === 0) {
      body = (
        <div className="px-3 py-3 text-xs leading-relaxed text-text-muted">
          <p>{t(lang, "linkedTreeFilteredEmpty")}</p>
          <button
            type="button"
            onClick={() => setFilter("all")}
            className="mt-2 rounded-md border border-border px-2 py-1 text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
          >
            {t(lang, "linkedAllFiles")}
          </button>
        </div>
      );
    } else {
      body = visible.map((entry) => renderEntry(entry, 0));
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex flex-shrink-0 items-center justify-between gap-1 px-2 pb-1 pt-2">
        <div
          className="flex items-center rounded-md bg-bg-secondary p-0.5"
          role="group"
          aria-label={`${t(lang, "linkedNotesOnly")} / ${t(lang, "linkedAllFiles")}`}
        >
          {filterButton("notes", t(lang, "linkedNotesOnly"))}
          {filterButton("all", t(lang, "linkedAllFiles"))}
        </div>
        <button
          type="button"
          onClick={refreshAll}
          title={t(lang, "linkedRefresh")}
          aria-label={t(lang, "linkedRefresh")}
          className="flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary"
        >
          <RefreshCw size={13} aria-hidden="true" />
        </button>
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3"
        role="tree"
        aria-label={folder.name}
      >
        {body}
      </div>
    </div>
  );
};

export default LocalFolderTree;
