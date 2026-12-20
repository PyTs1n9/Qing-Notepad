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
 *
 * Bodies are no longer in `noteStore`: this cache and the open editor's live
 * buffer are the only in-memory bodies. Each entry can carry the note's
 * `updatedAt` at the time it was read (`stamp`); pruning drops it as soon as
 * the note's stamp moves on (save, AI write, plugin write, detached window
 * save), so a body on disk is never served stale.
 */
import type { Note } from "@/types";
import { MAX_BODY_CHARS } from "@/utils/noteSearch";

export const MAX_CACHED_BODIES = 256;
export const MAX_CACHED_BODY_CHARS = 8_000_000;

interface BodyEntry {
  body: string;
  /** `note.updatedAt` when the body was read; undefined = untagged (never pruned by stamp). */
  stamp: string | undefined;
}

export class NoteBodyCache {
  /** Insertion order is recency order: oldest first, least-recently-used evicted. */
  private readonly entries = new Map<string, BodyEntry>();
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

  /** The stamp the entry was tagged with at write time, or undefined. */
  stampOf(noteId: string): string | undefined {
    return this.entries.get(noteId)?.stamp;
  }

  get(noteId: string): string | undefined {
    const entry = this.entries.get(noteId);
    if (entry === undefined) return undefined;
    // Re-insert so this entry becomes the most recently used one.
    this.entries.delete(noteId);
    this.entries.set(noteId, entry);
    return entry.body;
  }

  /** Store a body (truncated to the indexable prefix) and evict until within caps. */
  set(noteId: string, body: string, stamp?: string): void {
    const stored = body.length > MAX_BODY_CHARS ? body.slice(0, MAX_BODY_CHARS) : body;
    const previous = this.entries.get(noteId);
    if (previous !== undefined) {
      this.entries.delete(noteId);
      this.chars -= previous.body.length;
    }
    if (stored.length > MAX_CACHED_BODY_CHARS) return;
    this.entries.set(noteId, { body: stored, stamp });
    this.chars += stored.length;
    while (this.entries.size > MAX_CACHED_BODIES || this.chars > MAX_CACHED_BODY_CHARS) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      const evicted = this.entries.get(oldest.value);
      this.entries.delete(oldest.value);
      this.chars -= evicted ? evicted.body.length : 0;
    }
  }

  delete(noteId: string): boolean {
    const previous = this.entries.get(noteId);
    if (previous === undefined) return false;
    this.entries.delete(noteId);
    this.chars -= previous.body.length;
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
 * Drop cached bodies that no longer match the current note list:
 *
 * - a note that is gone (deleted, or moved out of the list) takes its body with it;
 * - a stamped entry whose note's `updatedAt` moved on is stale — the body on
 *   disk was rewritten after the cache read it (save, AI write, plugin write,
 *   detached window save).
 *
 * Entries written without a stamp (direct callers/tests) are only pruned by id.
 * Returns how many entries were dropped, so the caller can rebuild its index.
 */
export function pruneNoteBodyCache(cache: NoteBodyCache, notes: Note[]): number {
  const stamps = new Map<string, string>();
  for (const note of notes) stamps.set(note.id, note.updatedAt ?? "");
  let dropped = 0;
  for (const noteId of [...cache.keys()]) {
    const current = stamps.get(noteId);
    const stamp = cache.stampOf(noteId);
    const stale = current === undefined || (stamp !== undefined && stamp !== current);
    if (stale && cache.delete(noteId)) dropped += 1;
  }
  return dropped;
}
