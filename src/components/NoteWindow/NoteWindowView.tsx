import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emit, listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { message, open } from "@tauri-apps/plugin-dialog";
import { readFile } from "@tauri-apps/plugin-fs";
import { AlertTriangle } from "lucide-react";
import type { EditorView } from "@codemirror/view";
import EditorMenuBar, { type EditorViewMode } from "@/components/Editor/EditorMenuBar";
import EditorStatusBar, { type SaveState } from "@/components/Editor/EditorStatusBar";
import MarkdownSourceEditor from "@/components/Editor/MarkdownSourceEditor";
import NoteOutlinePanel from "@/components/Editor/NoteOutlinePanel";
import NoteWindowChrome from "@/components/NoteWindow/NoteWindowChrome";
import { useOutlineNavigation } from "@/hooks/useOutlineNavigation";
import { SETTLED_DERIVED_DELAY_MS, useSettledValue } from "@/hooks/useSettledValue";
import { useEditorZoom } from "@/utils/editorZoom";
import { computeMarkdownStats } from "@/utils/markdownStats";
import { extractOutline, type OutlineHeading } from "@/utils/noteOutline";
import {
  NOTE_WINDOW_APPEARANCE_EVENT,
  NOTE_WINDOW_MAIN_SAVED_EVENT,
  NOTE_WINDOW_RETURN_EVENT,
  NOTE_WINDOW_SAVED_EVENT,
  focusMainWindow,
} from "@/utils/noteWindow";
import { exportNoteFile } from "@/utils/exportNote";
import { requestAddToNotebook, type ExternalNoteInfo } from "@/utils/externalNotes";
import { toggleVerticalFill } from "@/utils/windowFill";
import { imageExtensionOf, insertImageMarkdown } from "@/utils/noteImages";
import { insertTable } from "@/utils/markdownCommands";
import { flushTableEdit } from "@/utils/livePreview/tableEditing";
import {
  forceSaveNoteContent,
  loadNoteContent,
  loadNoteList,
  loadSettings,
  registerLinkedNoteSource,
  saveImageAttachment,
  saveNoteContent,
  type NoteSaveResult,
} from "@/utils/storage";
import { applyTheme } from "@/utils/theme";
import { htmlToMarkdown, isStoredEditorHtml } from "@/utils/htmlToMarkdown";
import { t, tWithParams } from "@/utils/i18n";
import type { CustomColors, LangType, ThemeType } from "@/stores/settingsStore";

/** Stable identity so a closed outline does not invalidate the memo every render. */
const NO_HEADINGS: OutlineHeading[] = [];
/** Quiet window: the main editor's debounce is 800ms as well. */
const AUTOSAVE_DELAY = 800;

/**
 * A write that did not land. `conflict` is the only one that can be resolved
 * here (reload or overwrite); the rest mean the file is gone or not writable.
 */
type SaveIssue =
  | { kind: "conflict"; diskContent?: string }
  | { kind: "missing" }
  | { kind: "denied"; message?: string }
  | { kind: "unsupported"; message?: string };

const ISSUE_BUTTON_CLASS =
  "shrink-0 rounded-md border border-border px-2 py-0.5 text-xs font-medium text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary";

interface NoteWindowViewProps {
  noteId: string;
  /**
   * `"external"` = the file came from Explorer and is not in the notebook yet.
   * The window edits that file in place; "返回主软件" only adds the index entry,
   * it does not move the text anywhere.
   */
  source?: "external";
  /** Path of an already-linked note, passed for the window that adopted it. */
  sourcePath?: string;
}

/**
 * The note surface in its own window.
 *
 * Scope is deliberately narrow — "only the note" means no sidebar, no tabs, no
 * AI panel, no workspace chrome. What it does keep is the complete editing
 * surface: the five menus, the same CodeMirror instance and live preview, the
 * outline column, 纯预览编辑 as the status bar's third switch, and every segment
 * of the status bar. A detached view that silently dropped a control would be a
 * second, lesser editor.
 *
 * Persistence is the interesting part. Two windows can hold the same document,
 * so the buffer is written on a debounce and the write is broadcast; the main
 * editor applies it only when it has no unsaved edits of its own, and this
 * window applies the main window's writes under the same rule. No dialog, no
 * merge UI: the rule is "whoever typed last keeps the text until the other one
 * starts typing", which is predictable and never discards an active edit.
 *
 * `source === "external"` adds one rule on top: the bytes go to the file the
 * user double-clicked, through `saveNoteContent`'s linked branch. A file that
 * another program changed in the meantime is never overwritten silently; the
 * bar above the editor asks first.
 */
export default function NoteWindowView({
  noteId,
  source,
  sourcePath: initialSourcePath,
}: NoteWindowViewProps) {
  const isExternal = source === "external";
  const [lang, setLang] = useState<LangType>("zh");
  const [title, setTitle] = useState("");
  const [mdContent, setMdContent] = useState("");
  const [ready, setReady] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<EditorViewMode>("live");
  // 纯预览编辑: session-scoped exactly like the main editor's copy — the window
  // keeps the choice while it lives and starts in the ordinary two-mode editor,
  // because "remember it in settings" was deliberately left out of scope.
  const [purePreview, setPurePreview] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [editorFontFamily, setEditorFontFamily] = useState("");
  const [filePath, setFilePath] = useState("");
  const [saveIssue, setSaveIssue] = useState<SaveIssue | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const contentRef = useRef("");
  const dirtyRef = useRef(false);
  const issueRef = useRef<SaveIssue | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savePromiseRef = useRef<Promise<NoteSaveResult> | null>(null);

  const setIssue = useCallback((issue: SaveIssue | null) => {
    issueRef.current = issue;
    setSaveIssue(issue);
  }, []);

  const { fontSize, zoomIn, zoomOut, resetZoom } = useEditorZoom(containerRef, { initialSize: 16 });

  // Derived panels read the settled buffer (see `useSettledValue`): scanning
  // the whole document per keystroke is what made long notes stutter, and this
  // window runs the same status bar as the main editor. A load / external
  // replacement settles at once.
  const settledContent = useSettledValue(
    mdContent,
    SETTLED_DERIVED_DELAY_MS,
    `${noteId}:${ready}`,
  );
  const outline = useMemo(
    () => (outlineOpen ? extractOutline(settledContent) : NO_HEADINGS),
    [settledContent, outlineOpen],
  );
  const stats = useMemo(() => computeMarkdownStats(settledContent), [settledContent]);
  // `ready` is part of the reset key: the CodeMirror view is created by the
  // editor's own effect, and the outline listener must bind to that view once
  // the loading placeholder has been replaced.
  const { activeLine: outlineActiveLine, jumpTo: handleOutlineSelect } = useOutlineNavigation(
    viewRef,
    outline,
    outlineOpen,
    `${noteId}:${ready ? "ready" : "loading"}`,
  );
  const saveState: SaveState = isSaving ? "saving" : isDirty ? "dirty" : "saved";

  /**
   * Write the buffer. Concurrent callers queue behind the in-flight write, so a
   * debounce that fires while an explicit Ctrl+S is running cannot interleave
   * two writes of different revisions.
   *
   * The result is returned rather than swallowed: a linked file can be changed
   * by another program, and the close handler must not destroy the window on
   * top of an unresolved conflict.
   */
  const saveNow = useCallback(async (): Promise<NoteSaveResult> => {
    if (savePromiseRef.current) {
      await savePromiseRef.current.catch(() => undefined);
    }
    // An open table cell holds text that is not in the buffer yet, and typing in
    // it does not mark anything dirty. Every caller of this (autosave, Ctrl+S,
    // closing the window, 返回主软件, export) means "what the user can see", so the
    // cell is committed first — the commit dispatches, which refreshes
    // `contentRef` synchronously and (correctly) marks the buffer dirty.
    const view = viewRef.current;
    if (view) flushTableEdit(view);
    // An unresolved conflict blocks autosave: retrying would either overwrite
    // the other program's text or fail forever. The user decides below.
    if (issueRef.current?.kind === "conflict") {
      return { status: "conflict" };
    }
    if (!dirtyRef.current) return { status: "ok" };

    const content = contentRef.current;
    dirtyRef.current = false;
    setIsDirty(false);
    setIsSaving(true);

    const promise = (async (): Promise<NoteSaveResult> => {
      try {
        const result = await saveNoteContent(noteId, content);
        if (result.status === "ok") {
          setSavedAt(Date.now());
          setIssue(null);
          try {
            // The main editor reloads only if it has no unsaved edits; see the
            // class comment. It also drives the tab strip's dirty dot.
            await emit(NOTE_WINDOW_SAVED_EVENT, { noteId, content });
          } catch (error) {
            // The text is already on disk; a failed broadcast only delays the
            // other window's refresh.
            console.error("Failed to broadcast the detached note save:", error);
          }
          return result;
        }

        dirtyRef.current = true;
        setIsDirty(true);
        if (result.status === "conflict") {
          setIssue({ kind: "conflict", diskContent: result.diskContent });
        } else if (result.status === "missing") {
          setIssue({ kind: "missing" });
        } else if (result.status === "unsupported") {
          setIssue({ kind: "unsupported", message: result.message });
        } else {
          setIssue({ kind: "denied", message: result.message });
        }
        return result;
      } catch (error) {
        dirtyRef.current = true;
        setIsDirty(true);
        console.error("Failed to save the detached note:", error);
        return {
          status: "denied",
          message: error instanceof Error ? error.message : String(error),
        };
      } finally {
        setIsSaving(false);
      }
    })();

    savePromiseRef.current = promise;
    try {
      return await promise;
    } finally {
      if (savePromiseRef.current === promise) savePromiseRef.current = null;
    }
  }, [noteId, setIssue]);

  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void saveNow();
    }, AUTOSAVE_DELAY);
  }, [saveNow]);

  // The editor callback must keep one identity for the life of the view, or
  // `MarkdownSourceEditor` would tear the document down on every keystroke.
  const scheduleSaveRef = useRef(scheduleSave);
  scheduleSaveRef.current = scheduleSave;

  const handleChange = useCallback((value: string) => {
    if (value === contentRef.current) return;
    contentRef.current = value;
    setMdContent(value);
    dirtyRef.current = true;
    setIsDirty(true);
    scheduleSaveRef.current();
  }, []);

  const handleHistoryChange = useCallback((undoAvailable: boolean, redoAvailable: boolean) => {
    setCanUndo(undoAvailable);
    setCanRedo(redoAvailable);
  }, []);

  const handleViewChange = useCallback((view: EditorView | null) => {
    viewRef.current = view;
  }, []);

  const flushSave = useCallback(async (): Promise<NoteSaveResult> => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    return saveNow();
  }, [saveNow]);

  // ---------------------------------------------------------------- window --
  const requestClose = useCallback(() => {
    // The actual flush happens in `onCloseRequested`, which is the one path
    // every close gesture (our X, Alt+F4, the taskbar) goes through.
    void getCurrentWindow().close().catch((error) => console.error("Failed to close the note window:", error));
  }, []);

  const minimizeWindow = useCallback(() => {
    void getCurrentWindow().minimize().catch(() => undefined);
  }, []);

  const toggleMaximize = useCallback(() => {
    void getCurrentWindow().toggleMaximize().catch(() => undefined);
  }, []);

  const toggleFill = useCallback(() => {
    void toggleVerticalFill().catch((error) => console.error("Vertical fill failed:", error));
  }, []);

  const returnToMain = useCallback(async () => {
    // Every failure below used to end in a bare `return`, and the button handler
    // does not await this promise: a rejected flush or an unclosable window was
    // an unhandled rejection the user read as "the button does nothing". Any
    // branch that leaves the window open now says why on the status bar.
    let result: NoteSaveResult;
    try {
      result = await flushSave();
    } catch (error) {
      console.error("Failed to flush before returning to the main window:", error);
      setIssue({
        kind: "denied",
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    // Adding a file whose buffer never reached the source would index the old
    // text; keep the window open on any failed write.
    if (result.status !== "ok") {
      if (!issueRef.current) {
        setIssue({ kind: "denied", message: result.message ?? "" });
      }
      return;
    }

    try {
      if (isExternal) {
        await requestAddToNotebook({
          id: noteId,
          path: filePath,
          title,
          content: contentRef.current,
        });
      }
      // An already-indexed note has no import step, so this is the only thing
      // that tells the main window which document to show. Without it 返回主软件
      // just raises the window and leaves the previous note in front.
      await emit(NOTE_WINDOW_RETURN_EVENT, { noteId });
      await focusMainWindow();
    } catch (error) {
      console.error("Failed to hand the external note to the main window:", error);
      setIssue({
        kind: "denied",
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    // `destroy` rather than `close`: the close-requested handler would try to
    // flush again, and the write already happened above.
    try {
      await getCurrentWindow().destroy();
    } catch (error) {
      console.error("Failed to close the note window:", error);
      setIssue({
        kind: "denied",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, [filePath, flushSave, isExternal, noteId, setIssue, title]);

  // --------------------------------------------------------------- loading --
  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      let initialContent = "";
      try {
        const settings = await loadSettings();
        if (cancelled) return;
        applyTheme(
          (settings.theme as ThemeType) || "blue",
          (settings.customColors as CustomColors | null) || null,
        );
        setLang(settings.lang === "en" ? "en" : "zh");
        setEditorFontFamily(
          typeof settings.editorFontFamily === "string" ? settings.editorFontFamily : "",
        );

        if (isExternal) {
          // The source file is read through Rust (the renderer has no fs scope
          // for arbitrary paths). Registering it as a link is what makes the
          // autosave below land in that file instead of `notes/<id>.md`.
          try {
            const info = await invoke<ExternalNoteInfo>("external_note_read", { id: noteId });
            if (cancelled) return;
            setTitle(info.title || "");
            setFilePath(info.path);
            registerLinkedNoteSource(noteId, info.path, { mirror: false });
            initialContent = info.content;
          } catch (error) {
            console.warn("The external markdown file is no longer readable:", error);
            if (!cancelled) setIssue({ kind: "missing" });
          }
        } else {
          const index = await loadNoteList();
          const meta = index.notes.find((note) => note.id === noteId);
          if (cancelled) return;
          if (meta) {
            setTitle(meta.title || "");
            if (meta.sourcePath) setFilePath(meta.sourcePath);
            const parsed = Date.parse(meta.updatedAt);
            setSavedAt(Number.isNaN(parsed) ? null : parsed);
          }
          if (initialSourcePath) {
            // `loadNoteList` rebuilds the registry from the index; override with
            // the path the main window just handed over, which may be newer.
            setFilePath(initialSourcePath);
            registerLinkedNoteSource(noteId, initialSourcePath, { mirror: true });
          }

          const stored = await loadNoteContent(noteId);
          if (cancelled) return;
          initialContent = stored ? (isStoredEditorHtml(stored) ? htmlToMarkdown(stored) : stored) : "";
        }
      } catch (error) {
        console.error("Failed to load the detached note:", error);
      } finally {
        if (!cancelled) {
          contentRef.current = initialContent;
          setMdContent(initialContent);
          setReady(true);
        }
      }
    };

    void init();
    return () => {
      cancelled = true;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [initialSourcePath, isExternal, noteId, setIssue]);

  // ---------------------------------------------------------------- syncing --
  // Main window → this window. Unsaved local edits win; otherwise the disk
  // revision replaces the buffer (including the undo history, because the
  // document those steps referred to no longer exists).
  useEffect(() => {
    const unlisten = listen<{ noteId: string; content: string }>(
      NOTE_WINDOW_MAIN_SAVED_EVENT,
      (event) => {
        if (event.payload.noteId !== noteId) return;
        if (dirtyRef.current) return;
        const incoming = event.payload.content;
        contentRef.current = incoming;
        setMdContent(incoming);
        setSavedAt(Date.now());
      },
    );
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [noteId]);

  // Appearance changes made in the main window. The language is applied live
  // too: a window left open across a language switch must not keep the old
  // menu labels until it is reopened.
  useEffect(() => {
    const unlisten = listen<{
      theme: ThemeType;
      customColors: CustomColors | null;
      lang: LangType;
    }>(NOTE_WINDOW_APPEARANCE_EVENT, (event) => {
      applyTheme(event.payload.theme, event.payload.customColors);
      setLang(event.payload.lang === "en" ? "en" : "zh");
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Every close gesture funnels through here: flush first, destroy after.
  useEffect(() => {
    const appWindow = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void appWindow
      .onCloseRequested(async (event) => {
        event.preventDefault();
        const result = await flushSave();
        // A conflict means the file holds someone else's text. Destroying the
        // window here would leave the buffer with nowhere to go: keep it open
        // until the user picks "reload" or "keep mine".
        if (result.status === "conflict") return;
        if (!disposed) await appWindow.destroy().catch(() => undefined);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [flushSave]);

  useEffect(() => {
    const appWindow = getCurrentWindow();
    const sync = () => {
      void appWindow.isMaximized().then(setIsMaximized).catch(() => undefined);
    };
    sync();
    const unlisten = appWindow.onResized(sync);
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // ------------------------------------------------------------ view modes --
  /**
   * The single view-mode setter — the menu's 视图 → 源码/实时渲染, the status
   * bar's second button and `Ctrl+/` all land here. 源码档优先: choosing the
   * source view turns 纯预览编辑 off and does not bring it back on the way out,
   * so the two controls can never disagree about what is on screen.
   */
  const handleViewModeChange = useCallback((mode: EditorViewMode) => {
    if (mode === "source") setPurePreview(false);
    setViewMode(mode);
  }, []);

  /**
   * Source ↔ live. Declared before `Ctrl+/` because the key handler and the
   * status-bar button must drive the same state machine; two independent
   * togglers would eventually disagree about which mode is current.
   */
  const handleToggleSourceMode = useCallback(() => {
    handleViewModeChange(viewMode === "source" ? "live" : "source");
  }, [handleViewModeChange, viewMode]);

  /**
   * 纯预览编辑 toggle, same semantics as the main editor's.
   *
   * The open table cell is committed before the layer is swapped: switching modes
   * rebuilds the table widget, and its DOM — the field the user is typing in —
   * goes with it.
   */
  const handleTogglePurePreview = useCallback(() => {
    const editorView = viewRef.current;
    if (editorView) flushTableEdit(editorView);
    const next = !purePreview;
    setPurePreview(next);
    // Defensive: the button is disabled in 源码 view, but the mode can also be
    // changed from the menu while this handler is in flight.
    if (next) setViewMode((mode) => (mode === "source" ? "live" : mode));
  }, [purePreview]);

  // ------------------------------------------------------------- shortcuts --
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;

      const isSave =
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        (event.key.toLowerCase() === "s" || event.code === "KeyS");
      if (isSave) {
        event.preventDefault();
        event.stopPropagation();
        void saveNow();
        return;
      }

      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const container = containerRef.current;
      if (!container || !(event.target instanceof Node) || !container.contains(event.target)) return;

      // Physical codes for the same reason as the in-app editor: Ctrl+= reports
      // "+" and Ctrl+Shift+0 reports ")" on some layouts.
      if (event.code === "Slash") {
        event.preventDefault();
        handleToggleSourceMode();
        return;
      }
      if (event.code === "Equal") {
        event.preventDefault();
        zoomIn();
        return;
      }
      if (event.code === "Minus") {
        event.preventDefault();
        zoomOut();
        return;
      }
      if (event.code === "Digit0" && event.shiftKey) {
        event.preventDefault();
        resetZoom();
      }
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [handleToggleSourceMode, resetZoom, saveNow, zoomIn, zoomOut]);

  // --------------------------------------------------------------- actions --
  const handleToggleOutline = useCallback(() => {
    setOutlineOpen((open) => !open);
    requestAnimationFrame(() => viewRef.current?.requestMeasure());
  }, []);

  const handleZoom = useCallback(
    (action: "in" | "out" | "reset") => {
      if (action === "in") zoomIn();
      else if (action === "out") zoomOut();
      else resetZoom();
    },
    [zoomIn, zoomOut, resetZoom],
  );

  const handleInsertTable = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch(insertTable(view.state));
    view.focus();
  }, []);

  const insertImageBytes = useCallback(async (bytes: Uint8Array, extension: string) => {
    const filename = await saveImageAttachment(bytes, extension);
    const view = viewRef.current;
    if (view) {
      insertImageMarkdown(view, filename);
      return;
    }
    // No caret (still loading): append rather than dropping the attachment.
    const snippet = `![](attachment://${filename})`;
    const current = contentRef.current;
    const separator = !current || current.endsWith("\n") ? "" : "\n";
    handleChange(`${current}${separator}${snippet}\n`);
  }, [handleChange]);

  const handleInsertImage = useCallback(async () => {
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp"] }],
      });
      if (typeof selected !== "string") return;
      const bytes = new Uint8Array(await readFile(selected));
      await insertImageBytes(bytes, imageExtensionOf(selected));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error("Failed to insert an image:", error);
      void message(tWithParams(lang, "insertImageFailed", { message: detail }), {
        title: t(lang, "insertImage"),
        kind: "error",
      }).catch(() => undefined);
    }
  }, [insertImageBytes, lang]);

  const insertImageFile = useCallback(
    (file: File) => {
      void file
        .arrayBuffer()
        .then((buffer) => insertImageBytes(new Uint8Array(buffer), imageExtensionOf(file.name || file.type)))
        .catch((error) => console.error("Failed to insert an image file:", error));
    },
    [insertImageBytes],
  );

  const handleExport = useCallback(async () => {
    // Export what is on screen, not the last autosaved revision.
    await flushSave();
    await exportNoteFile({ title, content: contentRef.current, lang });
  }, [flushSave, lang, title]);

  // Stable prop identities for the memoised menu bar / status bar: fresh arrows
  // here would re-render both bars on every keystroke, exactly like the main
  // editor's copy did before they were memoised.
  const getEditorView = useCallback(() => viewRef.current, []);
  const handleSaveClick = useCallback(() => {
    void saveNow();
  }, [saveNow]);
  const handleExportClick = useCallback(() => {
    void handleExport();
  }, [handleExport]);
  const handleInsertImageClick = useCallback(() => {
    void handleInsertImage();
  }, [handleInsertImage]);

  /** Conflict action 1: discard the buffer and take what the file holds. */
  const reloadFromDisk = useCallback(async () => {
    const content = await loadNoteContent(noteId);
    // Reading also refreshes the Rust session's baseline, which is why this goes
    // through the normal loader instead of the snapshot carried by the error.
    if (!content && contentRef.current) {
      // The file disappeared between the conflict and this click. Emptying the
      // buffer here would destroy the only copy left.
      setIssue({ kind: "missing" });
      return;
    }
    contentRef.current = content;
    setMdContent(content);
    dirtyRef.current = false;
    setIsDirty(false);
    setIssue(null);
    setSavedAt(Date.now());
  }, [noteId, setIssue]);

  /** Conflict action 2: the buffer wins, overwrite the other program's text. */
  const keepMine = useCallback(async () => {
    // Same rule as `saveNow`: "the buffer" means what the user can see, and an
    // open table cell is not in it until it is committed.
    const view = viewRef.current;
    if (view) flushTableEdit(view);
    const result = await forceSaveNoteContent(noteId, contentRef.current);
    if (result.status !== "ok") {
      setIssue({ kind: "denied", message: result.message });
      return;
    }
    dirtyRef.current = false;
    setIsDirty(false);
    setIssue(null);
    setSavedAt(Date.now());
  }, [noteId, setIssue]);

  const issueMessage = saveIssue
    ? saveIssue.kind === "conflict"
      ? t(lang, "externalSaveConflict")
      : saveIssue.kind === "missing"
        ? t(lang, "externalFileMissing")
        : saveIssue.kind === "unsupported"
          ? t(lang, "externalEncodingUnsupported")
          : t(lang, "externalFileReadOnly")
    : "";

  return (
    <div ref={containerRef} className="h-screen w-screen">
      <NoteWindowChrome
        lang={lang}
        title={title}
        hint={filePath ? t(lang, "externalNoteHint") : undefined}
        hintDetail={
          filePath ? tWithParams(lang, "externalNoteHintDetail", { path: filePath }) : undefined
        }
        isMaximized={isMaximized}
        onMinimize={minimizeWindow}
        onToggleMaximize={toggleMaximize}
        onToggleVerticalFill={toggleFill}
        onClose={requestClose}
        onReturn={() => void returnToMain()}
        toolbar={
          <EditorMenuBar
            lang={lang}
            getView={getEditorView}
            hasEditor={ready}
            canUndo={canUndo}
            canRedo={canRedo}
            isDirty={isDirty}
            isSaving={isSaving}
            viewMode={viewMode}
            onViewModeChange={handleViewModeChange}
            onSave={handleSaveClick}
            onExport={ready ? handleExportClick : undefined}
            onCloseTab={requestClose}
            closeEntryLabel={t(lang, "closeNoteWindow")}
            onInsertTable={handleInsertTable}
            onInsertImage={handleInsertImageClick}
            onZoom={handleZoom}
          />
        }
        statusBar={
          <EditorStatusBar
            lang={lang}
            outlineOpen={outlineOpen}
            onToggleOutline={handleToggleOutline}
            sourceMode={viewMode === "source"}
            onToggleSourceMode={handleToggleSourceMode}
            purePreview={purePreview}
            onTogglePurePreview={handleTogglePurePreview}
            updatedAt={savedAt}
            saveState={saveState}
            stats={stats}
          />
        }
      >
        {saveIssue && (
          <div className="flex shrink-0 items-center gap-2 border-b border-border bg-bg-secondary px-4 py-1.5">
            <AlertTriangle size={12} className="shrink-0 text-danger" aria-hidden="true" />
            <span
              className="min-w-0 flex-1 truncate text-xs text-text-secondary"
              title={issueMessage}
            >
              {issueMessage}
            </span>
            {saveIssue.kind === "conflict" ? (
              <>
                <button
                  type="button"
                  className={ISSUE_BUTTON_CLASS}
                  onClick={() => void reloadFromDisk()}
                >
                  {t(lang, "externalReloadSource")}
                </button>
                <button type="button" className={ISSUE_BUTTON_CLASS} onClick={() => void keepMine()}>
                  {t(lang, "externalKeepMine")}
                </button>
              </>
            ) : (
              <>
                <button type="button" className={ISSUE_BUTTON_CLASS} onClick={() => void saveNow()}>
                  {t(lang, "externalRetry")}
                </button>
                <button
                  type="button"
                  className={ISSUE_BUTTON_CLASS}
                  onClick={() => void handleExport()}
                >
                  {t(lang, "exportFile")}
                </button>
              </>
            )}
          </div>
        )}
        <div className="note-body relative flex min-h-0 flex-1 overflow-hidden">
          {outlineOpen && ready && (
            <NoteOutlinePanel
              headings={outline}
              activeLine={outlineActiveLine}
              onSelect={handleOutlineSelect}
              onClose={() => setOutlineOpen(false)}
              lang={lang}
            />
          )}

          <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden" style={{ fontSize }}>
              {ready ? (
                <MarkdownSourceEditor
                  value={mdContent}
                  placeholder={t(lang, "mdPlaceholder")}
                  onChange={handleChange}
                  onHistoryChange={handleHistoryChange}
                  onViewChange={handleViewChange}
                  fontSize={fontSize}
                  fontFamily={editorFontFamily}
                  livePreview={viewMode === "live"}
                  previewEditing={viewMode === "live" && purePreview}
                  onPasteImage={insertImageFile}
                  onInsertTable={handleInsertTable}
                />
              ) : (
                <div className="flex flex-1 items-center justify-center text-xs text-text-muted">
                  {t(lang, "loading")}
                </div>
              )}
            </div>
          </div>
        </div>
      </NoteWindowChrome>
    </div>
  );
}
