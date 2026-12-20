/**
 * Note ids become file (and directory) names, so every entry point that turns
 * one into a path validates it. Real ids come from `crypto.randomUUID()`, but
 * `index.json` and the trash manifest are plain files that a backup restore, a
 * user edit or a future sync can repopulate — those values are not trusted.
 *
 * Kept free of Tauri imports so the contract is unit-testable in plain Node.
 */
const NOTE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isSafeNoteId(id: unknown): id is string {
  return typeof id === "string" && NOTE_ID_PATTERN.test(id);
}

/** Throws: used on write/delete paths so the caller cannot silently no-op. */
export function assertSafeNoteId(id: string): string {
  if (!isSafeNoteId(id)) throw new Error(`Invalid note id: ${id}`);
  return id;
}
