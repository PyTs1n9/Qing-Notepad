import { useNoteStore } from "@/stores/noteStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { toast } from "@/stores/toastStore";
import { t } from "@/utils/i18n";
import { flushActiveNote } from "@/utils/noteFlush";
import { clearNoteDeleting, markNoteDeleting, moveNoteToTrash } from "@/utils/storage";
import type { Note } from "@/types";

/**
 * Deletes a note the same way the sidebar confirmation does: pending editor
 * edits are flushed first, the note leaves the index, then the file moves to the
 * recycle bin (or is deleted outright when the bin is disabled).
 *
 * The id is tombstoned for the whole move so an autosave or flush that lands
 * while the file is being moved cannot write `notes/<id>.md` back. If the move
 * fails the list entry is restored and the user is told, instead of leaving the
 * tree and the disk disagreeing.
 *
 * Returns true when the note left the library, false when it was restored.
 */
export async function deleteNoteToTrash(note: Note): Promise<boolean> {
  const store = useNoteStore.getState();
  const categoryName = note.categoryId
    ? store.categories.find((category) => category.id === note.categoryId)?.name ?? null
    : null;
  await flushActiveNote(note.id).catch((error: unknown) => {
    // A failed flush must not block the delete; the trashed file just keeps the
    // last persisted content.
    console.warn("flushActiveNote failed before deleting:", error);
  });
  markNoteDeleting(note.id);
  const activeBeforeDelete = useNoteStore.getState().activeNoteId;
  useNoteStore.getState().deleteNote(note.id);
  let moved = false;
  try {
    moved = await moveNoteToTrash(note, categoryName);
  } finally {
    clearNoteDeleting(note.id);
  }
  if (moved) return true;

  useNoteStore.getState().restoreNote(note);
  // Restoring a non-active note must not steal the editor from the open one.
  if (activeBeforeDelete !== note.id) {
    useNoteStore.getState().setActiveNoteId(activeBeforeDelete);
  }
  const lang = useSettingsStore.getState().lang === "en" ? "en" : "zh";
  toast(t(lang, "noteDeleteFailed"), "danger");
  return false;
}
