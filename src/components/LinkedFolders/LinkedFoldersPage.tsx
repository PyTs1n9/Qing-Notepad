import { useState } from "react";
import { BookOpen, Folder, FolderPlus, RefreshCw, Trash2 } from "lucide-react";
import ModalShell from "@/components/Layout/ModalShell";
import { useLinkedFoldersStore } from "@/stores/linkedFoldersStore";
import { useLocalDocsStore } from "@/stores/localDocsStore";
import { useLocalTreeStore } from "@/stores/localTreeStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { t, tWithParams } from "@/utils/i18n";

interface LinkedFoldersPageProps {
  onClose: () => void;
}

/**
 * Folder management page (overlay). All list-level operations live here so the
 * sidebar keeps a single switcher and a tree; nothing in the tree adds or
 * removes folders.
 */
const LinkedFoldersPage: React.FC<LinkedFoldersPageProps> = ({ onClose }) => {
  const lang = useSettingsStore((s) => s.lang);
  const folders = useLinkedFoldersStore((s) => s.folders);
  const error = useLinkedFoldersStore((s) => s.error);
  const load = useLinkedFoldersStore((s) => s.load);
  const addFolder = useLinkedFoldersStore((s) => s.addFolder);
  const removeFolder = useLinkedFoldersStore((s) => s.removeFolder);
  const setReadOnly = useLinkedFoldersStore((s) => s.setReadOnly);
  const refresh = useLinkedFoldersStore((s) => s.refresh);
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleAdd = async () => {
    if (adding) return;
    setAdding(true);
    try {
      await addFolder();
    } finally {
      setAdding(false);
    }
  };

  const handleRemove = async (id: string, name: string) => {
    if (busyId) return;
    const dirty = useLocalDocsStore.getState().dirtyDocsForFolder(id);
    const message = dirty.length > 0
      ? tWithParams(lang, "linkedFoldersRemoveDirtyConfirm", { name })
      : tWithParams(lang, "linkedFoldersRemoveConfirm", { name });
    if (!window.confirm(message)) return;
    setBusyId(id);
    try {
      const ok = await removeFolder(id);
      if (!ok) return;
      useLocalDocsStore.getState().closeDocsForFolder(id);
      useLocalTreeStore.getState().resetFolder(id);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <ModalShell
      onClose={onClose}
      title={t(lang, "linkedFoldersTitle")}
      description={t(lang, "linkedFoldersDesc")}
      icon={<Folder size={16} />}
      size="lg"
      footer={(
        <>
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-lg border border-border px-3 text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
          >
            {t(lang, "close")}
          </button>
          <button
            type="button"
            onClick={() => void handleAdd()}
            disabled={adding}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-medium text-on-accent transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-55"
          >
            <FolderPlus size={14} aria-hidden="true" />
            {t(lang, "linkedFoldersAdd")}
          </button>
        </>
      )}
    >
      <div className="space-y-3">
        {error && (
          <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs leading-relaxed text-text-primary" role="alert">
            {error}
          </div>
        )}

        <div className="flex items-start gap-2 rounded-lg border border-border bg-bg-primary px-3 py-2.5">
          <BookOpen size={14} className="mt-0.5 flex-shrink-0 text-text-muted" aria-hidden="true" />
          <div className="min-w-0">
            <div className="text-xs font-medium text-text-primary">{t(lang, "linkedBuiltinNotes")}</div>
            <div className="mt-0.5 text-xs leading-relaxed text-text-muted">{t(lang, "linkedFoldersBuiltinNote")}</div>
          </div>
        </div>

        {folders.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center">
            <div className="text-sm text-text-secondary">{t(lang, "linkedFoldersEmpty")}</div>
            <p className="mx-auto mt-1.5 max-w-[320px] text-xs leading-relaxed text-text-muted">
              {t(lang, "linkedFoldersEmptyHint")}
            </p>
          </div>
        ) : (
          <ul className="space-y-2">
            {folders.map((folder) => (
              <li
                key={folder.id}
                className="flex items-start gap-3 rounded-lg border border-border bg-bg-primary px-3 py-2.5"
              >
                <Folder size={15} className="mt-0.5 flex-shrink-0 text-text-muted" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-xs font-medium text-text-primary">{folder.name}</span>
                    {folder.exists ? (
                      <span className="flex-shrink-0 rounded-full bg-bg-hover px-1.5 py-0.5 text-2xs text-text-muted">
                        {t(lang, "linkedFoldersOnline")}
                      </span>
                    ) : (
                      <span className="flex-shrink-0 rounded-full bg-danger/10 px-1.5 py-0.5 text-2xs text-danger">
                        {t(lang, "linkedFoldersOffline")}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-xs text-text-muted" title={folder.path}>
                    {folder.path}
                  </div>
                </div>

                <label
                  className="flex flex-shrink-0 cursor-pointer items-center gap-1.5"
                  title={t(lang, "linkedFoldersReadOnlyHint")}
                >
                  <span className="text-xs text-text-secondary">{t(lang, "linkedFoldersReadOnly")}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={folder.readOnly}
                    aria-label={`${t(lang, "linkedFoldersReadOnly")} · ${folder.name}`}
                    onClick={() => void setReadOnly(folder.id, !folder.readOnly)}
                    className={`relative h-5 w-9 flex-shrink-0 rounded-full transition-colors cursor-pointer ${
                      folder.readOnly ? "bg-accent" : "bg-bg-active"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-[left] duration-150 ${
                        folder.readOnly ? "left-[1.125rem]" : "left-0.5"
                      }`}
                    />
                  </button>
                </label>

                <button
                  type="button"
                  onClick={() => void handleRemove(folder.id, folder.name)}
                  disabled={busyId === folder.id}
                  title={t(lang, "linkedFoldersRemove")}
                  aria-label={`${t(lang, "linkedFoldersRemove")} · ${folder.name}`}
                  className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-danger/10 hover:text-danger disabled:opacity-50"
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => {
              void refresh();
              void load();
            }}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary"
          >
            <RefreshCw size={12} aria-hidden="true" />
            {t(lang, "linkedRefresh")}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

export default LinkedFoldersPage;
