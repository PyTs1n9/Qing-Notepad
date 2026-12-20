import { WebviewWindow, getAllWebviewWindows } from "@tauri-apps/api/webviewWindow";
import { emitTo, listen } from "@tauri-apps/api/event";
import { activateWindow } from "@/utils/windowActivation";

// Track open sticky windows (key: noteId, value: window label)
const openStickies = new Map<string, string>();
// Counter for generating unique labels
let stickyCounter = 0;

type StickyOpenListener = (noteId: string, open: boolean) => void;
const openListeners = new Set<StickyOpenListener>();

/**
 * Subscribe to sticky-window open/close changes.
 *
 * The main editor used to poll `isStickyOpen` every 500ms; that kept a 2Hz
 * timer alive for as long as a note was open. Every tracking mutation now goes
 * through `setStickyOpen`, which notifies listeners exactly when the answer
 * flips.
 */
export function subscribeStickyOpen(listener: StickyOpenListener): () => void {
  openListeners.add(listener);
  return () => {
    openListeners.delete(listener);
  };
}

/** Single write point for the tracking map: keeps the map and listeners in sync. */
function setStickyOpen(noteId: string, label: string | null): void {
  const wasOpen = openStickies.has(noteId);
  if (label === null) {
    // A stale window's teardown must not drop a newer window's tracking.
    if (!wasOpen) return;
    openStickies.delete(noteId);
  } else {
    openStickies.set(noteId, label);
  }
  const isOpen = label !== null;
  if (wasOpen === isOpen) return;
  for (const listener of [...openListeners]) listener(noteId, isOpen);
}

/** Drop tracking for `noteId` only if it still points at `label`. */
function releaseSticky(noteId: string, label: string): void {
  if (openStickies.get(noteId) === label) setStickyOpen(noteId, null);
}

// Listen for sticky-close events emitted by sticky windows themselves.
listen<{ noteId: string }>("sticky:closed", (event) => {
  setStickyOpen(event.payload.noteId, null);
});

/**
 * Safety net for a sticky window that disappeared without `sticky:closed`
 * (renderer crash, window torn down from outside). Compare the tracking map
 * against the webviews that still exist; called from the main window's focus
 * handler rather than on a timer.
 */
export async function reconcileStickyWindows(): Promise<void> {
  if (openStickies.size === 0) return;
  try {
    const liveLabels = new Set((await getAllWebviewWindows()).map((window) => window.label));
    for (const [noteId, label] of [...openStickies]) {
      if (!liveLabels.has(label)) releaseSticky(noteId, label);
    }
  } catch {
    // Not running inside Tauri (tests / plain browser): nothing to reconcile.
  }
}

export async function createStickyNote(noteId: string): Promise<void> {
  // If already open, just focus it
  const existingLabel = openStickies.get(noteId);
  if (existingLabel) {
    try {
      const existing = new WebviewWindow(existingLabel);
      await activateWindow(existing);
      return;
    } catch {
      // Window no longer exists, remove from tracking
      releaseSticky(noteId, existingLabel);
    }
  }

  // Generate unique label to avoid Tauri v2 label reuse issues
  const label = `sticky-${noteId}-${Date.now()}-${stickyCounter++}`;
  setStickyOpen(noteId, label);

  // Create new sticky window
  const webview = new WebviewWindow(label, {
    url: `/?sticky=${noteId}`,
    title: "Sticky Note",
    width: 320,
    height: 400,
    minWidth: 200,
    minHeight: 200,
    decorations: false,
    alwaysOnTop: true,
    transparent: true,
    resizable: true,
    maximizable: false,
    skipTaskbar: true,
    visible: false, // Hidden initially to avoid flash
  });

  webview.once("tauri://created", () => {
    // `visible: false` was used to avoid the white flash, which also rules out
    // the activation tao would otherwise do at creation — see `windowActivation`.
    void activateWindow(webview);
  });

  webview.once("tauri://error", (e) => {
    console.error("Failed to create sticky note:", e);
    releaseSticky(noteId, label);
  });

  // Clean up tracking when window is destroyed
  webview.once("tauri://destroyed", () => {
    releaseSticky(noteId, label);
  });
}

export function isStickyOpen(noteId: string): boolean {
  return openStickies.has(noteId);
}

export async function closeStickyNote(noteId: string): Promise<void> {
  const label = openStickies.get(noteId);
  if (!label) return;
  try {
    // Let the sticky window flush any pending debounced edit before closing.
    await emitTo(label, "sticky:request-close", { noteId });
  } catch {
    // Window already doesn't exist
    releaseSticky(noteId, label);
  }
}
