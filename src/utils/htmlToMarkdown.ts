/**
 * HTML → Markdown, shared by every surface that has to read a note body.
 *
 * Three call sites depend on these exact rules, so they live here instead of
 * being copy-pasted per component:
 *
 * - `components/Editor/NoteEditor.tsx` — converts a stored note into the
 *   Markdown the editor edits (`isStoredEditorHtml(content) ? htmlToMarkdown(...)
 *   : content`).
 * - `App.tsx` — the file-export path writes Markdown, so an HTML-era note has
 *   to be converted on the way out.
 * - `plugin/bridge.ts` — `qing.notes.get()` promises Markdown to plugin
 *   authors; handing back tag-stripped text would silently destroy formatting
 *   on a read-modify-write round trip.
 *
 * The rules below are not cosmetic. `contentEditableLine` keeps one Enter
 * press as one newline (turndown's default would double it); `gfm` keeps
 * pasted tables and task lists as Markdown instead of flattening them; `img`
 * prefers the attachment source so a re-saved note does not lose its picture
 * after the app moves the file.
 */
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

/** The block tags TipTap itself emitted. Only these identify stored HTML. */
const BLOCK_TAG = "p|h[1-6]|ul|ol|li|blockquote|pre|div|img|hr|br";

/** A line that *starts* with one of those tags: how the old editor wrote. */
const LEADING_BLOCK_TAG = new RegExp(`^[ \\t]*</?(?:${BLOCK_TAG})\\b`, "i");

/** Any of those tags, anywhere — the cheap first gate. */
const ANY_BLOCK_TAG = new RegExp(`</?(?:${BLOCK_TAG})\\b`, "i");

/**
 * Drop fenced blocks, inline code and HTML comments before the format is
 * decided. A Markdown file that *documents* HTML (a tutorial, a quiz, a
 * README) carries `<div>`/`<br>` as content; judging by those made Turndown
 * eat the whole document — every tag stripped and every newline folded into a
 * space. Code is content, never format.
 */
function withoutCode(content: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of content.replace(/<!--[\s\S]*?-->/g, "").split("\n")) {
    const marker = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
    if (fence === null) {
      if (marker) {
        fence = marker[1][0];
        continue;
      }
      kept.push(line.replace(/`[^`\n]*`/g, ""));
      continue;
    }
    // Inside a fence only the matching marker closes it; the text in between
    // is payload, so it never reaches the tag scan.
    if (marker && marker[1][0] === fence) fence = null;
  }
  return kept.join("\n");
}

/**
 * Does this string carry stored-editor HTML rather than Markdown?
 *
 * TipTap used to persist HTML; Markdown mode stores source. Both live in the
 * same `data/notes/<uuid>.md`, so every reader has to ask which one it is.
 *
 * The old editor wrapped every block in a tag, so a stored note is not merely
 * "contains a tag" — it is *mostly* lines that begin with one. Requiring that
 * majority is what keeps a Markdown note with an HTML example out of Turndown,
 * whose conversion is destructive and, once saved, not undoable.
 */
export function isStoredEditorHtml(content: string): boolean {
  const body = withoutCode(content);
  if (!ANY_BLOCK_TAG.test(body)) return false;
  const lines = body.split("\n").filter((line) => line.trim().length > 0);
  if (lines.length === 0) return false;
  const tagged = lines.filter((line) => LEADING_BLOCK_TAG.test(line)).length;
  return tagged / lines.length >= 0.5;
}

const turndownService = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  emDelimiter: "*",
  bulletListMarker: "-",
  hr: "---",
});

// GFM plugin: turns pasted <table> markup back into a Markdown table instead
// of flattening it to plain lines. It only filters table/strikethrough/
// task-list nodes, so the two rules below keep their behaviour.
turndownService.use(gfm);

// contentEditable creates a <div> for a normal Enter press. Turndown treats
// block elements as paragraphs by default, which turns one Enter into two
// Markdown newlines. Keep normal div lines single-spaced while preserving an
// intentionally empty div as a blank line.
turndownService.addRule("contentEditableLine", {
  filter: "div",
  replacement: (content, node) => {
    const element = node as HTMLElement;
    const isEmptyLine = !element.textContent && element.querySelector("br");
    return isEmptyLine ? "\n\n" : `\n${content}\n`;
  },
});

// Keep images as markdown
turndownService.addRule("img", {
  filter: "img",
  replacement: (_content, node) => {
    const el = node as HTMLImageElement;
    // `getAttribute` rather than `dataset`: the migration script runs this
    // module under a non-browser DOM, where `dataset` is not implemented and
    // every note with a picture would fail to convert. `el.src` stays second so
    // the browser keeps resolving relative URLs exactly as before.
    const source = el.getAttribute("data-attachment-src") || el.src || el.getAttribute("src") || "";
    return `![${el.alt || "image"}](${source})`;
  },
});

/** Stored editor HTML → Markdown source. Idempotent input is not assumed. */
export function htmlToMarkdown(html: string): string {
  return turndownService
    .turndown(html)
    .replace(/\\([\\`*{}[\]()#+\-.!_>])/g, "$1");
}

/**
 * A note body as Markdown, whatever it happens to be stored as.
 *
 * `data/notes/*.md` holds editor HTML from before the Markdown rewrite and
 * Markdown afterwards, so "already Markdown" has to pass through untouched.
 */
export function storedContentToMarkdown(content: string): string {
  return isStoredEditorHtml(content) ? htmlToMarkdown(content) : content;
}
