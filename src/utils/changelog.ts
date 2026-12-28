/**
 * Version changelog feed: bundled snapshot -> disk cache -> network, with the
 * same hand-written schema guard and the same three-layer fallback as
 * `utils/announcements.ts`.
 *
 * Compared with announcements this feed is deliberately smaller: it is an
 * append-only archive of per-tag release notes, so there are no severity kinds,
 * no version bounds, no read marks and no dismissals. One entry is one tag.
 *
 * No function here throws, and no function here blocks a render: the changelog
 * dialog and the update card must paint from the bundled snapshot on the first
 * frame even when Gitee is unreachable.
 */
import changelogSnapshotRaw from "../../changelog.json?raw";
import type { LangType } from "@/stores/settingsStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { isAllowedAnnouncementUrl, stripImages } from "@/utils/announcements";
import { loadChangelogCache, saveChangelogCache } from "@/utils/storage";
import { APP_VERSION, compareAppVersions, remoteFetch } from "@/utils/updateChecker";

/** `{zh,en}` objects, never the typed i18n table: remote copy cannot be typed. */
export interface ChangelogLocalizedText {
  zh?: string;
  en?: string;
}

/** A feed item that survived validation; `version` is derived from `tag`. */
export interface ChangelogItem {
  tag: string;
  version: string;
  /** `YYYY-MM-DD` release day; optional, absent when the feed omits it. */
  date: string | null;
  title: ChangelogLocalizedText;
  body: ChangelogLocalizedText;
  url: string | null;
}

/** One entry as the UI needs it: locale resolved, body cleaned, current flag. */
export interface ChangelogViewItem {
  tag: string;
  version: string;
  date: string | null;
  title: string;
  body: string;
  url: string | null;
  /** True when this tag equals the running app version. */
  isCurrent: boolean;
}

export interface ChangelogFeed {
  schemaVersion: 1;
  generatedAt: string | null;
  items: ChangelogItem[];
}

/**
 * Single source, same reasoning as announcements D1: raw Gitee reads do not
 * consume the OpenAPI quota. Kept as an array so a second source can be
 * appended without touching `runRefresh`.
 */
const FEED_SOURCES: readonly string[] = [
  "https://gitee.com/PyTs1n9/Qing-Notepad/raw/main/changelog.json",
];

/** Hard timeout for one attempt. Neither surface may wait on this. */
const REQUEST_TIMEOUT_MS = 4_000;
/** Soft TTL: the source's edge cache is 60s, an hour is fresh enough. */
const SOFT_TTL_MS = 60 * 60 * 1000;
/** Hard cooldown: minimum gap between two network attempts, any trigger. */
const HARD_COOLDOWN_MS = 60 * 60 * 1000;
/** Never trust a `fetchedAt` further in the future than this (clock skew). */
const CLOCK_SKEW_MS = 5 * 60 * 1000;
/** Server-driven backoff ceiling: a year-long Retry-After must not lock us out. */
const MAX_SERVER_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * Independent of the announcement ceiling (64 KB / 20 items): an archive grows
 * by one entry per tag, so 60 tags x 8 KB body is the working budget here
 * (decisions-changelog.md D2).
 */
const MAX_RESPONSE_CHARS = 262_144;
const MAX_ITEMS = 60;
const MAX_BODY_CHARS = 8_192;
const MAX_TITLE_CHARS = 120;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// --- Module state ----------------------------------------------------------
//
// In-memory copies only; cooldowns live here and not on disk for the same
// reason as announcements D4: a persisted "blocked until" would survive a clock
// change and look like a permanently broken feature.

interface MemoryFeed {
  fetchedAt: number;
  items: ChangelogItem[];
}

let memoryFeed: MemoryFeed | null = null;
/** Set when a request is in flight so every trigger shares one request. */
let inFlight: Promise<ChangelogItem[] | null> | null = null;
/** Epoch ms of the last network attempt (successful or not). */
let lastAttemptAt = 0;
/** Epoch ms before which no attempt may be made, pushed by 403/429 headers. */
let serverCooldownUntil = 0;
/** Sources that answered 404 - not retried for the rest of this session. */
const deadSources = new Set<string>();
/** One warn per session, so an offline user does not flood the console. */
let warned = false;

function warnOnce(message: string, error: unknown): void {
  if (warned) return;
  warned = true;
  console.warn(message, error);
}

// --- Schema guard ----------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** `{zh,en}` with at least one non-empty side, each side length-capped. */
function readLocalized(value: unknown, maxLength: number): ChangelogLocalizedText | null {
  const record = asRecord(value);
  if (!record) return null;
  const zh = asText(record.zh);
  const en = asText(record.en);
  if (!zh && !en) return null;
  if (zh.length > maxLength || en.length > maxLength) return null;
  const text: ChangelogLocalizedText = {};
  if (zh) text.zh = stripImages(zh);
  if (en) text.en = stripImages(en);
  return text.zh || text.en ? text : null;
}

/**
 * `tag` is the identity and the sort key. It must start with `v` and carry a
 * version `compareAppVersions` can read - anything else is dropped so a typo
 * cannot crash sorting or the current-version check at render time.
 */
function readTag(value: unknown): { tag: string; version: string } | null {
  const raw = asText(value);
  if (!/^v\d/i.test(raw)) return null;
  const version = raw.replace(/^v/i, "");
  try {
    compareAppVersions(version, version);
  } catch {
    return null;
  }
  return { tag: `v${version}`, version };
}

function readDate(value: unknown): string | null {
  const raw = asText(value);
  if (!DATE_PATTERN.test(raw) || Number.isNaN(Date.parse(raw))) return null;
  return raw;
}

function readUrl(value: unknown): string | null {
  const raw = asText(value);
  if (!raw) return null;
  // Same allowlist as announcement copy: `openInDefaultBrowser` checks only the
  // scheme, so the host gate has to live here (announcements D7).
  return isAllowedAnnouncementUrl(raw) ? raw : null;
}

function parseItem(value: unknown): ChangelogItem | null {
  const record = asRecord(value);
  if (!record) return null;

  const identity = readTag(record.tag);
  if (!identity) return null;

  const title = readLocalized(record.title, MAX_TITLE_CHARS);
  if (!title) return null;

  const body = readLocalized(record.body, MAX_BODY_CHARS);
  if (!body) return null;

  return {
    tag: identity.tag,
    version: identity.version,
    date: readDate(record.date),
    title,
    body,
    url: readUrl(record.url),
  };
}

function parseFeed(value: unknown): ChangelogFeed | null {
  const record = asRecord(value);
  if (!record) return null;
  if (record.schemaVersion !== 1) return null;
  if (!Array.isArray(record.items)) return null;

  const items: ChangelogItem[] = [];
  // Past the cap the tail is dropped: items are sorted by version at view
  // time, so the oldest tags fall off first - the ones nobody scrolls to.
  for (const raw of record.items.slice(0, MAX_ITEMS)) {
    const item = parseItem(raw);
    if (item) items.push(item);
  }

  return {
    schemaVersion: 1,
    generatedAt: typeof record.generatedAt === "string" && record.generatedAt ? record.generatedAt : null,
    items,
  };
}

function parseFeedText(text: string): ChangelogFeed | null {
  try {
    return parseFeed(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

// --- Bundled snapshot ------------------------------------------------------
//
// `?raw` + `JSON.parse` so the guard above is the only thing that gives the
// payload a shape - the same door a remote feed goes through.

let snapshotFeed: ChangelogFeed | null = null;
let snapshotParsed = false;

function getSnapshotFeed(): ChangelogFeed | null {
  if (!snapshotParsed) {
    snapshotParsed = true;
    snapshotFeed = parseFeedText(changelogSnapshotRaw);
  }
  return snapshotFeed;
}

// --- View conversion -------------------------------------------------------

/** `en` falls back to `zh`; the guard guarantees at least one side exists. */
function pickText(text: ChangelogLocalizedText, lang: LangType): string {
  if (lang === "en") return text.en ?? text.zh ?? "";
  return text.zh ?? text.en ?? "";
}

/** Newest tag first. Ties keep feed order (sort is stable). */
function sortItems(items: ChangelogItem[]): ChangelogItem[] {
  return [...items].sort((left, right) => {
    try {
      return compareAppVersions(right.version, left.version);
    } catch {
      return 0;
    }
  });
}

function isCurrentVersion(version: string): boolean {
  try {
    return compareAppVersions(version, APP_VERSION) === 0;
  } catch {
    return false;
  }
}

function toViewItems(items: ChangelogItem[], lang: LangType): ChangelogViewItem[] {
  const result: ChangelogViewItem[] = [];
  for (const item of sortItems(items)) {
    const title = pickText(item.title, lang);
    // Both locales missing was already rejected; this covers "en missing, zh
    // present" after stripping, which can leave an empty string.
    if (!title) continue;
    result.push({
      tag: item.tag,
      version: item.version,
      date: item.date,
      title,
      body: pickText(item.body, lang),
      url: item.url,
      isCurrent: isCurrentVersion(item.version),
    });
  }
  return result;
}

// --- Public: snapshot ------------------------------------------------------

/**
 * Entries bundled with this build. Synchronous and I/O-free on purpose: both
 * surfaces paint from it on the first frame (announcements D5's last layer).
 */
export function getSnapshotChangelog(lang: LangType): ChangelogViewItem[] {
  const feed = getSnapshotFeed();
  return feed ? toViewItems(feed.items, lang) : [];
}

// --- Public: disk cache ----------------------------------------------------

/**
 * Cross-launch cache. Served even when older than the soft TTL - a stale
 * changelog is still newer than the snapshot from install time.
 */
export async function getCachedChangelog(lang: LangType): Promise<ChangelogViewItem[]> {
  if (memoryFeed) return toViewItems(memoryFeed.items, lang);
  const cache = await loadChangelogCache();
  if (!cache) return [];

  const items: ChangelogItem[] = [];
  for (const raw of cache.items.slice(0, MAX_ITEMS)) {
    const item = parseItem(raw);
    if (item) items.push(item);
  }
  if (items.length === 0) return [];

  // A `fetchedAt` from the future means the clock moved; treat it as stale so
  // the next trigger refreshes instead of trusting it for an hour.
  const fetchedAt = cache.fetchedAt > Date.now() + CLOCK_SKEW_MS ? 0 : cache.fetchedAt;
  memoryFeed = { fetchedAt, items };
  return toViewItems(items, lang);
}

// --- Public: network refresh ----------------------------------------------

interface FeedResponse {
  text: string;
  etag: string | null;
}

/**
 * One attempt against one source. Throws on anything that is not a usable 200;
 * `runRefresh` turns that into "try the next source" and finally "keep the
 * fallback", which is why no error escapes this module.
 */
async function requestFeed(source: string): Promise<FeedResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await remoteFetch(source, {
      // Nothing identifying is sent: no user agent, no app version.
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });

    if (!response.ok) {
      if (response.status === 404) {
        deadSources.add(source);
      } else if (response.status === 403 || response.status === 429) {
        // Per the rate-limit docs, do not retry before the reset moment.
        pushServerCooldown(response);
      }
      throw new Error(`Changelog feed returned ${response.status}`);
    }

    const text = await response.text();
    if (text.length > MAX_RESPONSE_CHARS) {
      throw new Error(`Changelog feed is larger than ${MAX_RESPONSE_CHARS} characters`);
    }
    return { text, etag: response.headers.get("etag") };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pushes the cooldown to whatever the server asked for. `retry-after` is either
 * a number of seconds or an HTTP date; `x-ratelimit-reset` is epoch seconds.
 */
function pushServerCooldown(response: Response): void {
  const now = Date.now();
  const target = Math.min(now + MAX_SERVER_COOLDOWN_MS, Math.max(now, readServerResetTime(response, now)));
  serverCooldownUntil = Math.max(serverCooldownUntil, target);
}

function readServerResetTime(response: Response, now: number): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return now + seconds * 1000;
    const date = Date.parse(retryAfter);
    if (!Number.isNaN(date)) return date;
  }

  const reset = Number(response.headers.get("x-ratelimit-reset"));
  if (Number.isFinite(reset) && reset > 0) return reset * 1000;
  return now;
}

async function runRefresh(): Promise<ChangelogItem[] | null> {
  for (const source of FEED_SOURCES) {
    if (deadSources.has(source)) continue;
    try {
      const { text, etag } = await requestFeed(source);
      const feed = parseFeedText(text);
      // A 200 whose body is not our JSON must never be shown: no Markdown
      // fallback, no partial parse (announcements D5).
      if (!feed) throw new Error("Changelog feed payload was rejected by the schema guard");

      const fetchedAt = Date.now();
      memoryFeed = { fetchedAt, items: feed.items };
      await saveChangelogCache({ schemaVersion: 1, fetchedAt, etag, items: feed.items });
      return feed.items;
    } catch (error) {
      warnOnce("Failed to refresh changelog:", error);
    }
  }
  return null;
}

/** Whether a trigger would be dropped by the soft TTL / hard cooldown. */
function isThrottled(): boolean {
  if (inFlight) return true;

  const now = Date.now();
  if (now < serverCooldownUntil) return true;
  if (memoryFeed && Math.abs(now - memoryFeed.fetchedAt) < SOFT_TTL_MS) return true;
  if (lastAttemptAt !== 0 && now - lastAttemptAt < HARD_COOLDOWN_MS) return true;
  return false;
}

/**
 * Network refresh, or null when the caller should keep what it already shows.
 *
 * Null covers every "nothing to do" case - the feature is switched off, a soft
 * TTL is still fresh, the hard cooldown has not elapsed, and every failure -
 * exactly like `refreshAnnouncements`. Callers must treat it as "no change".
 */
export async function refreshChangelog(lang: LangType): Promise<ChangelogViewItem[] | null> {
  if (!useSettingsStore.getState().announcementsEnabled) return null;

  if (!inFlight) {
    if (isThrottled()) return null;
    // Claim the attempt before awaiting: two triggers firing in the same tick
    // must not both pass the gate.
    lastAttemptAt = Date.now();
    inFlight = runRefresh().finally(() => {
      inFlight = null;
    });
  }

  // A caller that arrives while a request is running joins it instead of being
  // told "nothing new".
  const items = await inFlight;
  // Localised per caller, so a joined request still answers in its own language.
  return items ? toViewItems(items, lang) : null;
}
