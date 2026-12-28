import { lazy, Suspense, useState, useEffect, useCallback, useRef, type CSSProperties } from "react";
import Sidebar from "@/components/Layout/Sidebar";
import ActivityBar from "@/components/Layout/ActivityBar";
import SidebarResizeHandle from "@/components/Layout/SidebarResizeHandle";
import {
  AI_SIDEBAR_WIDTH,
  SIDEBAR_MIN_WIDTH,
  isBelowRightSidebarCollapseThreshold,
  isBelowSidebarCollapseThreshold,
  resolveRightSidebarWidth,
  resolveSidebarWidth,
} from "@/components/Layout/sidebarLayout";
import {
  ACTIVITY_BAR_WIDTH,
  getShellMetrics,
  leftSidebarOffset,
  rightSidebarLimit,
} from "@/components/Layout/shellLayout";
import TitleBar from "@/components/Layout/TitleBar";
import NoteTabBar from "@/components/Layout/NoteTabBar";
import { useUpdateController } from "@/hooks/useUpdateController";
import TodoView from "@/components/Todo/TodoView";
import TodoSidebar from "@/components/Todo/TodoSidebar";
import NoteEditor from "@/components/Editor/NoteEditor";
import LinkedFoldersPage from "@/components/LinkedFolders/LinkedFoldersPage";
import LocalDocView from "@/components/LinkedFolders/LocalDocView";
import AiSidebar from "@/components/AI/AiSidebar";
import PluginSidebar from "@/components/Plugin/PluginSidebar";
import InstallPermissionPrompt from "@/components/Plugin/InstallPermissionPrompt";
import PluginDetail from "@/components/Plugin/PluginDetail";
import CommandPalette from "@/components/Layout/CommandPalette";
import ToastHost from "@/components/ToastHost";
import PanelErrorBoundary from "@/components/PanelErrorBoundary";
import { usePluginStore } from "@/plugin/store";
import { activateStartupPlugins, deactivateAllPlugins } from "@/plugin/headless";
import { useAiStore } from "@/stores/aiStore";
import SettingsModal, { type SettingsSection } from "@/components/Settings/SettingsModal";
import AboutModal from "@/components/Settings/AboutModal";
import AuthModal from "@/components/Auth/AuthModal";
import PasswordRecoveryModal from "@/components/Auth/PasswordRecoveryModal";
import WorkspaceRemovalNotifier from "@/components/Workspace/WorkspaceRemovalNotifier";
import LoadingText from "@/components/LoadingText";
import { useTodoStore } from "@/stores/todoStore";
import { useNoteStore, UNCATEGORIZED_CATEGORY_ID } from "@/stores/noteStore";
import { useTabStore } from "@/stores/tabStore";
import { useLinkedFoldersStore } from "@/stores/linkedFoldersStore";
import { isDocDirty, useLocalDocsStore } from "@/stores/localDocsStore";
import { parseLocalKey } from "@/utils/linkedFolders/paths";
import { useFontStore } from "@/stores/fontStore";
import { useSettingsStore, deriveGlassEditorTint, GLASS_RAIL_DARKEN, GLASS_READABILITY_FLOOR } from "@/stores/settingsStore";
import { useAuthStore } from "@/stores/authStore";
import type { CustomColors, AppShortcuts, AutoSaveInterval } from "@/stores/settingsStore";
import {
  loadTodos,
  saveTodos,
  loadTodoLists,
  saveTodoLists,
  loadNoteList,
  saveNoteIndex,
  flushNoteIndexWrites,
  takeNoteIndexRecoveryNotice,
  loadSavedFonts,
  saveFontList,
  saveNoteContent,
  loadNoteContent,
  loadSettings,
  saveSettings,
  flushSettingsWrites,
  loadIconData,
  getImageNeedDirectory,
  resolveCustomBackground,
  purgeExpiredNoteTrash,
  loadUiState,
  saveUiState,
  getStorageLocation,
  cleanupUnusedImageAttachments,
} from "@/utils/storage";
import { applyTheme, resolvedBackgroundHex } from "@/utils/theme";
import { noteIndexFingerprint } from "@/utils/noteIndexFingerprint";
import AppDialog from "@/components/AppDialog";
import { alertDialog } from "@/stores/dialogStore";
import { openTileWindow } from "@/utils/tile";
import { applyShortcuts } from "@/utils/shortcutManager";
import { refreshAnnouncements } from "@/utils/announcements";
import { refreshChangelog } from "@/utils/changelog";
import { exportNoteFile } from "@/utils/exportNote";
import { NOTE_WINDOW_APPEARANCE_EVENT, NOTE_WINDOW_RETURN_EVENT } from "@/utils/noteWindow";
import { PASSWORD_RECOVERY_REDIRECT_URL } from "@/utils/supabase";
import { t, tWithParams } from "@/utils/i18n";
import { toast } from "@/stores/toastStore";
import { flushActiveNote } from "@/utils/noteFlush";
import {
  EXTERNAL_ADD_EVENT,
  EXTERNAL_OPEN_EVENT,
  addToNotebook,
  openExternalPath,
  takeLaunchFiles,
  type ExternalNoteInfo,
} from "@/utils/externalNotes";
import { CANVAS_OPEN_NOTE_EVENT } from "@/utils/canvasRefs";
import { open } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { listen, emit, type UnlistenFn } from "@tauri-apps/api/event";
import type { Todo, Note, NoteCategory, ViewType } from "@/types";

const COLLAPSED_WIDTH = 0;
const loadWorkspaceView = () => import("@/components/Workspace/WorkspaceView");
const loadWorkspaceSidebar = () => import("@/components/Workspace/WorkspaceSidebar");
const WorkspaceView = lazy(loadWorkspaceView);
const WorkspaceSidebar = lazy(loadWorkspaceSidebar);
// The graph page pulls in `react-force-graph-2d` (~250 kB) and only the graph
// view needs it, so it must not be in the first chunk: a note-taking app that
// pays for a force-directed graph on cold start would be a regression for every
// user who never opens it.
const loadGraphPage = () => import("@/components/Graph/GraphPage");
const GraphPage = lazy(loadGraphPage);
// The only module that pulls TipTap/ProseMirror (canvas rich-text shapes).
// A user who never opens the canvas must not pay for that parser on cold
// start, so the canvas lives in its own chunk and loads on first entry.
const loadCanvasView = () => import("@/components/Canvas/CanvasView");
const CanvasView = lazy(loadCanvasView);
type ResizableSidebar = "notebook" | "ai";
const handledPasswordRecoveryUrls = new Set<string>();

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Off-screen print sheet lives in `utils/exportNote.ts`: export is shared with
 * the detached note window, which must not grow a second copy of that contract.
 */

export default function App() {
  const [currentView, setCurrentView] = useState<ViewType>("note");
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Section the settings modal should land on; `openSettings` sets it. */
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("basic");
  const openSettings = (section: SettingsSection = "basic") => {
    setSettingsSection(section);
    setSettingsOpen(true);
  };
  const [aboutOpen, setAboutOpen] = useState(false);
  const [linkedPageOpen, setLinkedPageOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_MIN_WIDTH);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [aiSidebarWidth, setAiSidebarWidth] = useState(AI_SIDEBAR_WIDTH);
  // Mirrors resizingSidebar as state so the resize handle stays mounted while a
  // drag crosses the collapse threshold (see SIDEBAR_COLLAPSE_THRESHOLD).
  const [resizingSidebarState, setResizingSidebarState] = useState<ResizableSidebar | null>(null);
  // Collapsing must not snap the sidebar away in a single frame. The class is
  // raised in the same commit as the width flip, then dropped once the CSS
  // transition has finished so ordinary dragging stays instant.
  const [collapseAnimating, setCollapseAnimating] = useState(false);
  const [customBackgroundUrl, setCustomBackgroundUrl] = useState<string | null>(null);
  // Shell margin and gutter flip at a single breakpoint; keeping them in state
  // lets the inline CSS variables follow the window without a CSS-only path.
  const [shell, setShell] = useState(() => getShellMetrics(
    typeof document === "undefined" ? 1200 : document.documentElement.clientWidth,
  ));
  const appRootRef = useRef<HTMLDivElement>(null);
  const resizingSidebar = useRef<ResizableSidebar | null>(null);
  const collapseAnimTimer = useRef<number | null>(null);

  const todos = useTodoStore((s) => s.todos);
  const todoLists = useTodoStore((s) => s.lists);
  const activeTodoListId = useTodoStore((s) => s.activeListId);
  const loadTodoData = useTodoStore((s) => s.loadTodoData);

  const notes = useNoteStore((s) => s.notes);
  const categories = useNoteStore((s) => s.categories);
  const activeNoteId = useNoteStore((s) => s.activeNoteId);
  const activeCategoryId = useNoteStore((s) => s.activeCategoryId);
  const addNote = useNoteStore((s) => s.addNote);
  const loadNotesState = useNoteStore((s) => s.loadNotes);
  const setActiveCategoryId = useNoteStore((s) => s.setActiveCategoryId);

  const tabs = useTabStore((s) => s.tabs);
  const tabsHydrated = useTabStore((s) => s.hydrated);
  const pruneMissingTabs = useTabStore((s) => s.pruneMissing);
  const restoreTabs = useTabStore((s) => s.restoreTabs);
  const restoreLocalTabs = useTabStore((s) => s.restoreLocalTabs);
  const activeLocalId = useTabStore((s) => s.activeLocalId);

  const fonts = useFontStore((s) => s.fonts);
  const loadFontsState = useFontStore((s) => s.loadFonts);

  const theme = useSettingsStore((s) => s.theme);
  const lang = useSettingsStore((s) => s.lang);
  const customColors = useSettingsStore((s) => s.customColors);
  const customBackground = useSettingsStore((s) => s.customBackground);
  const savedPresets = useSettingsStore((s) => s.savedPresets);
  const shortcuts = useSettingsStore((s) => s.shortcuts);
  const autoSaveInterval = useSettingsStore((s) => s.autoSaveInterval);
  const stickyOpacity = useSettingsStore((s) => s.stickyOpacity);
  const trashRetentionDays = useSettingsStore((s) => s.trashRetentionDays);
  const showWorkspaceHighlights = useSettingsStore((s) => s.showWorkspaceHighlights);
  const alwaysOnTop = useSettingsStore((s) => s.alwaysOnTop);
  const pluginsDisabled = useSettingsStore((s) => s.pluginsDisabled);
  const editorFontFamily = useSettingsStore((s) => s.editorFontFamily);
  const announcementsEnabled = useSettingsStore((s) => s.announcementsEnabled);
  const sidebarCategoryRatio = useSettingsStore((s) => s.sidebarCategoryRatio);
  const aiSidebarOpen = useAiStore((s) => s.sidebarOpen);
  const expandedFolderIds = useSettingsStore((s) => s.expandedFolderIds);
  const glassEnabled = useSettingsStore((s) => s.glassEnabled);
  const glassBlur = useSettingsStore((s) => s.glassBlur);
  const glassTint = useSettingsStore((s) => s.glassTint);
  const glassSaturate = useSettingsStore((s) => s.glassSaturate);
  const glassBlurBg = useSettingsStore((s) => s.glassBlurBg);
  const glassTintBg = useSettingsStore((s) => s.glassTintBg);
  const glassSaturateBg = useSettingsStore((s) => s.glassSaturateBg);
  const loadSettingsState = useSettingsStore((s) => s.loadSettings);
  const initializeAuth = useAuthStore((s) => s.initialize);
  const autoLoginLoading = useAuthStore((s) => s.autoLoginLoading);
  const authUser = useAuthStore((s) => s.user);
  const handlePasswordRecoveryUrl = useAuthStore((s) => s.handlePasswordRecoveryUrl);

  useEffect(() => {
    void initializeAuth();
  }, [initializeAuth]);

  useEffect(() => {
    if (!isTauri()) return;

    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    const handleUrls = (urls: string[]) => {
      for (const url of urls) {
        if (!url.toLowerCase().startsWith(PASSWORD_RECOVERY_REDIRECT_URL)) continue;
        if (handledPasswordRecoveryUrls.has(url)) continue;
        handledPasswordRecoveryUrls.add(url);
        setAuthOpen(false);
        void handlePasswordRecoveryUrl(url);
      }
    };

    const initializeDeepLinks = async () => {
      const stopListening = await onOpenUrl(handleUrls);
      if (disposed) {
        stopListening();
        return;
      }
      unlisten = stopListening;
      const urls = await getCurrent();
      if (!disposed && urls) handleUrls(urls);
    };

    void initializeDeepLinks()
      .catch((error) => {
        console.error("Failed to initialize password recovery deep links:", error);
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [handlePasswordRecoveryUrl]);

  // Warm the lightweight workspace shell after the first render. The heavy
  // collaborative editor is loaded separately only when a document is opened.
  useEffect(() => {
    void loadWorkspaceView();
    void loadWorkspaceSidebar();
  }, []);

  // Load data on mount
  useEffect(() => {
    const init = async () => {
      try {
        // A relocated data directory can be missing (unplugged drive). Say so
        // instead of showing a convincing empty notebook.
        const storage = await getStorageLocation();
        if (!storage.available) {
          const uiLang = useSettingsStore.getState().lang;
          void alertDialog({
            title: t(uiLang, "settingsStorage"),
            body: tWithParams(uiLang, "storageUnavailable", { path: storage.path }),
            confirmLabel: t(uiLang, "dialogConfirm"),
            tone: "danger",
          });
        }
        await getImageNeedDirectory().catch((error) => {
          console.warn("Failed to prepare img-need directory:", error);
          return null;
        });
        const [savedTodos, savedTodoLists, savedNotes, savedFonts, savedSettings, savedUiState] =
          await Promise.all([
            loadTodos<Todo>(),
            loadTodoLists(),
            loadNoteList(),
            loadSavedFonts(),
            loadSettings(),
            loadUiState(),
          ]);
        const savedLang = (savedSettings as { lang?: string }).lang === "en" ? "en" : "zh";
        loadTodoData(savedTodos, savedTodoLists, t(savedLang, "defaultTodoList"));
        if (savedNotes.notes.length > 0 || savedNotes.categories.length > 0) {
          loadNotesState(savedNotes.notes as Note[], savedNotes.categories);
        }
        // Restore the tab strip only from notes that still exist on disk. Preview
        // tabs were never persisted, so every restored tab is a pinned one.
        restoreTabs(
          savedUiState.tabs.map((tab) => tab.id),
          savedUiState.activeId,
          savedNotes.notes.map((note) => note.id),
        );
        // Linked folders: load the registry first (so restored local tabs know
        // each folder's read-only flag), then restore local tabs and re-read
        // their buffers. A registry failure never touches built-in notes; the
        // error surfaces in Folder management.
        await useLinkedFoldersStore.getState().load();
        const localTabIds = (savedUiState.localTabs ?? []).filter(
          (id): id is string => typeof id === "string",
        );
        restoreLocalTabs(localTabIds, savedUiState.activeLocalTab ?? null);
        for (const key of localTabIds) {
          const parsed = parseLocalKey(key);
          if (!parsed) continue;
          const folder = useLinkedFoldersStore
            .getState()
            .folders.find((item) => item.id === parsed.folderId);
          void useLocalDocsStore.getState().openByKey(key, folder?.readOnly ?? false);
        }
        if (savedFonts.length > 0) loadFontsState(savedFonts);
        loadSettingsState(savedSettings as {
          theme?: "dark" | "blue" | "floral" | "green" | "paper" | "ink" | "custom";
          lang?: "zh" | "en";
          customColors?: CustomColors | null;
          customBackground?: string | null;
          savedPresets?: { name: string; colors: CustomColors }[];
          shortcuts?: AppShortcuts;
          autoSaveInterval?: AutoSaveInterval;
          stickyOpacity?: number;
          trashRetentionDays?: number;
          showWorkspaceHighlights?: boolean;
          alwaysOnTop?: boolean;
          sidebarCategoryRatio?: number | null;
          expandedFolderIds?: string[] | null;
          glassEnabled?: boolean;
          glassBlur?: number;
          glassTint?: number;
          glassSaturate?: number;
          glassBlurBg?: number;
          glassTintBg?: number;
          glassSaturateBg?: number;
          editorFontFamily?: string;
          pluginsDisabled?: boolean;
        });

        // Drop recycle-bin entries that outlived the configured retention window.
        await purgeExpiredNoteTrash();

        // Load custom app icon, fallback to default icon
        const iconData = await loadIconData();
        const iconToSet = iconData ?? await (async () => {
          try {
            const res = await fetch('/default-icon.png');
            if (res.ok) return new Uint8Array(await res.arrayBuffer());
          } catch { /* ignore */ }
          return null;
        })();
        if (iconToSet) {
          try {
            await getCurrentWindow().setIcon(iconToSet);
          } catch { /* ignore setIcon errors on unsupported platforms */ }
        }

        savedFonts.forEach((f) => {
          if (f.path) {
            const style = document.createElement("style");
            style.textContent = `@font-face { font-family: '${f.family}'; src: url('${f.path}'); }`;
            document.head.appendChild(style);
          }
        });
        setInitialized(true);
      } catch (e) {
        console.error("Init failed:", e);
      }
    };
    init();
  }, []); // eslint-disable-line

  /**
   * Files opened from Explorer ("打开方式 → Qing Notepad").
   *
   * The note window cannot add itself to the notebook: `notes/index.json` has a
   * single writer (this window's autosave effect), and a second writer would let
   * two concurrent saves overwrite each other's entry. So the detached window
   * only commits to a Rust queue, and this window performs the import.
   *
   * Three drain triggers, because the renderer may be at any stage when the
   * path arrives: mount (cold start finished loading), the Rust events (warm
   * start), and window focus ("返回主软件" focuses this window as its last step,
   * so an event that raced the listener still resolves). Drains are serialized
   * through a promise chain; the Rust queues drain atomically, so a duplicate
   * trigger costs one empty call.
   */
  const externalDrainRef = useRef<Promise<void>>(Promise.resolve());
  const drainExternalWork = useCallback(() => {
    externalDrainRef.current = externalDrainRef.current
      .then(async () => {
        for (const file of await takeLaunchFiles()) {
          await openExternalPath(file);
        }
      })
      .catch((error) => {
        console.error("Failed to handle an external markdown file:", error);
      });
  }, []);

  useEffect(() => {
    if (!initialized || !isTauri()) return;

    drainExternalWork();
    const unlistenOpen = listen(EXTERNAL_OPEN_EVENT, () => drainExternalWork());
    // "返回主软件" in a file-backed window: the text is already on disk, so this
    // only adds the index entry (with `sourcePath`) and lands on 未分类笔记.
    const unlistenAdd = listen<ExternalNoteInfo>(EXTERNAL_ADD_EVENT, (event) => {
      void addToNotebook(event.payload)
        .then((result) => {
          if (result.outcome !== "imported") return;
          // An import into a folder the user is not looking at looks like it
          // did nothing.
          setActiveCategoryId(UNCATEGORIZED_CATEGORY_ID);
          setCurrentView("note");
        })
        .catch((error) => console.error("Failed to add the external note:", error));
    });
    // 返回主软件 from a detached window. An already-indexed note has no import
    // step, so focusing the window is all that used to happen and whatever the
    // user had open stayed in front. Land on the note they were editing.
    const unlistenReturn = listen<{ noteId: string }>(NOTE_WINDOW_RETURN_EVENT, (event) => {
      const returnedId = event.payload?.noteId;
      if (!returnedId) return;
      const store = useNoteStore.getState();
      const note = store.notes.find((item) => item.id === returnedId);
      if (!note) return;
      store.setActiveCategoryId(note.categoryId ?? UNCATEGORIZED_CATEGORY_ID);
      store.setActiveNoteId(returnedId);
      setCurrentView("note");
    });
    const unlistenFocus = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (payload) drainExternalWork();
    });

    return () => {
      unlistenOpen.then((fn) => fn());
      unlistenAdd.then((fn) => fn());
      unlistenReturn.then((fn) => fn());
      unlistenFocus.then((fn) => fn());
    };
  }, [drainExternalWork, initialized, setActiveCategoryId, setCurrentView]);

  // 更新链路的唯一挂载点：启动查一次、回到前台按 1h 限频重查、把下载进度写回 store。
  // 启动弹窗已下线，发现新版本只体现在标题栏的徽标上（decisions-updater.md D7/D11）。
  useUpdateController(initialized);

  // Plugin runtime. Reading the install list is cheap; starting a worker is
  // not, so only plugins that declared `onStartup` are activated here. Five
  // installed plugins without that event cost zero at launch.
  useEffect(() => {
    if (!initialized) return;
    let cancelled = false;
    void usePluginStore
      .getState()
      .hydrate()
      .then(() => {
        if (!cancelled) void activateStartupPlugins(usePluginStore.getState().installed);
      })
      .catch((error) => {
        // A wedged store must not leave the page silently empty.
        console.error("Failed to initialise the plugin store:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [initialized]);

  // Entering the extensions page re-reads both columns. The install list is a
  // local directory read; the index call is deliberately *not* forced: Rust
  // answers from its 24 h cache without a network round-trip, so hopping
  // between views stays free, while a window left open for days still picks up
  // a newer index the next time the page is opened.
  useEffect(() => {
    if (currentView !== "plugins") return;
    const plugins = usePluginStore.getState();
    void plugins.refreshInstalled();
    void plugins.refreshIndex(false);
  }, [currentView]);

  // The settings kill switch has to stop live workers, not just refuse new
  // calls: a disabled plugin must not keep a channel into the host.
  useEffect(() => {
    if (pluginsDisabled) deactivateAllPlugins();
  }, [pluginsDisabled]);

  // Keep the tab strip in step with the note list: a deleted note drops its tab,  // and any note opened through a non-tab entry point (new note button, tray,
  // global shortcut) joins the strip instead of opening invisibly.
  useEffect(() => {
    if (!tabsHydrated) return;
    pruneMissingTabs(notes.map((note) => note.id));
    if (!activeNoteId) return;
    if (!notes.some((note) => note.id === activeNoteId)) return;
    if (tabs.some((tab) => tab.id === activeNoteId)) return;
    useTabStore.getState().openTab(activeNoteId, { preview: false });
  }, [notes, activeNoteId, tabs, tabsHydrated, pruneMissingTabs]);

  // Persist the session. Preview tabs are deliberately excluded: they represent
  // a note the user merely glanced at, not one they committed to.
  useEffect(() => {
    if (!tabsHydrated) return;
    const timer = window.setTimeout(() => {
      const pinned = tabs.filter((tab) => !tab.preview);
      const builtinPinnedIds = pinned.filter((tab) => tab.source !== "local").map((tab) => tab.id);
      const localPinnedIds = pinned.filter((tab) => tab.source === "local").map((tab) => tab.id);
      void saveUiState({
        tabs: builtinPinnedIds.map((id) => ({ id })),
        activeId: activeNoteId && builtinPinnedIds.includes(activeNoteId) ? activeNoteId : null,
        localTabs: localPinnedIds,
        activeLocalTab: activeLocalId && localPinnedIds.includes(activeLocalId) ? activeLocalId : null,
      });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [tabs, activeNoteId, activeLocalId, tabsHydrated]);

  // Last colour handed to the native window. A ref, not state: it has to survive
  // re-renders without ever scheduling one.
  const windowBgRef = useRef<string | null>(null);

  // Apply theme class to document
  useEffect(() => {
    applyTheme(theme, customColors);

    // The undecorated window is painted by Tauri itself before any CSS runs, so
    // it needs this theme's background in order to stop flashing white on the
    // *next* launch. One IPC per committed change; the ref is what keeps an
    // ordinary re-render, or a drag of the same palette, from repeating it.
    if (!isTauri()) return;
    const hex = resolvedBackgroundHex();
    if (!hex || hex === windowBgRef.current) return;
    windowBgRef.current = hex;
    void invoke("set_window_background", { hex }).catch((error) => {
      console.error("Failed to persist window background:", error);
    });
  }, [theme, customColors]);

  // Track the shell breakpoint. One frame per resize burst is enough: the only
  // outputs are the margin, the gutter and the variables derived from them.
  useEffect(() => {
    let frame: number | null = null;
    const syncShell = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        const next = getShellMetrics(document.documentElement.clientWidth);
        setShell((prev) => (prev.pad === next.pad && prev.gutter === next.gutter ? prev : next));
      });
    };
    syncShell();
    window.addEventListener("resize", syncShell);
    return () => {
      window.removeEventListener("resize", syncShell);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    if (!initialized) return;
    void getCurrentWindow().setAlwaysOnTop(alwaysOnTop).catch((error) => {
      console.error("Failed to update always-on-top state:", error);
    });
  }, [alwaysOnTop, initialized]);

  useEffect(() => {
    let cancelled = false;
    if (!customBackground) {
      setCustomBackgroundUrl(null);
      return;
    }
    resolveCustomBackground(customBackground)
      .then((path) => {
        if (!cancelled) setCustomBackgroundUrl(path ? convertFileSrc(path) : null);
      })
      .catch((error) => {
        console.error("Failed to resolve custom background:", error);
        if (!cancelled) setCustomBackgroundUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [customBackground]);

  // Auto-save settings
  useEffect(() => {
    if (initialized) {
      saveSettings({
        theme,
        lang,
        customColors,
        customBackground,
        savedPresets,
        shortcuts,
        autoSaveInterval,
        stickyOpacity,
        trashRetentionDays,
        showWorkspaceHighlights,
        alwaysOnTop,
        sidebarCategoryRatio,
        expandedFolderIds,
        glassEnabled,
        glassBlur,
        glassTint,
        glassSaturate,
        glassBlurBg,
        glassTintBg,
        glassSaturateBg,
        editorFontFamily,
        pluginsDisabled,
        announcementsEnabled,
      }).catch((error) => {
        console.warn("Failed to save settings:", error);
      });
    }
  }, [
    theme,
    lang,
    customColors,
    customBackground,
    savedPresets,
    shortcuts,
    autoSaveInterval,
    stickyOpacity,
    trashRetentionDays,
    showWorkspaceHighlights,
    alwaysOnTop,
    sidebarCategoryRatio,
    expandedFolderIds,
    glassEnabled,
    glassBlur,
    glassTint,
    glassSaturate,
    glassBlurBg,
    glassTintBg,
    glassSaturateBg,
    editorFontFamily,
    pluginsDisabled,
    announcementsEnabled,
    initialized,
  ]);

  // Purging on change keeps a shortened retention window immediately effective.
  useEffect(() => {
    if (initialized) void purgeExpiredNoteTrash();
  }, [trashRetentionDays, initialized]);

  // Orphaned image attachments are collected once, when the app is idle.
  //
  // This used to run after every autosave, which meant reading every note body
  // and stat-ing every image on an autosave timer (cost grew with the library).
  // Startup-only is enough: an image that becomes unused mid-session is collected
  // on the next launch, and the delete paths (`deleteNoteFile`, `moveNoteToTrash`)
  // still clean up their own note's images immediately.
  useEffect(() => {
    if (!initialized) return;
    const cleanup = () => {
      void cleanupUnusedImageAttachments();
    };
    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (idleWindow.requestIdleCallback) {
      const handle = idleWindow.requestIdleCallback(cleanup, { timeout: 20_000 });
      return () => idleWindow.cancelIdleCallback?.(handle);
    }
    const timer = window.setTimeout(cleanup, 5_000);
    return () => window.clearTimeout(timer);
  }, [initialized]);

  // Announcement + changelog feeds, idle pass - trigger (2) of decision D4:
  // one attempt three seconds after the first paint, never part of `init()`.
  // Both feeds share the switch, the 1h TTL and the single-flight pattern;
  // each module keeps its own cooldown, so whichever surface opens first
  // performs the request and the idle pass becomes a no-op.
  useEffect(() => {
    if (!initialized || !announcementsEnabled) return;
    const timer = window.setTimeout(() => {
      void refreshAnnouncements(lang);
      void refreshChangelog(lang);
    }, 3_000);
    return () => window.clearTimeout(timer);
  }, [initialized, announcementsEnabled, lang]);

  // Auto-save todos
  useEffect(() => {
    if (initialized) saveTodos(todos);
  }, [todos, initialized]);

  // A canvas reference node cannot switch views on its own: it announces the
  // note it points at and the shell owns the routing.
  useEffect(() => {
    const handleOpenNoteFromCanvas = (event: Event) => {
      const noteId = (event as CustomEvent<string>).detail;
      if (!noteId) return;
      setCurrentView("note");
    };
    window.addEventListener(CANVAS_OPEN_NOTE_EVENT, handleOpenNoteFromCanvas);
    return () => window.removeEventListener(CANVAS_OPEN_NOTE_EVENT, handleOpenNoteFromCanvas);
  }, []);

  useEffect(() => {
    if (initialized) saveTodoLists({ lists: todoLists, activeListId: activeTodoListId });
  }, [todoLists, activeTodoListId, initialized]);

  // Auto-save note index — metadata only.
  //
  // The editor writes `content` into the note store on every keystroke, so this
  // effect runs per character. Saving each time meant ~7 file operations per
  // key. The fingerprint covers exactly what the index stores, minus `updatedAt`
  // (updateNote bumps it on every keystroke, so including it would disable the
  // check entirely). The timestamp therefore lags until the next metadata edit,
  // which no reader depends on.
  //
  // The fingerprint is recorded only after a write succeeds: a failed write
  // must stay dirty so it is retried (exponential backoff, capped) instead of
  // being marked saved and silently lost on restart. Only one write runs at a
  // time; state changes during a write are coalesced into one follow-up write.
  const indexSaveStateRef = useRef<{ notes: Note[]; categories: NoteCategory[] }>({
    notes: [],
    categories: [],
  });
  const savedIndexFingerprintRef = useRef<string | null>(null);
  const indexSaveRunningRef = useRef(false);
  const indexSaveRetryTimerRef = useRef<number | null>(null);
  const indexSaveRetryAttemptRef = useRef(0);
  const indexSaveFailureNotifiedRef = useRef(false);
  const langRef = useRef(lang);
  useEffect(() => {
    langRef.current = lang;
  }, [lang]);

  const clearIndexRetryTimer = useCallback(() => {
    if (indexSaveRetryTimerRef.current !== null) {
      window.clearTimeout(indexSaveRetryTimerRef.current);
      indexSaveRetryTimerRef.current = null;
    }
  }, []);

  const drainIndexSave = useCallback(async (): Promise<void> => {
    // A running loop re-reads `indexSaveStateRef` after every await, so it will
    // pick up the newest snapshot on its own.
    if (indexSaveRunningRef.current) return;
    indexSaveRunningRef.current = true;
    clearIndexRetryTimer();
    try {
      for (;;) {
        const { notes: latestNotes, categories: latestCategories } = indexSaveStateRef.current;
        const fingerprint = noteIndexFingerprint(latestNotes, latestCategories);
        if (savedIndexFingerprintRef.current === fingerprint) break;
        const index = latestNotes.map(({ id, title, tags, categoryId, sourcePath, pinned, order, createdAt, updatedAt }) => ({
          id, title, tags, categoryId, sourcePath, pinned, order, createdAt, updatedAt,
        }));
        try {
          await saveNoteIndex(index, latestCategories);
        } catch (error) {
          console.warn("Failed to save the note index:", error);
          if (!indexSaveFailureNotifiedRef.current) {
            indexSaveFailureNotifiedRef.current = true;
            toast(t(langRef.current, "noteIndexSaveFailed"), "danger");
          }
          indexSaveRetryAttemptRef.current += 1;
          const delay = Math.min(800 * 2 ** (indexSaveRetryAttemptRef.current - 1), 10_000);
          clearIndexRetryTimer();
          indexSaveRetryTimerRef.current = window.setTimeout(() => {
            indexSaveRetryTimerRef.current = null;
            void drainIndexSave();
          }, delay);
          break;
        }
        savedIndexFingerprintRef.current = fingerprint;
        indexSaveFailureNotifiedRef.current = false;
        indexSaveRetryAttemptRef.current = 0;
      }
    } finally {
      indexSaveRunningRef.current = false;
    }
  }, [clearIndexRetryTimer]);

  useEffect(() => {
    if (!initialized) return;
    indexSaveStateRef.current = { notes, categories };
    void drainIndexSave();
  }, [notes, categories, initialized, drainIndexSave]);

  // Only reached when boot fell back to `index.backup.json`; consume once.
  useEffect(() => {
    if (!initialized) return;
    if (takeNoteIndexRecoveryNotice()) {
      toast(t(lang, "noteIndexRecoveredFromBackup"), "info");
    }
  }, [initialized, lang]);

  // Auto-save fonts
  useEffect(() => {
    if (initialized) {
      const customFonts = fonts.filter((f) => f.path !== "");
      saveFontList(customFonts);
    }
  }, [fonts, initialized]);

  // Listen for pin-current-note shortcut from Rust backend
  useEffect(() => {
    const unlisten = listen("pin-current-note", () => {
      const currentNoteId = useNoteStore.getState().activeNoteId;
      if (currentNoteId) {
        openTileWindow(currentNoteId);
      }
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Apply global shortcuts (re-register when shortcuts change)
  useEffect(() => {
    if (initialized) {
      applyShortcuts(shortcuts);
    }
  }, [shortcuts, initialized]);

  // Ctrl+W closes the active note tab.
  //
  // This is a window-scoped keydown listener on purpose. `shortcutManager`
  // registers through @tauri-apps/plugin-global-shortcut, which is system-wide:
  // routing Ctrl+W there would take the combination away from every other
  // application on the machine.
  useEffect(() => {
    // The tab strip only exists in the note view; closing a note tab while the
    // user is looking at the todo list or the canvas would be an invisible edit.
    if (currentView !== "note") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const isCloseShortcut =
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        (event.key.toLowerCase() === "w" || event.code === "KeyW");
      if (!isCloseShortcut) return;

      // Browsers ignore auto-repeat for tab closing; honouring it here would
      // walk the strip and close every tab while the key is held down.
      if (event.repeat) return;
      // Never interrupt an active IME composition.
      if (event.isComposing) return;

      event.preventDefault();

      // A dialog or an open tab menu owns the keystroke. Closing the note
      // behind it would leave the popup pointing at a tab that is gone.
      if (document.querySelector('[aria-modal="true"], [data-shortcut-blocker]')) return;

      // One rule, no last-tab exception: closing the final tab leaves the
      // documented empty state instead of hiding the window.
      const tabState = useTabStore.getState();
      if (tabState.activeLocalId) {
        const doc = useLocalDocsStore.getState().docs[tabState.activeLocalId];
        if (
          doc
          && isDocDirty(doc)
          && !window.confirm(t(useSettingsStore.getState().lang, "linkedCloseDirtyConfirm"))
        ) {
          return;
        }
        useLocalDocsStore.getState().closeDoc(tabState.activeLocalId);
        return;
      }
      const { activeNoteId } = useNoteStore.getState();
      if (activeNoteId) tabState.closeTab(activeNoteId);
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [currentView]);

  // Sync theme to tile windows when it changes
  useEffect(() => {
    if (initialized) {
      emit("tile-theme-sync", { theme, customColors });
      emit("sticky:appearance-updated", { theme, customColors, stickyOpacity });
      // Detached note windows draw their own chrome, so they need the language
      // too — a window left open across a language switch must not keep the old
      // menu labels.
      emit(NOTE_WINDOW_APPEARANCE_EVENT, { theme, customColors, lang });
    }
  }, [theme, customColors, stickyOpacity, initialized, lang]);

  // Keep the native tray menu wording in step with the UI language. Runs on
  // startup (lang is restored from settings) and on every language change, so
  // the tray never keeps labels from a previous language.
  useEffect(() => {
    if (!isTauri()) return;
    void invoke("set_tray_language", { lang }).catch(() => {
      // A missing tray (e.g. a stripped build) must never break the UI.
    });
  }, [lang]);

  // Keep every sidebar above the shared minimum without overriding a wider user-set width.
  useEffect(() => {
    if (!initialized) return;
    setSidebarWidth((currentWidth) => Math.max(currentWidth, SIDEBAR_MIN_WIDTH));
  }, [lang, initialized]);

  // Sidebar resize drag
  const rafId = useRef<number | null>(null);
  const latestSidebarWidth = useRef(SIDEBAR_MIN_WIDTH);
  const latestSidebarCollapsed = useRef(false);

  const setSidebarCollapsedState = useCallback((sidebar: ResizableSidebar, collapsed: boolean) => {
    if (sidebar === "ai") {
      // The AI store tracks the panel as open, so collapse maps to closed.
      useAiStore.getState().setSidebarOpen(!collapsed);
    } else {
      setSidebarCollapsed(collapsed);
    }
  }, []);

  // Enable the width transition for one collapse/expand cycle, then turn it off
  // again so the next ordinary drag tracks the pointer without easing.
  const pulseCollapseAnim = useCallback(() => {
    setCollapseAnimating(true);
    if (collapseAnimTimer.current !== null) {
      window.clearTimeout(collapseAnimTimer.current);
    }
    collapseAnimTimer.current = window.setTimeout(() => {
      collapseAnimTimer.current = null;
      setCollapseAnimating(false);
    }, 240);
  }, []);

  useEffect(() => () => {
    if (collapseAnimTimer.current !== null) window.clearTimeout(collapseAnimTimer.current);
  }, []);

  const handleSidebarPointerDown = useCallback((sidebar: ResizableSidebar) => {
    resizingSidebar.current = sidebar;
    setResizingSidebarState(sidebar);
    if (sidebar === "ai") {
      latestSidebarCollapsed.current = !aiSidebarOpen;
      latestSidebarWidth.current = aiSidebarWidth;
    } else {
      latestSidebarCollapsed.current = sidebarCollapsed;
      latestSidebarWidth.current = sidebarWidth;
    }
    appRootRef.current?.classList.add("sidebar-resizing");
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }, [aiSidebarOpen, aiSidebarWidth, sidebarCollapsed, sidebarWidth]);

  useEffect(() => {
    const sidebarProperty = (sidebar: ResizableSidebar) =>
      sidebar === "ai" ? "--ai-sidebar-width" : "--left-sidebar-width";

    const applyWidth = () => {
      rafId.current = null;
      const sidebar = resizingSidebar.current;
      if (!sidebar) return;
      appRootRef.current?.style.setProperty(
        sidebarProperty(sidebar),
        `${latestSidebarWidth.current}px`,
      );
    };

    const syncCollapsed = (sidebar: ResizableSidebar, collapsed: boolean) => {
      latestSidebarCollapsed.current = collapsed;
      pulseCollapseAnim();
      setSidebarCollapsedState(sidebar, collapsed);
      // The shell width is state-driven, so expanding mid-drag would first paint
      // the previous width. Pin the preview width before that render lands.
      if (!collapsed) {
        appRootRef.current?.style.setProperty(
          sidebarProperty(sidebar),
          `${latestSidebarWidth.current}px`,
        );
      }
    };

    const handlePointerMove = (event: PointerEvent) => {
      const sidebar = resizingSidebar.current;
      if (!sidebar) return;
      // Sashes measure from different anchors: the AI one from the window's
      // right edge, the left ones from the sidebar's own start (which now sits
      // one shell margin — and half a gutter — away from the activity bar).
      const viewportWidth = document.documentElement.clientWidth;
      const metrics = getShellMetrics(viewportWidth);
      const collapsing = sidebar === "ai"
        ? isBelowRightSidebarCollapseThreshold(event.clientX, viewportWidth - metrics.pad)
        : isBelowSidebarCollapseThreshold(event.clientX, metrics.pad + ACTIVITY_BAR_WIDTH);
      if (collapsing) {
        // Collapse as soon as the drag crosses the threshold. The stored width is
        // left untouched so expanding returns to the last usable width.
        if (!latestSidebarCollapsed.current) syncCollapsed(sidebar, true);
        return;
      }
      latestSidebarWidth.current = sidebar === "ai"
        ? resolveRightSidebarWidth(event.clientX, rightSidebarLimit(viewportWidth, metrics))
        : resolveSidebarWidth(event.clientX, leftSidebarOffset(metrics));
      if (latestSidebarCollapsed.current) syncCollapsed(sidebar, false);
      if (rafId.current === null) {
        rafId.current = requestAnimationFrame(applyWidth);
      }
    };

    const finishResize = (pointerX?: number) => {
      const sidebar = resizingSidebar.current;
      if (!sidebar) return;
      if (rafId.current !== null) {
        cancelAnimationFrame(rafId.current);
        rafId.current = null;
      }
      const viewportWidth = document.documentElement.clientWidth;
      const metrics = getShellMetrics(viewportWidth);
      const collapsed = pointerX === undefined
        ? latestSidebarCollapsed.current
        : sidebar === "ai"
          ? isBelowRightSidebarCollapseThreshold(pointerX, viewportWidth - metrics.pad)
          : isBelowSidebarCollapseThreshold(pointerX, metrics.pad + ACTIVITY_BAR_WIDTH);
      if (pointerX !== undefined && !collapsed) {
        latestSidebarWidth.current = sidebar === "ai"
          ? resolveRightSidebarWidth(pointerX, rightSidebarLimit(viewportWidth, metrics))
          : resolveSidebarWidth(pointerX, leftSidebarOffset(metrics));
      }
      const width = latestSidebarWidth.current;
      appRootRef.current?.style.setProperty(sidebarProperty(sidebar), `${width}px`);
      resizingSidebar.current = null;
      setResizingSidebarState(null);
      // A quick flick can flip the state on release instead of during the drag.
      if (collapsed !== latestSidebarCollapsed.current) pulseCollapseAnim();
      setSidebarCollapsedState(sidebar, collapsed);
      // A collapsed release must not lower the stored width, otherwise expanding
      // would snap back to the minimum instead of the width the user had chosen.
      if (!collapsed) {
        if (sidebar === "ai") {
          setAiSidebarWidth(width);
        } else {
          setSidebarWidth(width);
        }
      }
      latestSidebarCollapsed.current = collapsed;
      appRootRef.current?.classList.remove("sidebar-resizing");
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };

    const handlePointerUp = (event: PointerEvent) => {
      finishResize(event.clientX);
    };
    const cancelResize = () => finishResize();
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", cancelResize);
    window.addEventListener("blur", cancelResize);
    return () => {
      if (rafId.current !== null) cancelAnimationFrame(rafId.current);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", cancelResize);
      window.removeEventListener("blur", cancelResize);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [pulseCollapseAnim, setSidebarCollapsedState]);

  const handleNewNote = (categoryId?: string | null) => {
    const now = new Date().toISOString();
    const note: Note = {
      id: crypto.randomUUID(),
      title: "",
      content: "",
      tags: [],
      // An explicit folder (from the tree context menu) wins over the selection.
      categoryId: categoryId === undefined ? activeCategoryId : categoryId,
      pinned: false,
      order: 0,
      createdAt: now,
      updatedAt: now,
    };
    addNote(note);
    saveNoteContent(note.id, "");
  };

  const createImportedNote = useCallback(async (filePath: string, savedContent: string) => {
    const fileName = filePath.split(/[\\/]/).pop() || "imported";
    const title = fileName.replace(/\.(md|markdown|txt)$/i, "");
    const now = new Date().toISOString();
    const note: Note = {
      id: crypto.randomUUID(),
      title,
      content: savedContent,
      tags: [],
      categoryId: activeCategoryId,
      pinned: false,
      order: 0,
      createdAt: now,
      updatedAt: now,
    };
    await saveNoteContent(note.id, savedContent);
    addNote(note);
  }, [activeCategoryId, addNote]);

  // Import Markdown and Text files in one picker
  const handleImportTextNotes = useCallback(async () => {
    try {
      const selected = await open({
        filters: [{ name: "Markdown / Text", extensions: ["md", "markdown", "txt"] }],
        multiple: true,
      });
      if (!selected) return;
      const files = Array.isArray(selected) ? selected : [selected];
      let imported = 0;
      for (const filePath of files) {
        const content = await readTextFile(filePath);
        const isTextFile = /\.txt$/i.test(filePath);
        const savedContent = isTextFile
          ? content
            .split(/\n/)
            .map((line) => line ? `<p>${escapeHtml(line)}</p>` : "<p><br></p>")
            .join("\n")
          : content;
        await createImportedNote(filePath, savedContent);
        imported += 1;
      }
      // Only follow the files that actually landed: an empty switch to the note
      // view looks like the import silently failed.
      if (imported > 0) setCurrentView("note");
    } catch (e) {
      console.error("Failed to import text notes:", e);
      const detail = e instanceof Error ? e.message : String(e);
      void alertDialog({
        title: t(lang, "importNote"),
        body: tWithParams(lang, "importFailed", { message: detail }),
        confirmLabel: t(lang, "dialogConfirm"),
        tone: "danger",
      });
    }
  }, [createImportedNote, lang]);

  /**
   * Export a note as a file. `noteId` lets a caller export a specific note — the
   * tab strip's context menu can target a tab that is not the active one — and
   * falls back to the active note for the editor toolbar button.
   */
  const handleExportNote = useCallback(async (noteId?: string) => {
    const targetNoteId = noteId ?? activeNoteId;
    if (!targetNoteId) return;
    const targetNote = notes.find((note) => note.id === targetNoteId);
    if (!targetNote) return;

    // Exporting the note that is open right now must export what is on screen,
    // not the last autosaved revision: flush first, then read the body from
    // disk. The store no longer mirrors keystrokes, so the in-memory copy of any
    // note is only a snapshot — tab switches save the outgoing note, and the
    // active one was just flushed above, so disk is authoritative for both.
    const isActiveNote = targetNoteId === activeNoteId;
    if (isActiveNote) await flushActiveNote(targetNoteId);

    const storedContent = await loadNoteContent(targetNoteId);

    // Dialog, format dispatch and error reporting belong to the shared export
    // module: the detached note window offers the same command.
    await exportNoteFile({ title: targetNote.title, content: storedContent, lang });
  }, [activeNoteId, lang, notes]);

  /**
   * Quit path. Flushes the active note first — the confirmation dialog promises
   * that pending edits reach disk, so the promise has to be real, not aspirational.
   */
  const quittingRef = useRef(false);

  /**
   * Wait for the note index to reach disk before the process exits. Metadata-only
   * edits (delete / rename / reorder) live in memory until this write lands, and
   * the Rust `quit_app` command exits immediately.
   */
  const flushIndexBeforeQuit = useCallback(async () => {
    const store = useNoteStore.getState();
    indexSaveStateRef.current = { notes: store.notes, categories: store.categories };
    clearIndexRetryTimer();
    // Bounded: a retry is attempted immediately, then the quit proceeds even if
    // the disk still refuses — a wedged write must not trap the user in the app.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (indexSaveRunningRef.current) {
        await flushNoteIndexWrites();
      } else {
        await drainIndexSave();
        await flushNoteIndexWrites();
      }
      const { notes: latestNotes, categories: latestCategories } = indexSaveStateRef.current;
      if (savedIndexFingerprintRef.current === noteIndexFingerprint(latestNotes, latestCategories)) break;
      clearIndexRetryTimer();
    }
    clearIndexRetryTimer();
  }, [clearIndexRetryTimer, drainIndexSave]);

  /**
   * Quit path. Flushes the active note first — the confirmation dialog promises
   * that pending edits reach disk, so the promise has to be real, not aspirational.
   * Then flushes the note index and settings before asking Rust to exit; the tray
   * "quit" item routes here too through `app-quit-requested`.
   */
  const handleQuit = useCallback(async () => {
    if (quittingRef.current) return;
    quittingRef.current = true;
    try {
      const noteId = useNoteStore.getState().activeNoteId;
      if (noteId) await flushActiveNote(noteId);
      // Linked-folder documents live in their own store; flush dirty buffers
      // before the process exits so nothing stays only in memory.
      await useLocalDocsStore.getState().flushAll();
      await flushIndexBeforeQuit();
      await flushSettingsWrites();
      await invoke("quit_app");
    } catch (error) {
      quittingRef.current = false;
      console.error("Failed to quit the app:", error);
      const detail = error instanceof Error ? error.message : String(error);
      void alertDialog({
        title: t(lang, "quitApp"),
        body: detail,
        confirmLabel: t(lang, "dialogConfirm"),
        tone: "danger",
      });
    }
  }, [flushIndexBeforeQuit, lang]);

  // Tray "quit" and any other Rust-initiated quit go through the same flush
  // path instead of exiting straight from the tray handler.
  useEffect(() => {
    const unlisten = listen("app-quit-requested", () => {
      void handleQuit();
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [handleQuit]);

  // One left column for every view: the same width and the same collapsed flag
  // follow you from notes to todos to the workspace. The canvas and the graph
  // have no explorer: the graph's vault list and filters live in an overlay
  // inside the canvas instead (§8.4), because the note tree cannot represent
  // vault nodes without inventing ghost notes (§2.1).
  const leftSidebarListVisible = currentView !== "canvas"
    && currentView !== "graph"
    && (currentView !== "workspace" || Boolean(authUser));
  const toggleActiveSidebar = () => {
    setSidebarCollapsed(!sidebarCollapsed);
  };

  // Only the values currently in force are written, so the stylesheet never has
  // to branch on "is there a wallpaper?" — that keeps every glass rule at one
  // specificity level.
  const hasBackground = Boolean(customBackgroundUrl);
  // The shell is two depths everywhere, not just behind a wallpaper: the rails
  // are the solid notch, the main card sits one step lighter so the backdrop
  // reads through the middle. Everything is derived from the rail tint, so the
  // split survives a slider drag instead of living in two separate settings.
  //
  // The editor used to be pinned at >= 92 without a wallpaper ("nothing to see
  // through"), and that is exactly what made the blur and saturation sliders
  // look broken: a backdrop-filter only shows as much of the blurred backdrop as
  // (1 - tint) allows, so at 92 the effect was 8% of a nearly flat wash -
  // measured indistinguishable from blur 0. Deriving it here instead puts the
  // big card at 60 by default, which is where the two sliders become visible.
  const sideTint = hasBackground ? glassTintBg : glassTint;
  const editorTint = deriveGlassEditorTint(sideTint);
  const dialogTint = Math.max(hasBackground ? glassTintBg : glassTint, 88);
  // Below the floor the composited panel is too transparent for the muted tier
  // to clear 4.5:1. Promote the tier rather than clamping the slider: the user
  // keeps the full range, and only the weakest text level collapses into
  // secondary. Keyed on the *most transparent* surface in play - behind a
  // wallpaper the main card sits ~20 points under the rails, and that card is
  // where the body text lives. See `.app-root[data-contrast="boost"]`.
  const contrastBoost = Math.min(sideTint, editorTint) < GLASS_READABILITY_FLOOR;
  const appStyle = {
    "--left-sidebar-width": `${sidebarWidth}px`,
    "--ai-sidebar-width": `${aiSidebarWidth}px`,
    "--glass-blur": String(hasBackground ? glassBlurBg : glassBlur),
    "--glass-saturate": String(hasBackground ? glassSaturateBg : glassSaturate),
    "--glass-tint-side": String(sideTint),
    "--glass-tint-editor": String(editorTint),
    // Dialogs keep their near-opaque floor regardless of the rail tint: they are
    // transient surfaces stacked over the app, not part of the depth ladder.
    "--glass-tint-dialog": String(dialogTint),
    "--glass-panel-side": hasBackground
      ? `color-mix(in srgb, var(--color-bg-sidebar) ${100 - GLASS_RAIL_DARKEN}%, #000)`
      : "var(--color-bg-sidebar)",
    "--glass-tint-light": "60",
    "--shell-pad": `${shell.pad}px`,
    "--shell-gutter": `${shell.gutter}px`,
    "--shell-top-gap": `${shell.topGap}px`,
    backgroundColor: "var(--color-bg-shell)",
    ...(customBackgroundUrl ? {
      backgroundImage: `linear-gradient(color-mix(in srgb, var(--color-bg-primary) 15%, transparent), color-mix(in srgb, var(--color-bg-primary) 15%, transparent)), url(${JSON.stringify(customBackgroundUrl)})`,
      backgroundPosition: "center",
      backgroundRepeat: "no-repeat",
      backgroundSize: "cover",
    } : {}),
  } as CSSProperties;

  return (
    <div
      ref={appRootRef}
      className={`app-root flex flex-col h-screen w-screen overflow-hidden ${customBackgroundUrl ? "app-has-custom-background" : ""}`}
      style={appStyle}
      data-glass={glassEnabled ? "on" : "off"}
      data-contrast={contrastBoost ? "boost" : undefined}
    >
      {/* Custom Title Bar — one help menu only; views live in the activity bar. */}
      <TitleBar
        onOpenAuth={() => setAuthOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenAbout={() => setAboutOpen(true)}
        onQuit={handleQuit}
      />

      {/* Main Content — three floating cards over the shell gutter. The sashes
          between them *are* the gutters, so a card that closes takes its own
          gutter with it. The top edge uses its own `--shell-top-gap` (equal to
          `--shell-pad`) rather than the gutter, so the cards float with the
          same margin on all four sides while the sash width stays untouched. */}
      <div className="flex min-h-0 flex-1 overflow-hidden px-[var(--shell-pad)] pb-[var(--shell-pad)] pt-[var(--shell-top-gap)]">
        {/* ① Left card: the icon rail, plus the explorer column of whichever
            view is open. One surface, no divider - the rail is distinguished by
            hover and selection only. Only the canvas has no explorer yet; the
            signed-out workspace keeps the rail alone because there is nothing
            to list. */}
        <div className="shell-box surface-glass flex h-full flex-shrink-0 overflow-hidden">
          <ActivityBar
            currentView={currentView}
            onViewChange={setCurrentView}
            onOpenSettings={() => setSettingsOpen(true)}
            collapsed={sidebarCollapsed}
            onToggleCollapse={toggleActiveSidebar}
          />
          {leftSidebarListVisible && (
            <>
              {/* Hairline between the rail and the explorer. It is a sibling of
                  the collapsing column, not a border on it, so it can fade out
                  as the column closes instead of lingering at the card edge as a
                  1px stub. */}
              <span
                aria-hidden="true"
                className={`h-full w-px flex-shrink-0 bg-border transition-opacity duration-150 ${
                  sidebarCollapsed && resizingSidebarState !== "notebook" ? "opacity-0" : "opacity-100"
                }`}
              />
              <div
                style={{ width: sidebarCollapsed ? COLLAPSED_WIDTH : "var(--left-sidebar-width)" }}
                className={`sidebar-width-shell h-full flex-shrink-0 overflow-hidden transition-[width] duration-200 ease-in-out${collapseAnimating ? " sidebar-collapse-anim" : ""}`}
              >
                {currentView === "todo" ? (
                  <TodoSidebar  />
                ) : currentView === "workspace" ? (
                  <Suspense fallback={null}>
                    <WorkspaceSidebar />
                  </Suspense>
                ) : currentView === "plugins" ? (
                  <PanelErrorBoundary lang={lang}>
                    <PluginSidebar />
                  </PanelErrorBoundary>
                ) : (
                  <Sidebar
                    currentView={currentView}
                    onViewChange={setCurrentView}
                    onNewNote={handleNewNote}
                    onImportTextNotes={handleImportTextNotes}
                    onExportNote={(noteId) => void handleExportNote(noteId)}
                    collapsed={sidebarCollapsed}
                    onToggleCollapse={toggleActiveSidebar}
                    onOpenSettings={() => setSettingsOpen(true)}
                    onOpenLinkedFoldersPage={() => setLinkedPageOpen(true)}
                  />
                )}
              </div>
            </>
          )}
        </div>

        {/* ② Left sash / gutter. The sash stays mounted while dragging so the
            collapse that happens mid-drag does not remove the element holding
            the pointer. When there is no explorer, or it is collapsed, the gap
            is kept by a plain spacer: the cards must never touch, whatever
            their state. */}
        {leftSidebarListVisible && (!sidebarCollapsed || resizingSidebarState === "notebook") ? (
          <SidebarResizeHandle variant="gutter" onPointerDown={() => handleSidebarPointerDown("notebook")} />
        ) : (
          <div className="w-[var(--shell-gutter)] flex-shrink-0" aria-hidden="true" />
        )}

        {/* ③ Editor card: all four views live here. Only the note view puts the
            tab strip on top of it. */}
        <main className="shell-box surface-glass surface-glass--editor flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {currentView === "todo"
            ? <TodoView />
            : currentView === "workspace"
              ? (
                <Suspense fallback={<div className="flex flex-1 items-center justify-center text-sm text-text-muted"><LoadingText label={t(lang, "authWorking")} /></div>}>
                  <WorkspaceView onOpenAuth={() => setAuthOpen(true)} />
                </Suspense>
              )
              : currentView === "plugins"
                ? (
                  <PanelErrorBoundary lang={lang}>
                    <PluginDetail />
                  </PanelErrorBoundary>
                )
                : currentView === "graph"
                ? (
                  <Suspense fallback={<div className="flex flex-1 items-center justify-center text-sm text-text-muted"><LoadingText label={t(lang, "loading")} /></div>}>
                    <GraphPage setCurrentView={setCurrentView} />
                  </Suspense>
                )
                : currentView === "canvas"
                ? (
                  <Suspense fallback={<div className="flex flex-1 items-center justify-center text-sm text-text-muted"><LoadingText label={t(lang, "loading")} /></div>}>
                    <CanvasView />
                  </Suspense>
                )
                : (
                  <>
                    <NoteTabBar onExportNote={(noteId) => void handleExportNote(noteId)} />
                    {/* The editor keeps a `h-full` root, so it needs a sized
                        parent once the tab strip shares the column with it.
                        The built-in editor stays mounted (hidden) while a
                        linked-folder document is active, so its undo history
                        and selection survive a trip through external notes. */}
                    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                      <div className={`flex min-h-0 flex-1 flex-col overflow-hidden ${activeLocalId ? "hidden" : ""}`}>
                        <NoteEditor onExportNote={() => void handleExportNote()} />
                      </div>
                      {activeLocalId && <LocalDocView docKey={activeLocalId} />}
                    </div>
                  </>
                )}
        </main>
        {/* ④ Right gutter. It exists only while the AI card does, so closing the
            assistant leaves the editor flush against the right margin. Kept
            mounted while dragging so the collapse that happens mid-drag does
            not remove the element holding the pointer. */}
        {(aiSidebarOpen || resizingSidebarState === "ai") && (
          <SidebarResizeHandle variant="gutter" onPointerDown={() => handleSidebarPointerDown("ai")} />
        )}
        {/* ⑤ AI card. The collapse shell only animates the width and clips; the
            card styling sits on the inner panel, which keeps its natural width
            — otherwise the border line would linger at the window edge once the
            shell reached 0, and the chat would reflow during the slide. While
            collapsed the shell is inert so the hidden panel keeps no keyboard
            focus stops. */}
        <div
          inert={aiSidebarOpen ? undefined : true}
          style={{ width: aiSidebarOpen ? "var(--ai-sidebar-width)" : COLLAPSED_WIDTH }}
          className={`sidebar-width-shell h-full flex-shrink-0 overflow-hidden transition-[width] duration-200 ease-in-out${collapseAnimating ? " sidebar-collapse-anim" : ""}`}
        >
          <div className="shell-box surface-glass h-full w-[var(--ai-sidebar-width)]">
            <AiSidebar onOpenSettings={() => openSettings("ai")} />
          </div>
        </div>
      </div>

      <CommandPalette
        onViewChange={setCurrentView}
        onNewNote={handleNewNote}
        onOpenSettings={() => setSettingsOpen(true)}
        onToggleAi={() => useAiStore.getState().setSidebarOpen(!useAiStore.getState().sidebarOpen)}
      />
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onOpenAuth={() => setAuthOpen(true)}
        onOpenPlugins={() => {
          setSettingsOpen(false);
          setCurrentView("plugins");
        }}
        initialSection={settingsSection}
        hasWallpaper={hasBackground}
      />
      <AboutModal open={aboutOpen} onClose={() => setAboutOpen(false)} />
      <AuthModal open={authOpen} onClose={() => setAuthOpen(false)} />
      {linkedPageOpen && (
        <LinkedFoldersPage onClose={() => setLinkedPageOpen(false)} />
      )}
      <PasswordRecoveryModal />
      <AppDialog />
      <ToastHost />
      {/* Install-time permission prompt. Mounted here, not in the plugins view:
          "install from folder" is reachable from every view, and a prompt that
          only exists while the plugins page is open reads as "the button is
          broken". */}
      <InstallPermissionPrompt />
      <WorkspaceRemovalNotifier />
      {autoLoginLoading && (
        <div className="pointer-events-none fixed inset-x-0 top-12 z-[100] flex justify-center px-4">
          <div
            className="rounded-lg border border-border bg-bg-secondary/95 px-4 py-2 text-sm font-medium text-text-primary shadow-lg backdrop-blur-sm"
            role="status"
          >
            <LoadingText label={t(lang, "authAutoSigningIn")} variant="bounce" />
          </div>
        </div>
      )}
    </div>
  );
}
