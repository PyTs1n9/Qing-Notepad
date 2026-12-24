import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, FileText, RefreshCw, Save, X } from "lucide-react";
import MarkdownReadonlyView from "@/components/Editor/MarkdownReadonlyView";
import MarkdownSourceEditor from "@/components/Editor/MarkdownSourceEditor";
import { isDocDirty, useLocalDocsStore } from "@/stores/localDocsStore";
import { useLinkedFoldersStore } from "@/stores/linkedFoldersStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useEditorZoom } from "@/utils/editorZoom";
import { t } from "@/utils/i18n";

interface LocalDocViewProps {
  docKey: string;
}

const AUTOSAVE_DELAY_MS = 1500;

/**
 * Editor for a document opened from a linked folder. It mirrors the shell of
 * the built-in editor (28px toolbar, `.note-body` surface, live/source toggle)
 * but keeps its own buffer in `localDocsStore` so built-in note storage stays
 * untouched. Edits auto-save after a short idle, and Ctrl/Cmd+S saves at once.
 */
const LocalDocView: React.FC<LocalDocViewProps> = ({ docKey }) => {
  const lang = useSettingsStore((s) => s.lang);
  const editorFontFamily = useSettingsStore((s) => s.editorFontFamily);
  const doc = useLocalDocsStore((s) => s.docs[docKey]);
  const updateContent = useLocalDocsStore((s) => s.updateContent);
  const saveDoc = useLocalDocsStore((s) => s.saveDoc);
  const reloadDoc = useLocalDocsStore((s) => s.reloadDoc);
  const resolveConflict = useLocalDocsStore((s) => s.resolveConflict);
  const closeDoc = useLocalDocsStore((s) => s.closeDoc);

  const folderId = doc?.folderId ?? "";
  const folder = useLinkedFoldersStore((s) =>
    folderId ? s.folders.find((item) => item.id === folderId) : undefined,
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const { fontSize } = useEditorZoom(containerRef);
  const [viewMode, setViewMode] = useState<"live" | "source">("live");

  const dirty = doc ? isDocDirty(doc) : false;
  const readOnly = Boolean(doc?.readOnly || folder?.readOnly);
  const canAutoSave = Boolean(
    doc
      && doc.status === "ready"
      && !doc.readOnly
      && !folder?.readOnly
      && !doc.conflict
      && !doc.saving
      && dirty,
  );

  // Stable callbacks: MarkdownSourceEditor recreates its CodeMirror state when
  // `onChange` / `onHistoryChange` / `onViewChange` identities change.
  const handleChange = useCallback(
    (value: string) => {
      updateContent(docKey, value);
    },
    [docKey, updateContent],
  );
  const noopHistory = useCallback(() => {}, []);
  const noopView = useCallback(() => {}, []);

  // Ctrl/Cmd+S saves this document. Capture phase + stopPropagation so the
  // hidden built-in editor never sees the shortcut as its own save.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "s" && event.code !== "KeyS") return;
      event.preventDefault();
      event.stopPropagation();
      const latest = useLocalDocsStore.getState().docs[docKey];
      if (latest && latest.status === "ready" && !latest.readOnly && !latest.conflict) {
        void useLocalDocsStore.getState().saveDoc(docKey);
      }
    };
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [docKey]);

  // Idle autosave: reset the timer on every keystroke; a paused state (conflict,
  // read-only, missing) simply never schedules.
  useEffect(() => {
    if (!canAutoSave) return;
    const timer = window.setTimeout(() => {
      void useLocalDocsStore.getState().saveDoc(docKey);
    }, AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [canAutoSave, docKey, doc?.content]);

  // Leaving the tab or focusing another window flushes pending edits so they
  // are not only in the in-memory buffer.
  useEffect(() => {
    const flush = () => {
      const latest = useLocalDocsStore.getState().docs[docKey];
      if (!latest) return;
      if (
        isDocDirty(latest)
        && !latest.readOnly
        && latest.status === "ready"
        && !latest.conflict
        && !latest.saving
      ) {
        void useLocalDocsStore.getState().saveDoc(docKey);
      }
    };
    window.addEventListener("blur", flush);
    return () => {
      window.removeEventListener("blur", flush);
      flush();
    };
  }, [docKey]);

  if (!doc) return null;

  const centeredState = (title: string, hint: string | null, error: string | null, actions: ReactNode) => (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
      <FileText size={28} className="mb-3 text-text-muted opacity-50" aria-hidden="true" />
      <div className="text-sm font-medium text-text-primary">{title}</div>
      {hint && <p className="mt-1 max-w-[380px] text-xs leading-relaxed text-text-muted">{hint}</p>}
      {error && <p className="mt-1 max-w-[420px] break-words text-xs leading-relaxed text-danger">{error}</p>}
      <div className="mt-4 flex items-center gap-2">{actions}</div>
    </div>
  );

  if (doc.status === "loading") {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {centeredState(doc.title, t(lang, "linkedDocLoading"), null, null)}
      </div>
    );
  }

  if (doc.status === "missing") {
    return (
      <div className="note-editor-surface flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {centeredState(
          t(lang, "linkedDocMissing"),
          t(lang, "linkedDocMissingHint"),
          doc.relPath,
          (
            <>
              <button
                type="button"
                onClick={() => void reloadDoc(docKey)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
              >
                <RefreshCw size={13} aria-hidden="true" />
                {t(lang, "retry")}
              </button>
              <button
                type="button"
                onClick={() => closeDoc(docKey)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
              >
                <X size={13} aria-hidden="true" />
                {t(lang, "close")}
              </button>
            </>
          ),
        )}
      </div>
    );
  }

  if (doc.status === "error") {
    return (
      <div className="note-editor-surface flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {centeredState(
          doc.title,
          null,
          doc.error,
          (
            <>
              <button
                type="button"
                onClick={() => void reloadDoc(docKey)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
              >
                <RefreshCw size={13} aria-hidden="true" />
                {t(lang, "linkedReload")}
              </button>
              <button
                type="button"
                onClick={() => closeDoc(docKey)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
              >
                <X size={13} aria-hidden="true" />
                {t(lang, "close")}
              </button>
            </>
          ),
        )}
      </div>
    );
  }

  const pathPrefix = folder ? `${folder.name} / ` : "";
  const saveStateLabel = doc.saving
    ? t(lang, "linkedSaving")
    : dirty
      ? t(lang, "unsaved")
      : t(lang, "saved");

  const handleReload = () => {
    if (dirty && !window.confirm(t(lang, "linkedCloseDirtyConfirm"))) return;
    void reloadDoc(docKey);
  };

  const handleConflictReload = () => {
    if (dirty && !window.confirm(t(lang, "linkedConflictReloadConfirm"))) return;
    void resolveConflict(docKey, "reload");
  };

  return (
    <div className="note-editor-surface flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="note-editor-toolbar flex flex-wrap items-center gap-1 gap-y-1 px-4 py-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <FileText size={13} className="flex-shrink-0 text-text-muted" aria-hidden="true" />
          <span className="max-w-[220px] truncate text-xs font-medium text-text-primary" title={doc.relPath}>
            {doc.title}
          </span>
          <span className="hidden min-w-0 truncate text-2xs text-text-muted sm:inline" title={doc.relPath}>
            {pathPrefix}{doc.relPath}
          </span>
          {readOnly && (
            <span
              className="flex-shrink-0 rounded bg-bg-hover px-1.5 py-0.5 text-2xs text-text-muted"
              title={t(lang, "linkedEditReadOnlyHint")}
            >
              {t(lang, "linkedReadOnlyBadge")}
            </span>
          )}
        </div>
        <div className="flex-1" />
        {!readOnly && (
          <div
            className="flex items-center rounded-md bg-bg-secondary p-0.5"
            role="group"
            aria-label={t(lang, "mdViewLive")}
          >
            <button
              type="button"
              aria-pressed={viewMode === "live"}
              onClick={() => setViewMode("live")}
              className={`rounded px-2 py-0.5 text-xs font-medium transition-colors cursor-pointer ${
                viewMode === "live"
                  ? "bg-bg-primary text-text-primary shadow-sm"
                  : "text-text-muted hover:text-text-primary"
              }`}
            >
              {t(lang, "mdViewLive")}
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "source"}
              onClick={() => setViewMode("source")}
              className={`rounded px-2 py-0.5 text-xs font-medium transition-colors cursor-pointer ${
                viewMode === "source"
                  ? "bg-bg-primary text-text-primary shadow-sm"
                  : "text-text-muted hover:text-text-primary"
              }`}
            >
              {t(lang, "mdViewSource")}
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={handleReload}
          title={t(lang, "linkedReload")}
          aria-label={t(lang, "linkedReload")}
          className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
        >
          <RefreshCw size={13} aria-hidden="true" />
        </button>
        {!readOnly && (
          <button
            type="button"
            onClick={() => void saveDoc(docKey)}
            disabled={!dirty || doc.saving}
            aria-busy={doc.saving}
            title={t(lang, "save")}
            aria-label={t(lang, "save")}
            className={`flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full transition-colors ${
              dirty
                ? "bg-accent text-on-accent hover:bg-accent-hover"
                : "cursor-not-allowed text-text-muted opacity-50"
            }`}
          >
            <Save size={14} className={doc.saving ? "animate-pulse" : undefined} aria-hidden="true" />
          </button>
        )}
        {(doc.mixedEol || doc.encoding === "gb18030" || doc.eol === "crlf") && (
          <span
            className="flex-shrink-0 rounded bg-bg-hover px-1.5 py-0.5 text-2xs text-text-muted"
            title={doc.mixedEol ? t(lang, "linkedMixedEolHint") : `${doc.encoding} · ${doc.eol}`}
          >
            {doc.mixedEol
              ? t(lang, "linkedMixedEolBadge")
              : doc.encoding === "gb18030"
                ? "GB18030"
                : "CRLF"}
          </span>
        )}
        <span
          className="flex-shrink-0 text-2xs text-text-muted"
          title={`${doc.encoding} · ${doc.eol}`}
          aria-live="polite"
        >
          {readOnly ? t(lang, "linkedFoldersReadOnly") : saveStateLabel}
        </span>
      </div>

      {doc.conflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 border-b border-warning/40 bg-warning/10 px-4 py-2 text-xs text-text-primary"
        >
          <AlertTriangle size={14} className="flex-shrink-0 text-warning" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="font-medium">{t(lang, "linkedConflictTitle")}</div>
            <div className="mt-0.5 text-text-muted">{t(lang, "linkedConflictDesc")}</div>
          </div>
          <div className="flex flex-shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleConflictReload}
              className="h-7 rounded-md border border-border px-2.5 text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
            >
              {t(lang, "linkedConflictReload")}
            </button>
            <button
              type="button"
              onClick={() => void resolveConflict(docKey, "overwrite")}
              className="h-7 rounded-md bg-accent px-2.5 text-xs font-medium text-on-accent transition-colors hover:bg-accent/90"
            >
              {t(lang, "linkedConflictOverwrite")}
            </button>
          </div>
        </div>
      )}

      {doc.error && !doc.conflict && (
        <div
          role="alert"
          className="border-b border-danger/40 bg-danger/10 px-4 py-2 text-xs leading-relaxed text-text-primary"
        >
          {doc.error}
        </div>
      )}

      <div className="note-body relative flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={containerRef}
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          style={{ fontSize }}
        >
          {readOnly ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
              <MarkdownReadonlyView value={doc.content} fontSize={fontSize} />
            </div>
          ) : (
            <MarkdownSourceEditor
              key={docKey}
              value={doc.content}
              placeholder={t(lang, "mdPlaceholder")}
              onChange={handleChange}
              onHistoryChange={noopHistory}
              onViewChange={noopView}
              fontSize={fontSize}
              fontFamily={editorFontFamily}
              livePreview={viewMode === "live"}
              lang={lang}
            />
          )}
        </div>
      </div>
    </div>
  );
};

export default LocalDocView;
