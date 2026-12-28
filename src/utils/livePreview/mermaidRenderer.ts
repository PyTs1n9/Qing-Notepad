import { isSafeLinkHref } from "../linkScheme";

export type MermaidTheme = "default" | "dark";

type MermaidModule = typeof import("mermaid").default;

const MAX_CACHE_ENTRIES = 50;

const BLOCKED_SVG_TAGS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "applet",
  "base",
  "form",
  "meta",
  "link",
  "audio",
  "video",
]);

const URL_ATTRIBUTES = new Set(["href", "xlink:href", "src", "action", "formaction"]);

const UNSAFE_STYLE_PATTERN = /@import|expression\s*\(|javascript\s*:|vbscript\s*:|url\s*\(\s*["']?(?!#)/i;

let mermaidPromise: Promise<MermaidModule> | null = null;
let renderSeq = 0;
let renderQueue: Promise<void> = Promise.resolve();
const svgCache = new Map<string, string>();

function cacheKey(code: string, theme: MermaidTheme): string {
  return `${theme}\0${code}`;
}

function getCachedSvg(key: string): string | null {
  const hit = svgCache.get(key);
  if (hit === undefined) return null;
  // Refresh LRU order.
  svgCache.delete(key);
  svgCache.set(key, hit);
  return hit;
}

function setCachedSvg(key: string, svg: string): void {
  if (svgCache.has(key)) svgCache.delete(key);
  svgCache.set(key, svg);
  if (svgCache.size > MAX_CACHE_ENTRIES) {
    const oldest = svgCache.keys().next().value;
    if (oldest !== undefined) svgCache.delete(oldest);
  }
}

async function loadMermaid(): Promise<MermaidModule> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((mod) => {
      const api = mod.default;
      // Strict mode forbids HTML injection and click callbacks; diagrams never
      // auto-scan the DOM.
      api.initialize({
        startOnLoad: false,
        securityLevel: "strict",
      });
      return api;
    });
  }
  return mermaidPromise;
}

function sanitizeStyleText(css: string): string {
  // Drop rules that could pull external resources or execute legacy expressions.
  return css
    .replace(/@import[^;]*;?/gi, "")
    .replace(/expression\s*\([^)]*\)/gi, "")
    .replace(/url\s*\(\s*["']?(?!#)[^)]*\)/gi, "none");
}

/** Whether an SVG attribute value may be kept after security scrubbing. */
export function isSafeSvgAttribute(name: string, value: string): boolean {
  const lowerName = name.toLowerCase();
  if (lowerName.startsWith("on")) return false;
  if (URL_ATTRIBUTES.has(lowerName)) {
    const trimmed = value.trim();
    if (!trimmed) return true;
    // Internal SVG fragment refs (`#arrow`) and safe external schemes only.
    if (trimmed.startsWith("#")) return true;
    return isSafeLinkHref(trimmed) && !/^\s*(?:javascript|vbscript|data|file):/i.test(trimmed);
  }
  if (lowerName === "style" && UNSAFE_STYLE_PATTERN.test(value)) return false;
  // Non-url attributes (e.g. marker-end, clip-path, fill) may only reference local `#id` fragments.
  if (!URL_ATTRIBUTES.has(lowerName) && /url\s*\(\s*["']?(?!#)/i.test(value)) return false;
  return true;
}

/**
 * Scrub a parsed SVG tree in place so no script, event handler, external
 * resource fetch, or dangerous URI can survive into the editor DOM.
 */
export function scrubSvgTree(root: Element): void {
  const elements = Array.from(root.querySelectorAll("*"));
  for (const el of elements) {
    const tag = el.localName.toLowerCase();
    if (BLOCKED_SVG_TAGS.has(tag)) {
      el.remove();
      continue;
    }
    if (tag === "style" && el.textContent) {
      el.textContent = sanitizeStyleText(el.textContent);
    }
    for (const attr of Array.from(el.attributes)) {
      if (!isSafeSvgAttribute(attr.name, attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  }
  for (const attr of Array.from(root.attributes)) {
    if (!isSafeSvgAttribute(attr.name, attr.value)) {
      root.removeAttribute(attr.name);
    }
  }
}

/**
 * Parse and sanitise raw SVG markup into a safe DOM node ready to mount via
 * `replaceChildren`. Never assigns `innerHTML` and never invokes Mermaid's
 * `bindFunctions`.
 */
export function sanitizeMermaidSvg(svgMarkup: string): SVGElement | null {
  if (typeof DOMParser === "undefined" || typeof document === "undefined") return null;
  const parser = new DOMParser();
  const parsed = parser.parseFromString(svgMarkup, "image/svg+xml");
  if (parsed.querySelector("parsererror")) return null;
  const root = parsed.documentElement;
  if (!root || root.localName.toLowerCase() !== "svg") return null;

  scrubSvgTree(root);
  return document.importNode(root, true) as unknown as SVGElement;
}

function enqueueRender<T>(task: () => Promise<T>): Promise<T> {
  const result = renderQueue.then(task, task);
  renderQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * Render Mermaid source text offline to SVG markup.
 *
 * Calls are serialised so concurrent diagrams with different themes do not race
 * on Mermaid internals, and cached by `(theme, code)` so re-mounting unchanged
 * blocks is instant.
 */
export async function renderMermaidSvg(code: string, theme: MermaidTheme): Promise<string> {
  const key = cacheKey(code, theme);
  const cached = getCachedSvg(key);
  if (cached !== null) return cached;

  return enqueueRender(async () => {
    const secondHit = getCachedSvg(key);
    if (secondHit !== null) return secondHit;

    const api = await loadMermaid();
    const id = `qing-mermaid-${++renderSeq}`;
    try {
      const result = await api.render(id, code, {
        config: {
          startOnLoad: false,
          securityLevel: "strict",
          theme,
        },
      });
      setCachedSvg(key, result.svg);
      return result.svg;
    } finally {
      // Defensive cleanup in case Mermaid ever injects a temporary element.
      if (typeof document !== "undefined") {
        document.getElementById(`d${id}`)?.remove();
      }
    }
  });
}
