import {
  readTextFile,
  writeTextFile,
  writeFile,
  readFile,
  exists,
  mkdir,
  remove,
  readDir,
  rename,
  stat,
} from "@tauri-apps/plugin-fs";
import { join, resourceDir } from "@tauri-apps/api/path";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { writeFileAtomic, writeJsonAtomic } from "./atomicWrite";
import { assertSafeNoteId, isSafeNoteId } from "./noteId";
import type { Note, NoteCategory, TodoListData } from "@/types";
import { markKnowledgeDirty, markNoteContentDirty } from "@/utils/ai/knowledgeDirty";
import { isAiEndpoint, normalizeEndpoint, type AiEndpoint } from "@/utils/ai/chat/endpoints";
import {
  TRASH_RETENTION_DISABLED,
  TRASH_RETENTION_FOREVER,
  normalizeTrashRetentionDays,
  useSettingsStore,
} from "@/stores/settingsStore";

const TODOS_FILE = "todos.json";
const TODO_LISTS_FILE = "todo-lists.json";
const NOTES_DIR = "notes";
const NOTE_INDEX_FILE = "index.json";
const NOTE_INDEX_BACKUP_FILE = "index.backup.json";
const IMAGES_DIR = "img";
const IMAGE_TRASH_DIR = "img-trash";
const IMAGE_TRASH_PARTITION_DIRS = {
  notes: "notes",
  canvas: "canvas",
} as const;
const IMAGE_NEED_DIR = "img-need";
const NOTE_TRASH_DIR = "trash";
const NOTE_TRASH_NOTES_SUBDIR = "notes";
const NOTE_TRASH_IMAGES_SUBDIR = "img";
const NOTE_TRASH_INDEX_FILE = "index.json";
const DAY_MS = 24 * 60 * 60 * 1000;
const AVATAR_CACHE_PREFIX = "avatar-";
const CUSTOM_BACKGROUND_PREFIX = "background-";
const FONTS_FILE = "fonts.json";
const SETTINGS_FILE = "settings.json";
const UI_STATE_FILE = "ui-state.json";
const AI_DIR = "ai";
/** Legacy single-key blob; migrated into `endpoint-keys.json` on first load. */
const AI_CREDENTIALS_FILE = "credentials.bin";
const AI_PREFERENCES_FILE = "preferences.json";
/** User-owned chat endpoints (base URL + model list); see `endpoints.ts`. */
const AI_ENDPOINTS_FILE = "endpoints.json";
/** endpointId -> DPAPI cipher text, one entry per configured endpoint. */
const AI_ENDPOINT_KEYS_FILE = "endpoint-keys.json";
/** One file per conversation; see `saveAiConversation`. */
const AI_CHATS_DIR = "chats";
/** Legacy single-file store; migrated into `chats/` on the first load. */
const AI_CHATS_FILE = "chats.json";const DATA_DIR_NAME = "data";

let dataDirectoryPromise: Promise<string> | null = null;
let imageNeedDirectoryPromise: Promise<string> | null = null;
let legacyImageTrashMigrationPromise: Promise<void> | null = null;

export type ImageTrashPartition = keyof typeof IMAGE_TRASH_PARTITION_DIRS;

async function ensureDirectory(path: string): Promise<void> {
  if (!(await exists(path))) {
    await mkdir(path, { recursive: true });
  }
}

async function resolveLocalProjectDataDirectory(): Promise<string | null> {
  try {
    const path = (await resourceDir()).replace(/\\/g, "/").replace(/\/+$/, "");
    const match = path.match(/^(.*)\/src-tauri\/target\/(?:debug|release)(?:\/.*)?$/i);
    if (match) return join(match[1], DATA_DIR_NAME);
  } catch {
    // The production path below will surface a useful error if this also fails.
  }
  return null;
}

/**
 * The data directory can be relocated from Settings. The pointer file lives in
 * the OS config directory (read and written by `src-tauri/src/storage.rs`), so
 * it survives the move and is readable before the data directory is known.
 */
const DATA_DIRECTORY_UNAVAILABLE = "DATA_DIRECTORY_UNAVAILABLE";

export interface StorageLocationState {
  path: string;
  custom: boolean;
  available: boolean;
}

export interface StorageProbeResult {
  path: string;
  exists: boolean;
  isDir: boolean;
  writable: boolean;
  fileCount: number;
  totalBytes: number;
  isEmpty: boolean;
  /** The folder already looks like a Qing Notepad data directory. */
  isLibrary: boolean;
}

export interface StorageMigrationReport {
  files: number;
  bytes: number;
  sameVolume: boolean;
}

async function readCustomDataRoot(): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    const root = await invoke<string | null>("storage_get_root");
    return typeof root === "string" && root.trim() ? root : null;
  } catch (error) {
    console.warn("Failed to read the custom data directory:", error);
    return null;
  }
}

export function isDataDirectoryUnavailable(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith(DATA_DIRECTORY_UNAVAILABLE);
}

/** Drop the memoized root so the next call re-reads the pointer file. */
export function resetDataDirectoryCache(): void {
  dataDirectoryPromise = null;
  imageNeedDirectoryPromise = null;
}

export async function getStorageLocation(): Promise<StorageLocationState> {
  const custom = await readCustomDataRoot();
  if (custom) return { path: custom, custom: true, available: await exists(custom) };
  try {
    return { path: await getDataRoot(), custom: false, available: true };
  } catch {
    return { path: "", custom: false, available: false };
  }
}

/** File count and size for a directory, computed on the Rust side. */
export async function probeStorageLocation(path: string): Promise<StorageProbeResult | null> {
  try {
    return await invoke<StorageProbeResult>("storage_probe", { path });
  } catch (error) {
    console.warn("Failed to inspect a directory:", error);
    return null;
  }
}

/**
 * Move the live data directory and point the app at the new location.
 * Rust moves, verifies, and only then rewrites the pointer file, so a failure
 * leaves the app on the old directory. The target has to be empty.
 */
export async function migrateDataDirectory(target: string): Promise<StorageMigrationReport> {
  const from = await getDataRoot();
  await ensureDirectory(from);
  const report = await invoke<StorageMigrationReport>("storage_migrate", {
    from,
    to: target,
    replaceBootstrap: false,
  });
  resetDataDirectoryCache();
  return report;
}

/**
 * Point the app at a directory that already holds a library (a restored backup
 * or a previously migrated folder). Nothing is copied or deleted.
 */
export async function adoptDataDirectory(path: string): Promise<void> {
  await invoke("storage_set_root", { path });
  resetDataDirectoryCache();
}

/**
 * Go back to the default directory, carrying the data with it.
 *
 * Restoring used to only clear the pointer, which stranded the notes in the old
 * custom directory and left the user to move them by hand. The default directory
 * usually holds a few regenerated config files by then, so the move is allowed
 * to replace them (`replaceBootstrap`) — but never a directory with real notes.
 */
export async function restoreDefaultDataDirectory(): Promise<StorageMigrationReport | null> {
  const location = await getStorageLocation();
  const defaultRoot = await resolveDefaultDataDirectory();
  let report: StorageMigrationReport | null = null;

  if (location.custom) {
    if (!location.available) {
      // Never clear the pointer while the data is unreachable: that would look
      // like the notes were deleted.
      throw new Error(`${DATA_DIRECTORY_UNAVAILABLE}:${location.path}`);
    }
    report = await invoke<StorageMigrationReport>("storage_migrate", {
      from: location.path,
      to: defaultRoot,
      replaceBootstrap: true,
    });
  }

  await invoke("storage_clear_root");
  resetDataDirectoryCache();
  return report;
}

async function resolveDataDirectory(): Promise<string> {
  const customRoot = await readCustomDataRoot();
  if (customRoot) {
    // Never create a missing custom root: an unplugged drive would otherwise
    // look like an empty library and new notes would land nowhere useful.
    if (!(await exists(customRoot))) {
      throw new Error(`${DATA_DIRECTORY_UNAVAILABLE}:${customRoot}`);
    }
    return customRoot;
  }
  return resolveDefaultDataDirectory();
}

/** The built-in location, used when no custom directory is configured. */
async function resolveDefaultDataDirectory(): Promise<string> {
  if (!import.meta.env.PROD) {
    // Tauri dev runs use the repository's data directory.
    const localProjectData = await resolveLocalProjectDataDirectory();
    if (localProjectData) {
      await ensureDirectory(localProjectData);
      return localProjectData;
    }
  }

  // The executable directory is the single source of truth for installed builds.
  // Never silently switch to AppData, otherwise an existing portable data folder
  // appears to have been lost.
  // On Windows Tauri's executableDir() is unsupported and returns "unknown path".
  // resourceDir() resolves to the folder containing the installed executable.
  const installData = await join(await resourceDir(), DATA_DIR_NAME);
  const isReadOnlyTile = new URLSearchParams(window.location.search).get("tile") === "1";
  if (!isReadOnlyTile) await ensureDirectory(installData);
  return installData;
}

async function getDataRoot(): Promise<string> {
  if (!dataDirectoryPromise) {
    dataDirectoryPromise = resolveDataDirectory();
  }
  return dataDirectoryPromise;
}

export async function getDataDirectory(): Promise<string> {
  return getDataRoot();
}

async function ensureAiDir() {
  const base = await getDataRoot();
  const dir = await join(base, AI_DIR);
  await ensureDirectory(dir);
  return dir;
}

export async function getAiDirectory(): Promise<string> {
  return ensureAiDir();
}

/**
 * DPAPI-encrypted AI provider API key as hex, or null when never configured.
 * Decryption happens in Rust; this layer only stores the opaque cipher text.
 */
export async function loadAiCredentialCipher(): Promise<string | null> {
  try {
    const dir = await ensureAiDir();
    const path = await join(dir, AI_CREDENTIALS_FILE);
    if (!(await exists(path))) return null;
    const value = (await readTextFile(path)).trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export async function saveAiCredentialCipher(cipher: string): Promise<void> {
  const dir = await ensureAiDir();
  const path = await join(dir, AI_CREDENTIALS_FILE);
  await writeTextFile(path, cipher);
}

export async function deleteAiCredentialCipher(): Promise<void> {
  try {
    const dir = await ensureAiDir();
    const path = await join(dir, AI_CREDENTIALS_FILE);
    if (await exists(path)) await remove(path);
  } catch {
    // Missing or locked file: treat as already cleared.
  }
}

/**
 * Configured chat endpoints. A hand-edited or half-written file must never
 * break boot, so invalid rows are dropped here instead of blowing up a store
 * hydrate.
 */
export async function loadAiEndpoints(): Promise<AiEndpoint[]> {
  try {
    const dir = await ensureAiDir();
    const path = await join(dir, AI_ENDPOINTS_FILE);
    if (!(await exists(path))) return [];
    const parsed = JSON.parse(await readTextFile(path)) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isAiEndpoint).map(normalizeEndpoint);
  } catch {
    return [];
  }
}

export async function saveAiEndpoints(endpoints: AiEndpoint[]): Promise<void> {
  try {
    const dir = await ensureAiDir();
    const path = await join(dir, AI_ENDPOINTS_FILE);
    await writeTextFile(path, JSON.stringify(endpoints, null, 2));
  } catch (e) {
    console.error("Failed to save AI endpoints:", e);
  }
}

/**
 * One DPAPI cipher text per endpoint id. Read as a whole map because the
 * settings page needs every key's presence at once to render its status dots.
 */
export async function loadAiEndpointKeyCiphers(): Promise<Record<string, string>> {
  try {
    const dir = await ensureAiDir();
    const path = await join(dir, AI_ENDPOINT_KEYS_FILE);
    if (!(await exists(path))) return {};
    const parsed = JSON.parse(await readTextFile(path)) as unknown;
    if (typeof parsed !== "object" || parsed === null) return {};
    const out: Record<string, string> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim()) out[id] = value.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export async function saveAiEndpointKeyCiphers(
  ciphers: Record<string, string>,
): Promise<void> {
  try {
    const dir = await ensureAiDir();
    const path = await join(dir, AI_ENDPOINT_KEYS_FILE);
    await writeTextFile(path, JSON.stringify(ciphers, null, 2));
  } catch (e) {
    console.error("Failed to save AI endpoint keys:", e);
  }
}

/**
 * AI assistant preferences (model selection etc.), kept beside the AI
 * credentials so the AI module owns its own restore path. Plain JSON —
 * nothing secret lives here.
 */
export interface StoredAiPreferences {
  /**
   * Selected chat target: `"local"` (小青) or `"<endpointId>::<modelId>"`.
   * A bare provider id from the pre-endpoint builds is still accepted and
   * remapped on restore (see `normalizeChatSelection`).
   */
  chatModel?: string;
  /** Same shape as `chatModel`, used by 润色 / 选区动作. */
  polishModel?: string;
  /** Note-write permission for the chat assistant (default "readonly"). */
  noteWriteMode?: "readonly" | "full";
  /**
   * Reasoning depth for thinking-capable models (default "low"). `"off"` skips
   * the reasoning phase entirely: it is billed as output and shares the same
   * `max_tokens` budget as the visible answer.
   */
  thinkingLevel?: "off" | "low" | "high";
}

export async function loadAiPreferences(): Promise<StoredAiPreferences> {
  try {
    const dir = await ensureAiDir();
    const path = await join(dir, AI_PREFERENCES_FILE);
    if (!(await exists(path))) return {};
    const parsed = JSON.parse(await readTextFile(path)) as StoredAiPreferences;
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

export async function saveAiPreferences(prefs: StoredAiPreferences): Promise<void> {
  try {
    const dir = await ensureAiDir();
    const path = await join(dir, AI_PREFERENCES_FILE);
    await writeTextFile(path, JSON.stringify(prefs, null, 2));
  } catch (e) {
    console.error("Failed to save AI preferences:", e);
  }
}

/**
 * AI chat conversations, one JSON file per conversation under `ai/chats/`.
 *
 * The earlier shape kept every conversation in one `chats.json`, so each turn
 * rewrote the whole history — message bodies and retrieved chunks included.
 * Sharding makes a turn's write proportional to that one conversation, and a
 * corrupt file can only cost the session it belongs to.
 *
 * `ai/chats.json` (the old single file) is migrated on first load and removed.
 */
export interface StoredAiChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  hits: unknown[];
  streaming?: boolean;
  errorCode?: string;
  /** The answer hit `max_tokens` and is cut off. */
  truncated?: boolean;
  /** Vendor mark key of the model that produced this turn (see `modelBrand`). */
  brandKey?: string;
  /** Note writes performed in this turn (full-permission mode), for undo. */
  edits?: {
    noteId: string;
    noteTitle: string;
    snapshotPath: string;
    undone?: boolean;
  }[];
  createdAt: number;
}

export interface StoredAiConversation {
  id: string;
  title: string;
  /**
   * Channel that owns this conversation: the endpoint id, or `null` for 小青.
   * Optional because files written before channels existed have no such field;
   * a missing field is *not* the same as `null` — the loader backfills it with
   * the channel the user is on, while `null` is a settled 小青 conversation.
   */
  endpointId?: string | null;
  createdAt: number;
  updatedAt: number;
  messages: StoredAiChatMessage[];
}

function isStoredConversation(value: unknown): value is StoredAiConversation {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as StoredAiConversation).id === "string" &&
    Array.isArray((value as StoredAiConversation).messages)
  );
}

/** Conversation ids are UUIDs, but a hand-edited index must not escape the dir. */
function conversationShardName(id: string): string {
  return `${id.replace(/[^A-Za-z0-9_-]/g, "_")}.json`;
}

async function readConversationFile(path: string): Promise<StoredAiConversation | null> {
  try {
    const parsed = JSON.parse(await readTextFile(path)) as unknown;
    return isStoredConversation(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function ensureAiChatsDir(): Promise<string> {
  const dir = await join(await ensureAiDir(), AI_CHATS_DIR);
  if (!(await exists(dir))) await mkdir(dir, { recursive: true });
  return dir;
}

/** Pull every shard, then fold the legacy single file in if it is still there. */
export async function loadAiConversations(): Promise<StoredAiConversation[]> {
  try {
    const base = await ensureAiDir();
    const chatsDir = await ensureAiChatsDir();
    const byId = new Map<string, StoredAiConversation>();

    for (const entry of await readDir(chatsDir)) {
      if (!entry.isFile || !entry.name.endsWith(".json")) continue;
      const conversation = await readConversationFile(await join(chatsDir, entry.name));
      if (conversation) byId.set(conversation.id, conversation);
    }

    const legacyPath = await join(base, AI_CHATS_FILE);
    if (await exists(legacyPath)) {
      try {
        const parsed = JSON.parse(await readTextFile(legacyPath)) as unknown;
        const legacy = Array.isArray(parsed) ? parsed.filter(isStoredConversation) : [];
        for (const conversation of legacy) {
          if (byId.has(conversation.id)) continue;
          byId.set(conversation.id, conversation);
          await saveAiConversation(conversation);
        }
        // Only drop the old file once every entry is verifiably on disk as a
        // shard — a failed write must not lose history.
        const sharded = await Promise.all(
          legacy.map(async (conversation) => {
            const path = await join(chatsDir, conversationShardName(conversation.id));
            return exists(path).catch(() => false);
          }),
        );
        if (sharded.every(Boolean)) await remove(legacyPath);
      } catch (e) {
        console.error("Failed to migrate AI conversations:", e);
      }
    }

    return [...byId.values()];
  } catch {
    return [];
  }
}

/** Write one conversation. Called on every turn — the cost is one session. */
export async function saveAiConversation(conversation: StoredAiConversation): Promise<void> {
  try {
    const chatsDir = await ensureAiChatsDir();
    const path = await join(chatsDir, conversationShardName(conversation.id));
    await writeTextFile(path, JSON.stringify(conversation, null, 2));
  } catch (e) {
    console.error("Failed to save AI conversation:", e);
  }
}

export async function deleteAiConversation(id: string): Promise<void> {
  try {
    const chatsDir = await ensureAiChatsDir();
    const path = await join(chatsDir, conversationShardName(id));
    if (await exists(path)) await remove(path);
  } catch {
    // Missing or locked file: treat as already gone.
  }
}

const AI_SNAPSHOTS_DIR = "snapshots";

/**
 * Save a pre-apply content snapshot before an AI rewrite touches a note.
 * Safety net only: a failed snapshot must never block the apply itself.
 * Returns the snapshot path, or null when it could not be written.
 */
export async function savePolishSnapshot(
  noteId: string,
  content: string,
): Promise<string | null> {
  try {
    const aiDir = await ensureAiDir();
    const snapshotDir = await join(aiDir, AI_SNAPSHOTS_DIR, assertSafeNoteId(noteId));
    await ensureDirectory(snapshotDir);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const path = await join(snapshotDir, `${stamp}.md`);
    await writeTextFile(path, content);
    return path;
  } catch {
    return null;
  }
}

/** Pre-edit state of a note (title + body) captured before an AI write. */
export interface NoteSnapshot {
  title: string;
  content: string;
}

/**
 * Snapshot used by chat-driven note edits. Unlike the polish snapshot it
 * also carries the title, so a rename can be rolled back too. JSON beside
 * the polish snapshots, one file per edit. Safety net only — a failed
 * snapshot must never block the write itself.
 */
export async function saveNoteSnapshot(
  noteId: string,
  snapshot: NoteSnapshot,
): Promise<string | null> {
  try {
    const aiDir = await ensureAiDir();
    const snapshotDir = await join(aiDir, AI_SNAPSHOTS_DIR, assertSafeNoteId(noteId));
    await ensureDirectory(snapshotDir);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const path = await join(snapshotDir, `${stamp}.json`);
    await writeTextFile(path, JSON.stringify(snapshot));
    return path;
  } catch {
    return null;
  }
}

export async function loadNoteSnapshot(path: string): Promise<NoteSnapshot | null> {
  try {
    if (!(await exists(path))) return null;
    const parsed = JSON.parse(await readTextFile(path)) as NoteSnapshot;
    if (typeof parsed !== "object" || parsed === null) return null;
    return {
      title: typeof parsed.title === "string" ? parsed.title : "",
      content: typeof parsed.content === "string" ? parsed.content : "",
    };
  } catch {
    return null;
  }
}

export async function deleteNoteSnapshot(path: string): Promise<void> {
  try {
    if (await exists(path)) await remove(path);
  } catch {
    // Best effort: an orphan snapshot is harmless.
  }
}

/** Current recycle-bin retention in days (0 = disabled, -1 = forever). */export function getTrashRetentionDays(): number {
  return normalizeTrashRetentionDays(useSettingsStore.getState().trashRetentionDays);
}

/** Retention window in milliseconds, or null when entries never expire. */
function getTrashRetentionMs(): number | null {
  const days = getTrashRetentionDays();
  return days === TRASH_RETENTION_FOREVER ? null : days * DAY_MS;
}

function getTitleFromContent(content: string, fallback: string): string {
  const plain = content
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[#*_`>\-[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (plain || fallback).slice(0, 40);
}

async function ensureDataDir() {
  const dir = await getDataRoot();
  await ensureDirectory(dir);
  return dir;
}

async function ensureNotesDir() {
  const base = await getDataRoot();
  const dir = await join(base, NOTES_DIR);
  await ensureDirectory(dir);
  return dir;
}

export async function getNotesDirectory(): Promise<string> {
  return ensureNotesDir();
}

async function ensureImageDir() {
  const base = await getDataRoot();
  const dir = await join(base, IMAGES_DIR);
  await ensureDirectory(dir);
  return dir;
}

export async function getImageDirectory(): Promise<string> {
  return ensureImageDir();
}

async function migrateLegacyImageTrashFiles(trashRoot: string, notesTrashDir: string): Promise<void> {
  try {
    const entries = await readDir(trashRoot);
    for (const entry of entries) {
      if (!entry.isFile || !entry.name) continue;
      // These files belong to img-need and are migrated by ensureImageNeedDirectory().
      if (isAvatarCacheFilename(entry.name) || isCustomBackgroundFilename(entry.name)) continue;
      const source = await join(trashRoot, entry.name);
      const target = await join(notesTrashDir, entry.name);
      try {
        if (await exists(target)) {
          await remove(source);
        } else {
          await rename(source, target);
        }
      } catch (error) {
        console.warn("Failed to partition legacy image trash:", entry.name, error);
      }
    }
  } catch (error) {
    console.warn("Failed to inspect legacy image trash:", error);
  }
}

async function ensureImageTrashDirectories(): Promise<{
  root: string;
  notes: string;
  canvas: string;
}> {
  const trashRoot = await join(await getDataRoot(), IMAGE_TRASH_DIR);
  const notesTrashDir = await join(trashRoot, IMAGE_TRASH_PARTITION_DIRS.notes);
  const canvasTrashDir = await join(trashRoot, IMAGE_TRASH_PARTITION_DIRS.canvas);
  await Promise.all([
    ensureDirectory(notesTrashDir),
    ensureDirectory(canvasTrashDir),
  ]);

  if (!legacyImageTrashMigrationPromise) {
    legacyImageTrashMigrationPromise = migrateLegacyImageTrashFiles(trashRoot, notesTrashDir);
  }
  await legacyImageTrashMigrationPromise;
  return { root: trashRoot, notes: notesTrashDir, canvas: canvasTrashDir };
}

export async function getImageTrashRootDirectory(): Promise<string> {
  return (await ensureImageTrashDirectories()).root;
}

export async function getImageTrashDirectory(partition: ImageTrashPartition = "notes"): Promise<string> {
  return (await ensureImageTrashDirectories())[partition];
}

async function ensureImageNeedDirectory(): Promise<string> {
  const dataRoot = await getDataRoot();
  const dir = await join(dataRoot, IMAGE_NEED_DIR);
  await ensureDirectory(dir);

  // Move avatar/background files created by older builds out of img-trash.
  const trashDir = await join(dataRoot, IMAGE_TRASH_DIR);
  if (await exists(trashDir)) {
    const entries = await readDir(trashDir);
    for (const entry of entries) {
      if (!entry.isFile || !entry.name) continue;
      if (!isAvatarCacheFilename(entry.name) && !isCustomBackgroundFilename(entry.name)) continue;
      const source = await join(trashDir, entry.name);
      const target = await join(dir, entry.name);
      try {
        if (!(await exists(target))) await rename(source, target);
      } catch (error) {
        console.warn("Failed to migrate retained image into img-need:", entry.name, error);
      }
    }
  }
  return dir;
}

export async function getImageNeedDirectory(): Promise<string> {
  if (!imageNeedDirectoryPromise) {
    imageNeedDirectoryPromise = ensureImageNeedDirectory();
  }
  return imageNeedDirectoryPromise;
}

// --- Todos ---
export async function loadTodos<T>(): Promise<T[]> {
  try {
    const base = await ensureDataDir();
    const path = await join(base, TODOS_FILE);
    if (await exists(path)) {
      const content = await readTextFile(path);
      return JSON.parse(content);
    }
  } catch (e) {
    console.error("Failed to load todos:", e);
  }
  return [];
}

export async function saveTodos<T>(todos: T[]): Promise<void> {
  try {
    const base = await ensureDataDir();
    const path = await join(base, TODOS_FILE);
    await writeJsonAtomic(path, todos);
    markKnowledgeDirty();
  } catch (e) {
    console.error("Failed to save todos:", e);
  }
}

// --- Notes ---
/** File names only: reading every body on boot is what this replaces. */
async function listNoteFileIds(base: string): Promise<string[]> {
  try {
    const entries = await readDir(base);
    return entries
      .filter((entry) => entry.isFile && entry.name.toLowerCase().endsWith(".md"))
      .map((entry) => entry.name.replace(/\.md$/i, ""))
      .filter(isSafeNoteId)
      .sort((a, b) => a.localeCompare(b));
  } catch (error) {
    console.warn("Failed to list note files:", error);
    return [];
  }
}

/**
 * Metadata for `.md` files, derived from their bodies.
 *
 * `onlyIds` limits the pass to the files the index does not describe yet — that
 * is the crash-recovery case (body on disk, index not updated). The full scan is
 * only used when no index survived at all.
 */
async function recoverNoteListFromFiles(base: string, onlyIds?: Set<string>): Promise<Note[]> {
  const allIds = await listNoteFileIds(base);
  const wanted = onlyIds ? allIds.filter((id) => onlyIds.has(id)) : allIds;
  const positionById = new Map(allIds.map((id, index) => [id, index]));

  const notes = await Promise.all(wanted.map(async (id): Promise<Note | null> => {
    const path = await join(base, `${id}.md`);
    try {
      const [content, info] = await Promise.all([readTextFile(path), stat(path)]);
      const modifiedAt = info.mtime?.toISOString() ?? new Date().toISOString();
      return {
        id,
        title: getTitleFromContent(content, id),
        content: "",
        tags: [],
        categoryId: null,
        pinned: false,
        // Stable position in the full directory listing, not in the subset.
        order: positionById.get(id) ?? 0,
        createdAt: modifiedAt,
        updatedAt: modifiedAt,
      };
    } catch (error) {
      console.warn("Failed to recover a note file:", id, error);
      return null;
    }
  }));
  return notes.filter((note): note is Note => note !== null);
}

interface NoteIndexPayload {
  notes: Note[];
  categories: NoteCategory[];
}

async function readNoteIndexFile(path: string): Promise<NoteIndexPayload | null> {
  if (!(await exists(path))) return null;
  try {
    const parsed = JSON.parse(await readTextFile(path));
    const rawNotes: unknown[] = Array.isArray(parsed)
      ? parsed
      : (Array.isArray(parsed?.notes) ? parsed.notes : []);
    const notes = rawNotes.filter((note): note is Note => isSafeNoteId((note as Note | null)?.id));
    if (notes.length !== rawNotes.length) {
      console.warn(
        `Dropped ${rawNotes.length - notes.length} note index entries with invalid ids:`,
        path,
      );
    }
    if (Array.isArray(parsed)) return { notes, categories: [] };
    return {
      notes,
      categories: Array.isArray(parsed?.categories) ? parsed.categories : [],
    };
  } catch (error) {
    console.warn("Failed to read note index candidate:", path, error);
    return null;
  }
}

export async function loadTodoLists(): Promise<TodoListData | null> {
  try {
    const base = await ensureDataDir();
    const path = await join(base, TODO_LISTS_FILE);
    if (await exists(path)) {
      const content = await readTextFile(path);
      return JSON.parse(content) as TodoListData;
    }
  } catch (e) {
    console.error("Failed to load todo lists:", e);
  }
  return null;
}

export async function saveTodoLists(data: TodoListData): Promise<void> {
  try {
    const base = await ensureDataDir();
    const path = await join(base, TODO_LISTS_FILE);
    await writeJsonAtomic(path, data);
    markKnowledgeDirty();
  } catch (e) {
    console.error("Failed to save todo lists:", e);
  }
}

/** Set when boot had to fall back to the backup because the primary index was unreadable. */
let noteIndexRecoveredFromBackup = false;

/** One-shot notice for the UI: true when the last boot restored the backup index. */
export function takeNoteIndexRecoveryNotice(): boolean {
  const recovered = noteIndexRecoveredFromBackup;
  noteIndexRecoveredFromBackup = false;
  return recovered;
}

/** Ids present in the recycle-bin manifest: a `.md` for one of these must not be re-adopted. */
async function readTrashedNoteIds(): Promise<Set<string>> {
  try {
    const notesDir = await join(await getDataRoot(), NOTE_TRASH_DIR, NOTE_TRASH_NOTES_SUBDIR);
    const entries = await readTrashIndex(notesDir);
    return new Set(entries.map((entry) => entry.id));
  } catch (error) {
    console.warn("Failed to read the note trash manifest for tombstone filtering:", error);
    return new Set();
  }
}

async function readNoteList(): Promise<{ notes: Note[]; categories: NoteCategory[] }> {
  const base = await ensureNotesDir();
  try {
    const indexPath = await join(base, NOTE_INDEX_FILE);
    const backupPath = await join(base, NOTE_INDEX_BACKUP_FILE);
    const [primary, backup] = await Promise.all([
      readNoteIndexFile(indexPath),
      readNoteIndexFile(backupPath),
    ]);

    // Both indexes unusable: the directory is the only source left, so this is
    // the one path that still reads every body.
    if (!primary && !backup) {
      return { notes: await recoverNoteListFromFiles(base), categories: [] };
    }

    // A readable primary is the single authority: it is the newest generation
    // and already reflects deletions. The backup only takes over when the
    // primary is missing or corrupt. Comparing "coverage" against the backup
    // let an older generation revive deleted notes and roll back every later
    // rename whenever the backup happened to describe more files.
    if (!primary) noteIndexRecoveredFromBackup = true;
    const selected = primary ?? backup;
    if (!selected) {
      return { notes: await recoverNoteListFromFiles(base), categories: [] };
    }

    const knownIds = new Set(selected.notes.map((note) => note.id));
    // Only the files the index does not describe need their body read.
    const fileIds = await listNoteFileIds(base);
    const missing = new Set(fileIds.filter((id) => !knownIds.has(id)));
    if (missing.size > 0) {
      // A file whose id sits in the recycle-bin manifest was deleted on
      // purpose. Re-adopting it (e.g. a mirror that survived a failed move)
      // would resurrect the note as a brand-new entry; skip it, never delete it.
      const trashedIds = await readTrashedNoteIds();
      for (const id of trashedIds) missing.delete(id);
    }
    const recovered = missing.size > 0
      ? await recoverNoteListFromFiles(base, missing)
      : [];
    return { notes: [...selected.notes, ...recovered], categories: selected.categories };
  } catch (e) {
    console.error("Failed to load note list:", e);
  }
  return { notes: await recoverNoteListFromFiles(base), categories: [] };
}

/**
 * The index is the only place that knows which notes are file-backed, so every
 * load re-registers them for the two content chokepoints (`loadNoteContent`,
 * `saveNoteContent`). Without this, opening a linked note in a fresh session
 * would read and write the mirror and silently stop touching the source.
 */
export async function loadNoteList(): Promise<{ notes: Note[]; categories: NoteCategory[] }> {
  const result = await readNoteList();
  linkedSources.clear();
  for (const note of result.notes) {
    if (typeof note.sourcePath === "string" && note.sourcePath) {
      linkedSources.set(note.id, { path: note.sourcePath, mirror: true });
    }
  }
  return result;
}

interface NoteIndexEntry {
  id: string;
  title: string;
  tags: string[];
  categoryId?: string | null;
  /** Absolute path of the file this note edits; absent for ordinary notes. */
  sourcePath?: string | null;
  pinned?: boolean;
  order: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Every write goes through one promise chain.
 *
 * Two overlapping saves used to share the fixed `index.json.tmp`: the first
 * `rename` moved the file away and the second one then failed with "source does
 * not exist", which the catch below swallowed — leaving no index at all until the
 * next save. Serializing is cheaper than making the writer re-entrant.
 */
let noteIndexWriteChain: Promise<void> = Promise.resolve();
let noteIndexWritesInFlight = 0;

/** Resolves when every index write queued so far has settled (quit path). */
export function flushNoteIndexWrites(): Promise<void> {
  return noteIndexWriteChain;
}

/** True while an index write is queued or running. */
export function hasPendingNoteIndexWrite(): boolean {
  return noteIndexWritesInFlight > 0;
}

export function saveNoteIndex(
  notes: NoteIndexEntry[],
  categories: NoteCategory[] = [],
): Promise<void> {
  noteIndexWritesInFlight += 1;
  const job = noteIndexWriteChain
    .then(() => writeNoteIndex(notes, categories))
    .finally(() => {
      noteIndexWritesInFlight = Math.max(0, noteIndexWritesInFlight - 1);
    });
  // Keep the chain alive after a failure, otherwise one rejected write blocks
  // every later save for the rest of the session.
  noteIndexWriteChain = job.catch(() => undefined);
  return job;
}

async function writeNoteIndex(
  notes: NoteIndexEntry[],
  categories: NoteCategory[],
): Promise<void> {
  try {
    const base = await ensureNotesDir();
    const indexPath = await join(base, NOTE_INDEX_FILE);
    const backupPath = await join(base, NOTE_INDEX_BACKUP_FILE);
    // Unique per write: even if a future caller bypasses the chain, two writers
    // can never collide on the same temp file.
    const tempPath = await join(
      base,
      `${NOTE_INDEX_FILE}.${crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}.tmp`,
    );
    // Snapshot the generation being replaced, whatever its note count — a
    // deletion that shrank the list is exactly the generation that used to be
    // skipped, freezing the backup on an older state while every later rename
    // lived only in the primary. Read once and reuse that text.
    let previousRaw: string | null = null;
    if (await exists(indexPath)) {
      try {
        const raw = await readTextFile(indexPath);
        JSON.parse(raw);
        previousRaw = raw;
      } catch {
        // A corrupt primary is not worth keeping: copying it over the backup
        // would destroy the one good generation left.
        previousRaw = null;
      }
    }
    if (previousRaw !== null) {
      await writeTextFile(backupPath, previousRaw);
    }
    await writeTextFile(tempPath, JSON.stringify({ notes, categories }, null, 2));
    try {
      // On Windows this is MoveFileEx(MOVEFILE_REPLACE_EXISTING), so the target
      // never disappears even for a moment.
      await rename(tempPath, indexPath);
    } catch {
      // Filesystems that refuse to replace an existing target: fall back to the
      // old remove-then-rename. Only reachable in that case, not on every save.
      if (await exists(indexPath)) await remove(indexPath);
      await rename(tempPath, indexPath);
    }
    markKnowledgeDirty();
  } catch (e) {
    console.error("Failed to save note index:", e);
    throw e;
  }
}

/**
 * A note whose body lives in a file the user owns, not in `<data>/notes`.
 *
 * `mirror` says whether the notebook keeps a copy under `notes/<id>.md`. An
 * un-imported file opened from Explorer has no mirror (writing one would make
 * `loadNoteList()` recover it as a note the user never added); once the user
 * imports it, every save updates the source and the mirror together, and the
 * source stays the authority.
 */
interface LinkedSource {
  path: string;
  mirror: boolean;
}

const linkedSources = new Map<string, LinkedSource>();

/**
 * Ids whose delete is in flight (or just finished). A save arriving from an
 * autosave timer, a flush or a sticky window while the note is leaving must be
 * rejected instead of recreating `notes/<id>.md` behind the recycle bin's back.
 */
const deletingNoteIds = new Set<string>();

export function markNoteDeleting(id: string): void {
  if (isSafeNoteId(id)) deletingNoteIds.add(id);
}

export function clearNoteDeleting(id: string): void {
  deletingNoteIds.delete(id);
}

export function isNoteBeingDeleted(id: string): boolean {
  return deletingNoteIds.has(id);
}

export function registerLinkedNoteSource(
  id: string,
  path: string,
  options: { mirror?: boolean } = {},
): void {
  if (!isSafeNoteId(id) || !path) return;
  linkedSources.set(id, { path, mirror: options.mirror ?? true });
}

export function unregisterLinkedNoteSource(id: string): void {
  linkedSources.delete(id);
}

export function getLinkedNoteSource(id: string): LinkedSource | undefined {
  return linkedSources.get(id);
}

interface ExternalNotePayload {
  id: string;
  path: string;
  title: string;
  content: string;
}

export type NoteSaveStatus = "ok" | "conflict" | "missing" | "denied" | "unsupported";

export interface NoteSaveResult {
  status: NoteSaveStatus;
  /** Human-readable detail for the log and for the status bar. */
  message?: string;
  /** Only on `conflict`: what the file holds now, so "reload" needs no extra call. */
  diskContent?: string;
}

async function readLinkedSource(path: string): Promise<string | null> {
  try {
    const info = await invoke<ExternalNotePayload>("external_note_read_path", { path });
    return info.content;
  } catch (error) {
    // The file may be on an unplugged drive, renamed, or deleted. The mirror
    // below is exactly for that case; the caller decides how to surface it.
    console.warn("Failed to read the linked source file:", path, error);
    return null;
  }
}

export async function loadNoteContent(id: string): Promise<string> {
  // A single corrupt id must never break boot or a window load.
  if (!isSafeNoteId(id)) {
    console.warn("Refusing to load a note with an invalid id:", id);
    return "";
  }
  const link = linkedSources.get(id);
  if (link) {
    const fromSource = await readLinkedSource(link.path);
    if (fromSource !== null) return fromSource;
  }
  try {
    const base = await ensureNotesDir();
    const path = await join(base, `${id}.md`);
    if (await exists(path)) {
      return await readTextFile(path);
    }
  } catch (e) {
    console.error("Failed to load note content:", e);
  }
  return "";
}

function errorCode(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : "";
  }
  return "";
}

function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return error instanceof Error ? error.message : String(error);
}

async function saveLinkedNote(
  id: string,
  link: LinkedSource,
  content: string,
  force: boolean,
): Promise<NoteSaveResult> {
  if (deletingNoteIds.has(id)) {
    return { status: "missing", message: "The note is being deleted." };
  }
  try {
    await invoke("external_note_write", { path: link.path, content, force });
  } catch (error) {
    const code = errorCode(error);
    if (code === "EXTERNAL_WRITE_CONFLICT") {
      let diskContent: string | undefined;
      try {
        const info = await invoke<ExternalNotePayload>("external_note_read_path", {
          path: link.path,
        });
        diskContent = info.content;
        registerLinkedNoteSource(id, info.path, { mirror: link.mirror });
      } catch (readError) {
        console.warn("Failed to read the conflicted file:", link.path, readError);
      }
      return { status: "conflict", message: errorMessage(error), diskContent };
    }
    if (code === "EXTERNAL_FILE_MISSING") {
      return { status: "missing", message: errorMessage(error) };
    }
    if (code === "EXTERNAL_ENCODING_UNSUPPORTED") {
      return { status: "unsupported", message: errorMessage(error) };
    }
    console.error("Failed to save the linked note:", link.path, error);
    return { status: "denied", message: errorMessage(error) };
  }

  if (link.mirror) {
    // The source already holds the text, so a failed mirror is a warning, not a
    // lost edit: the next save rewrites it, and `loadNoteContent` reads the
    // source anyway.
    await writeNoteMirror(id, content);
  }
  markNoteContentDirty(id);
  return { status: "ok" };
}

export async function saveNoteContent(id: string, content: string): Promise<NoteSaveResult> {
  assertSafeNoteId(id);
  if (deletingNoteIds.has(id)) {
    return { status: "missing", message: "The note is being deleted." };
  }
  const link = linkedSources.get(id);
  if (link) return saveLinkedNote(id, link, content, false);

  try {
    const base = await ensureNotesDir();
    const path = await join(base, `${id}.md`);
    await writeFileAtomic(path, content);
    // Name the note so the knowledge index only re-reads this one body.
    markNoteContentDirty(id);
    return { status: "ok" };
  } catch (e) {
    console.error("Failed to save note content:", e);
    return { status: "denied", message: errorMessage(e) };
  }
}

/** "Keep mine": the user decided the buffer wins over the file on disk. */
export async function forceSaveNoteContent(id: string, content: string): Promise<NoteSaveResult> {
  assertSafeNoteId(id);
  const link = linkedSources.get(id);
  if (!link) return saveNoteContent(id, content);
  return saveLinkedNote(id, link, content, true);
}

/**
 * Write `notes/<id>.md`. Used for a linked note's mirror and for the one-time
 * migration that preserves an old imported copy.
 */
export async function writeNoteMirror(id: string, content: string): Promise<void> {
  assertSafeNoteId(id);
  try {
    const base = await ensureNotesDir();
    await writeFileAtomic(await join(base, `${id}.md`), content);
  } catch (e) {
    console.error("Failed to write the note mirror:", id, e);
  }
}

function normalizeImageExtension(extension: string): string {
  const normalized = extension.toLowerCase().replace(/[^a-z0-9]/g, "");
  return normalized || "png";
}

function isAvatarCacheFilename(filename: string): boolean {
  return new RegExp(`^${AVATAR_CACHE_PREFIX}[A-Za-z0-9_-]+\\.(?:jpg|jpeg|png|webp)$`, "i").test(filename);
}

function isCustomBackgroundFilename(filename: string): boolean {
  return new RegExp(`^${CUSTOM_BACKGROUND_PREFIX}[A-Za-z0-9_-]+\\.(?:jpg|jpeg|png|webp)$`, "i").test(filename);
}

export interface StoredImageHistoryItem {
  filename: string;
  path: string;
  modifiedAt: number;
}

function safeAvatarUserId(userId: string): string {
  return userId.replace(/[^A-Za-z0-9_-]/g, "-");
}

function isAvatarFilenameForUser(filename: string, userId: string): boolean {
  const prefix = `${AVATAR_CACHE_PREFIX}${safeAvatarUserId(userId)}`;
  return filename.startsWith(`${prefix}.`) || filename.startsWith(`${prefix}-`);
}

async function listImageHistory(predicate: (filename: string) => boolean): Promise<StoredImageHistoryItem[]> {
  const dir = await getImageNeedDirectory();
  const entries = await readDir(dir);
  const items = await Promise.all(entries
    .filter((entry) => entry.isFile && entry.name && predicate(entry.name))
    .map(async (entry) => {
      const path = await join(dir, entry.name!);
      const info = await stat(path);
      return {
        filename: entry.name!,
        path,
        modifiedAt: info.mtime ? new Date(info.mtime).getTime() : 0,
      };
    }));
  return items.sort((a, b) => b.modifiedAt - a.modifiedAt);
}

/** Keep every uploaded avatar in img-need so it remains available in history. */
export async function saveAvatarCache(userId: string, dataUrl: string): Promise<string> {
  const match = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) throw new Error("Unsupported avatar data");

  const id = typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const filename = `${AVATAR_CACHE_PREFIX}${safeAvatarUserId(userId)}-${id}.jpg`;
  const imageNeedDir = await getImageNeedDirectory();

  const binary = atob(match[2]);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  await writeFile(await join(imageNeedDir, filename), bytes);
  return filename;
}

export async function listAvatarHistory(userId: string): Promise<StoredImageHistoryItem[]> {
  return listImageHistory((filename) => isAvatarFilenameForUser(filename, userId));
}

export async function loadAvatarCacheDataUrl(filename: string, userId: string): Promise<string> {
  if (!isAvatarCacheFilename(filename) || !isAvatarFilenameForUser(filename, userId)) {
    throw new Error("Invalid avatar history filename");
  }
  const bytes = await readFile(await join(await getImageNeedDirectory(), filename));
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return `data:image/jpeg;base64,${btoa(binary)}`;
}

export async function deleteAvatarCache(filename: string, userId: string): Promise<void> {
  if (!isAvatarCacheFilename(filename) || !isAvatarFilenameForUser(filename, userId)) return;
  const path = await join(await getImageNeedDirectory(), filename);
  if (await exists(path)) await remove(path);
}

/** Keep every uploaded app background in img-need so it remains available in history. */
export async function saveCustomBackground(data: Uint8Array, extension: string): Promise<string> {
  const normalizedExtension = normalizeImageExtension(extension);
  if (!new Set(["jpg", "jpeg", "png", "webp"]).has(normalizedExtension)) {
    throw new Error("Unsupported background image type");
  }

  const id = typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const filename = `${CUSTOM_BACKGROUND_PREFIX}${id}.${normalizedExtension}`;
  await writeFile(await join(await getImageNeedDirectory(), filename), data);
  return filename;
}

export async function listCustomBackgroundHistory(): Promise<StoredImageHistoryItem[]> {
  return listImageHistory(isCustomBackgroundFilename);
}

export async function resolveCustomBackground(filename: string): Promise<string | null> {
  if (!isCustomBackgroundFilename(filename)) return null;
  try {
    const path = await join(await getImageNeedDirectory(), filename);
    return await exists(path) ? path : null;
  } catch {
    return null;
  }
}

export async function deleteCustomBackground(filename: string): Promise<void> {
  if (!isCustomBackgroundFilename(filename)) return;
  const path = await join(await getImageNeedDirectory(), filename);
  if (await exists(path)) await remove(path);
}

export async function saveImageAttachment(
  data: Uint8Array,
  extension: string,
): Promise<string> {
  const imageDir = await ensureImageDir();
  const id = typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const filename = `${id}.${normalizeImageExtension(extension)}`;
  const path = await join(imageDir, filename);
  await writeFile(path, data);
  return filename;
}

export async function resolveImageAttachment(filename: string): Promise<string | null> {
  // Attachment references are intentionally limited to generated filenames;
  // never allow a Markdown link to escape the data/img directory.
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/.test(filename)) return null;
  try {
    const dataRoot = await getDataRoot();
    const imageDir = await join(dataRoot, IMAGES_DIR);
    const path = await join(imageDir, filename);
    if (await exists(path)) return path;

    // An attachment may have been moved to the reversible trash after a
    // mistaken edit. Restore it lazily when the user undoes that edit.
    const trashPath = await join(await getImageTrashDirectory("notes"), filename);
    if (!(await exists(trashPath))) return null;
    await ensureDirectory(imageDir);
    await rename(trashPath, path);
    return path;
  } catch {
    return null;
  }
}

const ATTACHMENT_REFERENCE_PATTERN = /attachment:\/\/([A-Za-z0-9_-]+\.[A-Za-z0-9]+)/gi;

export async function cleanupUnusedImageAttachments(): Promise<void> {
  try {
    const dataRoot = await getDataRoot();
    const imageDir = await join(dataRoot, IMAGES_DIR);
    if (!(await exists(imageDir))) return;
    const trashDir = await getImageTrashDirectory("notes");

    const referenced = new Set<string>();
    const notesDir = await join(dataRoot, NOTES_DIR);
    if (await exists(notesDir)) {
      const noteEntries = await readDir(notesDir);
      for (const entry of noteEntries) {
        if (!entry.isFile || !entry.name?.toLowerCase().endsWith(".md")) continue;
        try {
          const content = await readTextFile(await join(notesDir, entry.name));
          for (const match of content.matchAll(ATTACHMENT_REFERENCE_PATTERN)) {
            referenced.add(match[1].toLowerCase());
          }
        } catch {
          // A single unreadable note must not block cleanup of other files.
        }
      }
    }

    // Restore references that were previously quarantined after an edit.
    for (const filename of referenced) {
      const activePath = await join(imageDir, filename);
      const trashPath = await join(trashDir, filename);
      if (!(await exists(activePath)) && (await exists(trashPath))) {
        await rename(trashPath, activePath);
      }
    }

    const imageEntries = await readDir(imageDir);
    for (const entry of imageEntries) {
      if (!entry.isFile || !entry.name) continue;
      if (referenced.has(entry.name.toLowerCase())) continue;
      try {
        const sourcePath = await join(imageDir, entry.name);
        const trashPath = await join(trashDir, entry.name);
        if (await exists(trashPath)) await remove(trashPath);
        await rename(sourcePath, trashPath);
      } catch (error) {
        console.warn("Failed to quarantine unused image attachment:", entry.name, error);
      }
    }

    const trashEntries = await readDir(trashDir);
    const retentionMs = getTrashRetentionMs();
    if (retentionMs !== null) {
      const expiration = Date.now() - retentionMs;
      for (const entry of trashEntries) {
        if (!entry.isFile || !entry.name) continue;
        if (referenced.has(entry.name.toLowerCase())) continue;
        try {
          const info = await stat(await join(trashDir, entry.name));
          if (info.mtime && new Date(info.mtime).getTime() > expiration) continue;
          await remove(await join(trashDir, entry.name));
        } catch (error) {
          console.warn("Failed to purge expired image attachment:", entry.name, error);
        }
      }
    }
  } catch (error) {
    console.warn("Failed to clean unused image attachments:", error);
  }
}

export async function deleteNoteFile(id: string): Promise<boolean> {
  assertSafeNoteId(id);
  try {
    const base = await ensureNotesDir();
    const path = await join(base, `${id}.md`);
    if (await exists(path)) {
      await remove(path);
    }
    // A linked note's mirror is what gets deleted here; the user's file at
    // `sourcePath` is deliberately untouched.
    linkedSources.delete(id);
    await cleanupUnusedImageAttachments();
    return true;
  } catch (e) {
    console.error("Failed to delete note file:", e);
    return false;
  }
}

// --- Note Recycle Bin ---
// Layout: <data>/trash/notes/<id>.md, <data>/trash/notes/img/<file>, <data>/trash/notes/index.json.
// The manifest is the single source of truth for metadata, including deletedAt.

export interface TrashNoteEntry {
  id: string;
  title: string;
  tags: string[];
  categoryId: string | null;
  categoryName: string | null;
  /** Kept so a restored linked note still edits the file it came from. */
  sourcePath?: string | null;
  pinned: boolean;
  order: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string;
  attachments: string[];
}

export interface RestoredTrashNote {
  note: Note;
  missingAttachments: string[];
}

async function ensureNoteTrashDirectories(): Promise<{ notesDir: string; imagesDir: string }> {
  const root = await join(await getDataRoot(), NOTE_TRASH_DIR);
  const notesDir = await join(root, NOTE_TRASH_NOTES_SUBDIR);
  const imagesDir = await join(notesDir, NOTE_TRASH_IMAGES_SUBDIR);
  await ensureDirectory(notesDir);
  await ensureDirectory(imagesDir);
  return { notesDir, imagesDir };
}

function normalizeTrashEntry(raw: unknown): TrashNoteEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== "string" || !value.id) return null;
  const now = new Date().toISOString();
  return {
    id: value.id,
    title: typeof value.title === "string" ? value.title : "",
    tags: Array.isArray(value.tags)
      ? value.tags.filter((tag): tag is string => typeof tag === "string")
      : [],
    categoryId: typeof value.categoryId === "string" ? value.categoryId : null,
    categoryName: typeof value.categoryName === "string" ? value.categoryName : null,
    sourcePath: typeof value.sourcePath === "string" ? value.sourcePath : null,
    pinned: value.pinned === true,
    order: typeof value.order === "number" && Number.isFinite(value.order) ? value.order : 0,
    createdAt: typeof value.createdAt === "string" ? value.createdAt : now,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : now,
    deletedAt: typeof value.deletedAt === "string" ? value.deletedAt : now,
    attachments: Array.isArray(value.attachments)
      ? value.attachments.filter((name): name is string => typeof name === "string")
      : [],
  };
}

async function readTrashIndex(notesDir: string): Promise<TrashNoteEntry[]> {
  const path = await join(notesDir, NOTE_TRASH_INDEX_FILE);
  if (!(await exists(path))) return [];
  try {
    const parsed = JSON.parse(await readTextFile(path));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeTrashEntry)
      // The manifest is a plain file: an entry whose id cannot be a file name
      // is unusable, and every caller turns one into a path.
      .filter((entry): entry is TrashNoteEntry => entry !== null && isSafeNoteId(entry.id));
  } catch (error) {
    console.warn("Failed to read note trash index:", error);
    return [];
  }
}

async function writeTrashIndex(notesDir: string, entries: TrashNoteEntry[]): Promise<void> {
  await writeTextFile(await join(notesDir, NOTE_TRASH_INDEX_FILE), JSON.stringify(entries, null, 2));
}

function collectAttachmentNames(content: string): string[] {
  const names = new Set<string>();
  for (const match of content.matchAll(ATTACHMENT_REFERENCE_PATTERN)) {
    names.add(match[1].toLowerCase());
  }
  return [...names];
}

/** True when the retention window of a trash entry has already elapsed. */
export function isTrashEntryExpired(deletedAt: string, now = Date.now()): boolean {
  const retentionMs = getTrashRetentionMs();
  if (retentionMs === null) return false;
  const deletedTime = Date.parse(deletedAt);
  if (Number.isNaN(deletedTime)) return true;
  return deletedTime + retentionMs <= now;
}

export async function listTrashNotes(): Promise<TrashNoteEntry[]> {
  try {
    const { notesDir } = await ensureNoteTrashDirectories();
    const entries = await readTrashIndex(notesDir);
    const valid: TrashNoteEntry[] = [];
    for (const entry of entries) {
      if (await exists(await join(notesDir, `${entry.id}.md`))) valid.push(entry);
    }
    // Drop manifest records whose content file is gone so the UI never shows ghosts.
    if (valid.length !== entries.length) await writeTrashIndex(notesDir, valid);
    return valid.sort((a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt));
  } catch (error) {
    console.error("Failed to list trash notes:", error);
    return [];
  }
}

/**
 * Move a note into the recycle bin, carrying its image attachments along.
 * When the recycle bin is disabled the note is deleted permanently instead.
 *
 * Returns true when the note left the active library (trashed or permanently
 * deleted) and false when the move failed, so the caller can roll the list
 * entry back instead of silently dropping a note that still exists on disk.
 */
export async function moveNoteToTrash(
  note: Note,
  categoryName?: string | null,
): Promise<boolean> {
  assertSafeNoteId(note.id);
  try {
    if (getTrashRetentionDays() === TRASH_RETENTION_DISABLED) {
      return await deleteNoteFile(note.id);
    }

    const notesDir = await ensureNotesDir();
    const sourcePath = await join(notesDir, `${note.id}.md`);
    const hasSourceFile = await exists(sourcePath);
    const content = hasSourceFile ? await readTextFile(sourcePath) : note.content ?? "";
    const { notesDir: trashNotesDir, imagesDir: trashImagesDir } = await ensureNoteTrashDirectories();

    // Write the content first so a crash in the middle never loses text.
    await writeTextFile(await join(trashNotesDir, `${note.id}.md`), content);

    const imageDir = await join(await getDataRoot(), IMAGES_DIR);
    const attachments: string[] = [];
    for (const filename of collectAttachmentNames(content)) {
      const source = await join(imageDir, filename);
      if (!(await exists(source))) continue;
      try {
        const target = await join(trashImagesDir, filename);
        if (await exists(target)) await remove(target);
        await rename(source, target);
        attachments.push(filename);
      } catch (error) {
        console.warn("Failed to move attachment into the note trash:", filename, error);
      }
    }

    if (hasSourceFile) await remove(sourcePath);
    linkedSources.delete(note.id);

    const entry: TrashNoteEntry = {
      id: note.id,
      title: note.title,
      tags: note.tags ?? [],
      categoryId: note.categoryId ?? null,
      categoryName: categoryName ?? null,
      sourcePath: note.sourcePath ?? null,
      pinned: note.pinned ?? false,
      order: typeof note.order === "number" ? note.order : 0,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      deletedAt: new Date().toISOString(),
      attachments,
    };
    const existing = await readTrashIndex(trashNotesDir);
    await writeTrashIndex(trashNotesDir, [entry, ...existing.filter((item) => item.id !== note.id)]);

    await cleanupUnusedImageAttachments();
    return true;
  } catch (error) {
    console.error("Failed to move note into the recycle bin:", error);
    // A failure after `linkedSources.delete` must not turn a restored linked
    // note into a plain mirror-backed one: the source is still its authority.
    if (typeof note.sourcePath === "string" && note.sourcePath) {
      linkedSources.set(note.id, { path: note.sourcePath, mirror: true });
    }
    return false;
  }
}

export async function restoreTrashNote(id: string): Promise<RestoredTrashNote | null> {
  assertSafeNoteId(id);
  try {
    const { notesDir: trashNotesDir, imagesDir: trashImagesDir } = await ensureNoteTrashDirectories();
    const entries = await readTrashIndex(trashNotesDir);
    const entry = entries.find((item) => item.id === id);
    if (!entry) return null;

    const trashPath = await join(trashNotesDir, `${id}.md`);
    const content = (await exists(trashPath)) ? await readTextFile(trashPath) : "";
    const notesDir = await ensureNotesDir();
    // Restore the content first so image lookups during the next editor load succeed.
    await writeTextFile(await join(notesDir, `${id}.md`), content);

    const imageDir = await ensureImageDir();
    const missingAttachments: string[] = [];
    for (const filename of entry.attachments) {
      const source = await join(trashImagesDir, filename);
      if (!(await exists(source))) {
        missingAttachments.push(filename);
        continue;
      }
      try {
        const target = await join(imageDir, filename);
        if (await exists(target)) {
          await remove(source);
        } else {
          await rename(source, target);
        }
      } catch (error) {
        console.warn("Failed to restore attachment from the note trash:", filename, error);
        missingAttachments.push(filename);
      }
    }

    if (await exists(trashPath)) await remove(trashPath);
    await writeTrashIndex(trashNotesDir, entries.filter((item) => item.id !== id));
    if (entry.sourcePath) registerLinkedNoteSource(entry.id, entry.sourcePath, { mirror: true });

    return {
      note: {
        id: entry.id,
        title: entry.title,
        content,
        tags: entry.tags,
        categoryId: entry.categoryId,
        sourcePath: entry.sourcePath ?? null,
        pinned: entry.pinned,
        order: entry.order,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      },
      missingAttachments,
    };
  } catch (error) {
    console.error("Failed to restore note from the recycle bin:", error);
    return null;
  }
}

export async function purgeTrashNote(id: string): Promise<void> {
  assertSafeNoteId(id);
  try {
    const { notesDir: trashNotesDir, imagesDir: trashImagesDir } = await ensureNoteTrashDirectories();
    const entries = await readTrashIndex(trashNotesDir);
    const entry = entries.find((item) => item.id === id);
    if (!entry) return;

    const trashPath = await join(trashNotesDir, `${id}.md`);
    if (await exists(trashPath)) await remove(trashPath);
    for (const filename of entry.attachments) {
      const attachmentPath = await join(trashImagesDir, filename);
      if (await exists(attachmentPath)) await remove(attachmentPath);
    }
    await writeTrashIndex(trashNotesDir, entries.filter((item) => item.id !== id));
  } catch (error) {
    console.error("Failed to purge a trash note:", error);
  }
}

export async function emptyNoteTrash(): Promise<void> {
  try {
    const { notesDir: trashNotesDir, imagesDir: trashImagesDir } = await ensureNoteTrashDirectories();
    for (const entry of await readDir(trashNotesDir)) {
      if (!entry.isFile || !entry.name?.toLowerCase().endsWith(".md")) continue;
      await remove(await join(trashNotesDir, entry.name));
    }
    for (const entry of await readDir(trashImagesDir)) {
      if (!entry.isFile || !entry.name) continue;
      await remove(await join(trashImagesDir, entry.name));
    }
    await writeTrashIndex(trashNotesDir, []);
  } catch (error) {
    console.error("Failed to empty the note recycle bin:", error);
  }
}

/** Delete every trash entry whose retention window has elapsed. */
export async function purgeExpiredNoteTrash(now = Date.now()): Promise<number> {
  try {
    const { notesDir: trashNotesDir, imagesDir: trashImagesDir } = await ensureNoteTrashDirectories();
    const entries = await readTrashIndex(trashNotesDir);
    if (entries.length === 0) return 0;

    const keep: TrashNoteEntry[] = [];
    const expired: TrashNoteEntry[] = [];
    for (const entry of entries) {
      if (isTrashEntryExpired(entry.deletedAt, now)) {
        expired.push(entry);
      } else {
        keep.push(entry);
      }
    }
    if (expired.length === 0) return 0;

    for (const entry of expired) {
      const trashPath = await join(trashNotesDir, `${entry.id}.md`);
      if (await exists(trashPath)) await remove(trashPath);
      for (const filename of entry.attachments) {
        const attachmentPath = await join(trashImagesDir, filename);
        if (await exists(attachmentPath)) await remove(attachmentPath);
      }
    }
    await writeTrashIndex(trashNotesDir, keep);
    return expired.length;
  } catch (error) {
    console.error("Failed to purge expired trash notes:", error);
    return 0;
  }
}

// --- App Icon ---
const ICON_FILE = "app-icon.png";

export async function saveIconData(data: Uint8Array): Promise<void> {
  try {
    const base = await ensureDataDir();
    const path = await join(base, ICON_FILE);
    await writeFile(path, data);
  } catch (e) {
    console.error("Failed to save icon:", e);
  }
}

export async function loadIconData(): Promise<Uint8Array | null> {
  try {
    const base = await ensureDataDir();
    const path = await join(base, ICON_FILE);
    if (await exists(path)) {
      return new Uint8Array(await readFile(path));
    }
  } catch (e) {
    console.error("Failed to load icon:", e);
  }
  return null;
}

// --- Fonts ---
export async function loadSavedFonts(): Promise<
  { name: string; family: string; path: string }[]
> {
  try {
    const base = await ensureDataDir();
    const path = await join(base, FONTS_FILE);
    if (await exists(path)) {
      const content = await readTextFile(path);
      return JSON.parse(content);
    }
  } catch (e) {
    console.error("Failed to load fonts:", e);
  }
  return [];
}

export async function saveFontList(
  fonts: { name: string; family: string; path: string }[]
): Promise<void> {
  try {
    const base = await ensureDataDir();
    const path = await join(base, FONTS_FILE);
    await writeTextFile(path, JSON.stringify(fonts, null, 2));
  } catch (e) {
    console.error("Failed to save fonts:", e);
  }
}

// --- Settings ---
export async function loadSettings(): Promise<Record<string, unknown>> {
  try {
    const base = await ensureDataDir();
    const path = await join(base, SETTINGS_FILE);
    if (await exists(path)) {
      const content = await readTextFile(path);
      return JSON.parse(content);
    }
  } catch (e) {
    console.error("Failed to load settings:", e);
  }
  return {};
}

let settingsWriteChain: Promise<void> = Promise.resolve();

/**
 * Settings saves are serialized like the note index and expose a flush hook so
 * the quit path can wait for the last write instead of racing `app.exit(0)`.
 */
export function saveSettings(settings: Record<string, unknown>): Promise<void> {
  const payload = JSON.stringify(settings);
  const job = settingsWriteChain.then(async () => {
    try {
      const base = await ensureDataDir();
      const path = await join(base, SETTINGS_FILE);
      await writeJsonAtomic(path, JSON.parse(payload));
    } catch (e) {
      console.error("Failed to save settings:", e);
      throw e;
    }
  });
  settingsWriteChain = job.catch(() => undefined);
  return job;
}

/** Resolves when every settings write queued so far has settled (quit path). */
export function flushSettingsWrites(): Promise<void> {
  return settingsWriteChain;
}

// --- UI session state (open note tabs) ---
// Kept in its own file so that a corrupted or reset tab session can never
// damage user settings, and so the settings payload stays a pure preference bag.
export interface StoredUiState {
  tabs: { id: string }[];
  activeId: string | null;
  /** Pinned linked-folder document keys (`local:<folderId>:<relPath>`). */
  localTabs?: string[];
  activeLocalTab?: string | null;
}

export async function loadUiState(): Promise<StoredUiState> {
  try {
    const base = await ensureDataDir();
    const path = await join(base, UI_STATE_FILE);
    if (await exists(path)) {
      const content = await readTextFile(path);
      const parsed = JSON.parse(content) as Partial<StoredUiState>;
      return {
        tabs: Array.isArray(parsed.tabs)
          ? parsed.tabs.filter((tab): tab is { id: string } => typeof tab?.id === "string")
          : [],
        activeId: typeof parsed.activeId === "string" ? parsed.activeId : null,
        localTabs: Array.isArray(parsed.localTabs)
          ? parsed.localTabs.filter((id): id is string => typeof id === "string")
          : [],
        activeLocalTab: typeof parsed.activeLocalTab === "string" ? parsed.activeLocalTab : null,
      };
    }
  } catch (e) {
    console.error("Failed to load ui state:", e);
  }
  return { tabs: [], activeId: null, localTabs: [], activeLocalTab: null };
}

export async function saveUiState(state: StoredUiState): Promise<void> {
  try {
    const base = await ensureDataDir();
    const path = await join(base, UI_STATE_FILE);
    await writeJsonAtomic(path, state);
  } catch (e) {
    console.error("Failed to save ui state:", e);
  }
}

// --- Announcement feed (disk cache + read marks) ---
//
// The feed itself is remote (`announcements.json` in the repository); these two
// files are its cross-launch cache and the "already read" marks (decision log
// D4 / D8). Everything here is best-effort: an unreadable cache only costs one
// network request and a lost read mark only re-shows a dot, so nothing on this
// path is allowed to throw into the boot chain.
const ANNOUNCEMENTS_DIR = "announcements";
const ANNOUNCEMENT_CACHE_FILE = "cache.json";
const ANNOUNCEMENT_SEEN_FILE = "seen.json";
const ANNOUNCEMENT_DISMISSED_FILE = "dismissed.json";
const ANNOUNCEMENT_SCHEMA_VERSION = 1;
/** Bounds `seen.json` / `dismissed.json`: marks outlive the items they point at. */
const ANNOUNCEMENT_MARK_LIMIT = 200;

export interface StoredAnnouncementCache {
  schemaVersion: number;
  /** Epoch ms of the fetch that produced `items`; TTL is a relative difference. */
  fetchedAt: number;
  /**
   * Response `ETag`, kept for a possible future conditional request. It is
   * stored but never sent today: an unauthenticated `304` is not guaranteed to
   * be exempt from the rate limit (GitHub documents the authenticated case
   * only), so sending `If-None-Match` would buy bandwidth but no quota.
   */
  etag: string | null;
  /** Validated feed items, not the raw payload - see `utils/announcements.ts`. */
  items: unknown[];
}

function isStoredAnnouncementCache(value: unknown): value is StoredAnnouncementCache {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.schemaVersion === ANNOUNCEMENT_SCHEMA_VERSION
    && Array.isArray(record.items)
    && typeof record.fetchedAt === "number"
    && Number.isFinite(record.fetchedAt);
}

async function ensureAnnouncementsDir(): Promise<string> {
  const dir = await join(await getDataRoot(), ANNOUNCEMENTS_DIR);
  // Creating this subdirectory is fine; recreating the data *root* is not. A
  // missing root means the drive is gone (`DATA_DIRECTORY_UNAVAILABLE`) and
  // making it again would present an unplugged drive as an empty library.
  await ensureDirectory(dir);
  return dir;
}

/**
 * Cached feed, or null when there is none to trust.
 *
 * A structurally unusable file (unparsable JSON, unknown `schemaVersion`,
 * `items` not an array) is deleted here rather than merely ignored: keeping a
 * file we will never read again just means parsing the same garbage every
 * launch. Per-item validation stays in `utils/announcements.ts`.
 */
export async function loadAnnouncementCache(): Promise<StoredAnnouncementCache | null> {
  try {
    const dir = await ensureAnnouncementsDir();
    const path = await join(dir, ANNOUNCEMENT_CACHE_FILE);
    if (!(await exists(path))) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(await readTextFile(path)) as unknown;
    } catch {
      // Unparsable JSON is the same verdict as an unrecognised shape, and the
      // outer catch cannot delete the file it never learned the path of.
      await remove(path).catch(() => undefined);
      return null;
    }

    if (!isStoredAnnouncementCache(parsed)) {
      await remove(path).catch(() => undefined);
      return null;
    }
    return {
      schemaVersion: parsed.schemaVersion,
      fetchedAt: parsed.fetchedAt,
      etag: typeof parsed.etag === "string" ? parsed.etag : null,
      items: parsed.items,
    };
  } catch {
    // Includes DATA_DIRECTORY_UNAVAILABLE: fall through to the bundled snapshot.
    return null;
  }
}

export async function saveAnnouncementCache(cache: StoredAnnouncementCache): Promise<void> {
  try {
    const dir = await ensureAnnouncementsDir();
    const path = await join(dir, ANNOUNCEMENT_CACHE_FILE);
    await writeTextFile(path, JSON.stringify(cache, null, 2));
  } catch {
    // Not user-visible: the in-memory copy and the snapshot still render.
  }
}

/** `{ "<id>": "<ISO timestamp>" }`. Missing or corrupt file reads as empty. */
export async function loadSeenAnnouncements(): Promise<Record<string, string>> {
  return loadAnnouncementMarks(ANNOUNCEMENT_SEEN_FILE, "seen");
}

export async function saveSeenAnnouncements(seen: Record<string, string>): Promise<void> {
  await saveAnnouncementMarks(ANNOUNCEMENT_SEEN_FILE, "seen", seen);
}

/**
 * Announcements the user closed with the ✕.
 *
 * Separate from `seen.json` because they answer a different question: "seen"
 * decides the read dot, "dismissed" decides whether the entry is shown at all.
 * Without this file a dismissal only lasted until the board unmounted, so the
 * entry came back on the next open of the login dialog.
 */
export async function loadDismissedAnnouncements(): Promise<Record<string, string>> {
  return loadAnnouncementMarks(ANNOUNCEMENT_DISMISSED_FILE, "dismissed");
}

/** Serialises read-modify-write so two quick dismissals cannot lose one. */
let dismissedWriteChain: Promise<void> = Promise.resolve();

export async function markAnnouncementDismissed(id: string): Promise<void> {
  if (!id) return;
  dismissedWriteChain = dismissedWriteChain
    .then(async () => {
      const dismissed = await loadDismissedAnnouncements();
      if (dismissed[id]) return;
      dismissed[id] = new Date().toISOString();
      await saveAnnouncementMarks(ANNOUNCEMENT_DISMISSED_FILE, "dismissed", dismissed);
    })
    .catch(() => undefined);
  await dismissedWriteChain;
}

/**
 * Shared reader for the two id-keyed mark files. Both use the same envelope
 * (`{schemaVersion, seen|dismissed}`) and both are best effort: a corrupt file
 * behaves exactly like a missing one.
 */
async function loadAnnouncementMarks(
  fileName: string,
  field: "seen" | "dismissed",
): Promise<Record<string, string>> {
  try {
    const dir = await ensureAnnouncementsDir();
    const path = await join(dir, fileName);
    if (!(await exists(path))) return {};
    const parsed = JSON.parse(await readTextFile(path)) as unknown;
    if (typeof parsed !== "object" || parsed === null) return {};
    const record = (parsed as Record<string, unknown>)[field];
    if (typeof record !== "object" || record === null) return {};

    const marks: Record<string, string> = {};
    for (const [id, stamped] of Object.entries(record as Record<string, unknown>)) {
      if (typeof stamped === "string" && stamped) marks[id] = stamped;
    }
    return marks;
  } catch {
    return {};
  }
}

async function saveAnnouncementMarks(
  fileName: string,
  field: "seen" | "dismissed",
  marks: Record<string, string>,
): Promise<void> {
  try {
    const dir = await ensureAnnouncementsDir();
    const path = await join(dir, fileName);
    // Newest marks survive: the file must not grow without bound, and an old id
    // whose item is long gone cannot be missed by anything.
    const entries = Object.entries(marks)
      .sort((left, right) => right[1].localeCompare(left[1]))
      .slice(0, ANNOUNCEMENT_MARK_LIMIT);
    await writeTextFile(
      path,
      JSON.stringify({ schemaVersion: ANNOUNCEMENT_SCHEMA_VERSION, [field]: Object.fromEntries(entries) }, null, 2),
    );
  } catch {
    // Best effort: a lost mark only re-shows a read dot or one announcement.
  }
}

// --- Changelog feed (disk cache) ---
//
// Same shape and the same best-effort contract as the announcement cache, but
// a separate directory: the changelog is an append-only archive with its own
// size ceiling (decisions-changelog.md D2), so it must never share a file with
// the announcement feed that can evict it.
const CHANGELOG_DIR = "changelog";
const CHANGELOG_CACHE_FILE = "cache.json";
const CHANGELOG_SCHEMA_VERSION = 1;

export interface StoredChangelogCache {
  schemaVersion: number;
  /** Epoch ms of the fetch that produced `items`; TTL is a relative difference. */
  fetchedAt: number;
  etag: string | null;
  /** Validated feed items, not the raw payload - see `utils/changelog.ts`. */
  items: unknown[];
}

function isStoredChangelogCache(value: unknown): value is StoredChangelogCache {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.schemaVersion === CHANGELOG_SCHEMA_VERSION
    && Array.isArray(record.items)
    && typeof record.fetchedAt === "number"
    && Number.isFinite(record.fetchedAt);
}

async function ensureChangelogDir(): Promise<string> {
  const dir = await join(await getDataRoot(), CHANGELOG_DIR);
  // Same rule as announcements: creating this subdirectory is fine, recreating
  // the data *root* is not.
  await ensureDirectory(dir);
  return dir;
}

export async function loadChangelogCache(): Promise<StoredChangelogCache | null> {
  try {
    const dir = await ensureChangelogDir();
    const path = await join(dir, CHANGELOG_CACHE_FILE);
    if (!(await exists(path))) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(await readTextFile(path)) as unknown;
    } catch {
      await remove(path).catch(() => undefined);
      return null;
    }

    if (!isStoredChangelogCache(parsed)) {
      await remove(path).catch(() => undefined);
      return null;
    }
    return {
      schemaVersion: parsed.schemaVersion,
      fetchedAt: parsed.fetchedAt,
      etag: typeof parsed.etag === "string" ? parsed.etag : null,
      items: parsed.items,
    };
  } catch {
    return null;
  }
}

export async function saveChangelogCache(cache: StoredChangelogCache): Promise<void> {
  try {
    const dir = await ensureChangelogDir();
    const path = await join(dir, CHANGELOG_CACHE_FILE);
    await writeTextFile(path, JSON.stringify(cache, null, 2));
  } catch {
    // Not user-visible: the in-memory copy and the snapshot still render.
  }
}
