/**
 * Bounded LRU cache of note bodies fetched by the sidebar search.
 *
 * The panel lives for the whole session, and a body prefetched for one query
 * is worth keeping for the next one — but an unbounded `Map` let a large
 * library pin every body it ever touched (theoretical ceiling 800 × 200k chars
 * per pass). Two caps now bound it: an entry count and a character budget
 * (~16 MB UTF-16). The search pass is capped separately (MAX_PASS_BODY_CHARS /
 * MAX_BODY_READS) so a single pass always fits inside this cache and never
 * evicts a body it is still ranking with.
 */
import type { Note } from "@/types";
import { MAX_BODY_CHARS } from "@/utils/noteSearch";

export const MAX_CACHED_BODIES = 256;
export const MAX_CACHED_BODY_CHARS = 8_000_000;

export class NoteBodyCache {
  /** Insertion order is recency order: oldest first, least-recently-used evicted. */
  private readonly entries = new Map<string, string>();
  private chars = 0;

  get size(): number {
    return this.entries.size;
  }

  get charCount(): number {
    return this.chars;
  }

  has(noteId: string): boolean {
    return this.entries.has(noteId);
  }

  get(noteId: string): string | undefined {
    const body = this.entries.get(noteId);
    if (body === undefined) return undefined;
    // Re-insert so this entry becomes the most recently used one.
    this.entries.delete(noteId);
    this.entries.set(noteId, body);
    return body;
  }

  /** Store a body (truncated to the indexable prefix) and evict until within caps. */
  set(noteId: string, body: string): void {
    const stored = body.length > MAX_BODY_CHARS ? body.slice(0, MAX_BODY_CHARS) : body;
    const previous = this.entries.get(noteId);
    if (previous !== undefined) {
      this.entries.delete(noteId);
      this.chars -= previous.length;
    }
    if (stored.length > MAX_CACHED_BODY_CHARS) return;
    this.entries.set(noteId, stored);
    this.chars += stored.length;
    while (this.entries.size > MAX_CACHED_BODIES || this.chars > MAX_CACHED_BODY_CHARS) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      const evicted = this.entries.get(oldest.value);
      this.entries.delete(oldest.value);
      this.chars -= evicted ? evicted.length : 0;
    }
  }

  delete(noteId: string): boolean {
    const previous = this.entries.get(noteId);
    if (previous === undefined) return false;
    this.entries.delete(noteId);
    this.chars -= previous.length;
    return true;
  }

  keys(): IterableIterator<string> {
    return this.entries.keys();
  }

  clear(): void {
    this.entries.clear();
    this.chars = 0;
  }
}

/**
 * Drop cached bodies that no longer match the current note list.
 *
 * - a note that is gone (deleted, or moved out of the list) takes its body with it;
 * - a note the store now carries inline (`note.content !== ""`) needs no cache
 *   copy: `buildSearchIndex` prefers the store copy, so the cached one is stale
 *   weight from before the note was opened or edited.
 */
export function pruneNoteBodyCache(cache: NoteBodyCache, notes: Note[]): void {
  const searchable = new Set<string>();
  for (const note of notes) {
    if ((note.content ?? "") === "") searchable.add(note.id);
  }
  for (const noteId of [...cache.keys()]) {
    if (!searchable.has(noteId)) cache.delete(noteId);
  }
}
