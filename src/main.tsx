import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import RootErrorBoundary from "./components/Layout/RootErrorBoundary";
import WindowBindingLayer from "./components/Layout/WindowBindingLayer";
import { isNativeTextMenuTarget } from "./utils/contextMenu";
import "./index.css";

// One entry (`index.html`) serves every window, so each window root is imported
// on demand: Rollup then emits a separate chunk per window plus shared code.
// A sticky note or tile window must not download and parse the main app, the
// canvas and the workspace bundles on cold open. Branches stay statically
// decidable (URL parameters), never a runtime-chosen import target.
const App = lazy(() => import("./App"));
const TileView = lazy(() => import("./components/Tile/TileView"));
const StickyNote = lazy(() => import("./components/Sticky/StickyNote"));
const CanvasTileView = lazy(() => import("./components/Canvas/CanvasTileView"));
const NoteWindowView = lazy(() => import("./components/NoteWindow/NoteWindowView"));

// Suppress the WebView's default context menu outside text-editing surfaces.
// Inputs, textareas and the editor (contenteditable) keep the native cut /
// copy / paste menu; in-app menus (tree rows, tabs, sidebars) call
// preventDefault on their own.
window.addEventListener("contextmenu", (event) => {
  if (isNativeTextMenuTarget(event.target)) return;
  event.preventDefault();
});

/**
 * Startup failures never reach an error boundary: a module that throws while
 * being evaluated (or a rejected top-level `invoke`) happens before React has a
 * tree, and the window simply stays at its background colour. Print the message
 * into the page instead of leaving a black screen.
 *
 * Only acts while the root is still empty — once React has mounted, render
 * errors belong to `RootErrorBoundary` and runtime errors belong to the console.
 */
window.addEventListener("error", (event) => {
  const root = document.getElementById("root");
  if (!root || root.childElementCount > 0) return;
  const detail = event.error instanceof Error ? (event.error.stack ?? event.error.message) : event.message;
  const panel = document.createElement("pre");
  panel.id = "startup-error";
  panel.textContent = `启动失败 / Startup failed\n\n${detail}`;
  panel.style.cssText = [
    "position:fixed",
    "inset:0",
    "z-index:99999",
    "margin:0",
    "padding:24px",
    "overflow:auto",
    "white-space:pre-wrap",
    "background:#141518",
    "color:#ff9b9b",
    "font:12px/1.6 ui-monospace,Consolas,monospace",
  ].join(";");
  document.body.appendChild(panel);
});

const params = new URLSearchParams(window.location.search);
const isTile = params.get("tile") === "1";
const stickyNoteId = params.get("sticky");
const canvasTileId = params.get("canvasTile");
const noteWindowId = params.get("noteWindow");
/**
 * `external` = opened from Explorer, not in `notes/index.json` yet. The window
 * edits the source file directly; "返回主软件" only adds the index entry.
 */
const noteWindowSource = params.get("source") === "external" ? "external" : undefined;
/**
 * Set when the main window opens an already-linked note. The index is the usual
 * source for this, but a note adopted moments ago may not be in `index.json`
 * yet, and the window must not fall back to the mirror in that gap.
 */
const noteWindowSourcePath = params.get("path") ?? undefined;
const wantsProbe = params.get("probe") === "1" && import.meta.env.DEV;

// Applied before React mounts, not in an effect: the window is frameless and
// the first paint would otherwise be the WebView's white background.
if (noteWindowId) document.body.classList.add("note-window-body");

let content: React.ReactNode;
if (wantsProbe) {
  // Dev-only: verifies the blob-worker isolation the plugin runtime depends on.
  // `import.meta.env.DEV` is `false` in a production build, so this branch and
  // the dynamic import are removed by the bundler.
  void import("@/probe/workerProbe").then((module) => module.mountProbe());
  content = <div />;
} else if (noteWindowId) {
  content = (
    <NoteWindowView
      noteId={noteWindowId}
      source={noteWindowSource}
      sourcePath={noteWindowSourcePath}
    />
  );
} else if (canvasTileId) {
  content = <CanvasTileView />;
} else if (stickyNoteId) {
  content = <StickyNote noteId={stickyNoteId} />;
} else if (isTile) {
  content = <TileView />;
} else {
  content = <App />;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <RootErrorBoundary>
      {/* 挂在根上而不是各视图里：主窗口、笔记窗口、贴纸、磁贴都从这里过一遍，
          只有 `main` 与 `note-window-*` 会真的连上成组状态。 */}
      <WindowBindingLayer>
        {/* Every window root is lazy (see top of file); the chunk sits beside the
            entry inside the bundle, so the fallback only spans the gap between
            mount and the local chunk resolving. */}
        <Suspense fallback={null}>{content}</Suspense>
      </WindowBindingLayer>
    </RootErrorBoundary>
  </React.StrictMode>,
);
