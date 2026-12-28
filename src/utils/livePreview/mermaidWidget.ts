import { WidgetType, type EditorView } from "@codemirror/view";
import {
  renderMermaidSvg,
  sanitizeMermaidSvg,
  type MermaidTheme,
} from "./mermaidRenderer";

export interface MermaidWidgetOptions {
  /**
   * True in 实时渲染 mode: moving the caret into the block falls back to the
   * real CodeMirror source, so the "源码" button focuses the fence body.
   * False in 纯预览编辑 and read-only views: the button toggles a local source
   * view inside the widget without modifying the document or selection.
   */
  revealActive: boolean;
  /** First offset inside the fence body, used to place the caret in `live` mode. */
  contentFrom: number;
}

interface WidgetInstance {
  destroyed: boolean;
  generation: number;
  showingSource: boolean;
}

const INSTANCES = new WeakMap<HTMLElement, WidgetInstance>();

/**
 * Estimate whether the editor sits on a dark surface so Mermaid picks readable
 * foreground/line colours across light, dark, and custom themes.
 */
function detectMermaidTheme(element: HTMLElement): MermaidTheme {
  let node: HTMLElement | null = element;
  while (node) {
    const bg = getComputedStyle(node).backgroundColor;
    const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)/i.exec(bg);
    if (match) {
      const alpha = match[4] === undefined ? 1 : Number.parseFloat(match[4]);
      if (alpha > 0.25) {
        const r = Number.parseInt(match[1], 10);
        const g = Number.parseInt(match[2], 10);
        const b = Number.parseInt(match[3], 10);
        const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        return luminance < 0.5 ? "dark" : "default";
      }
    }
    node = node.parentElement;
  }
  return document.documentElement.classList.contains("dark") ? "dark" : "default";
}

function createSourcePre(code: string): HTMLPreElement {
  const pre = document.createElement("pre");
  pre.className = "cm-md-mermaid-source";
  const codeEl = document.createElement("code");
  codeEl.textContent = code;
  pre.appendChild(codeEl);
  return pre;
}

function formatErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() ?? "";
  return firstLine.slice(0, 220) || "Mermaid syntax error";
}

export class MermaidWidget extends WidgetType {
  constructor(
    readonly code: string,
    readonly options: MermaidWidgetOptions,
  ) {
    super();
  }

  eq(other: WidgetType): boolean {
    if (!(other instanceof MermaidWidget)) return false;
    return (
      this.code === other.code &&
      this.options.revealActive === other.options.revealActive &&
      this.options.contentFrom === other.options.contentFrom
    );
  }

  ignoreEvent(event: Event): boolean {
    // Let buttons and horizontal scroll gestures inside the widget handle
    // themselves without CodeMirror stealing focus or moving the caret.
    if (event.type === "mousedown" || event.type === "click") {
      const target = event.target as HTMLElement | null;
      return Boolean(target?.closest("button, .cm-md-mermaid-stage, .cm-md-mermaid-source"));
    }
    return false;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "cm-md-mermaid-wrap";
    wrap.dataset.qingMermaid = "";
    wrap.dataset.state = "loading";

    const header = document.createElement("div");
    header.className = "cm-md-mermaid-header";

    const label = document.createElement("span");
    label.className = "cm-md-mermaid-label";
    label.textContent = "Mermaid";

    const toggleButton = document.createElement("button");
    toggleButton.type = "button";
    toggleButton.className = "cm-md-mermaid-btn";
    toggleButton.textContent = "源码";

    header.appendChild(label);
    header.appendChild(toggleButton);

    const stage = document.createElement("div");
    stage.className = "cm-md-mermaid-stage";
    stage.textContent = "正在渲染 Mermaid 图表…";

    const errorBox = document.createElement("div");
    errorBox.className = "cm-md-mermaid-error";
    errorBox.hidden = true;

    const errorMsg = document.createElement("div");
    errorMsg.className = "cm-md-mermaid-error-msg";
    errorBox.appendChild(errorMsg);
    errorBox.appendChild(createSourcePre(this.code));

    const sourceBox = createSourcePre(this.code);
    sourceBox.hidden = true;

    wrap.appendChild(header);
    wrap.appendChild(stage);
    wrap.appendChild(errorBox);
    wrap.appendChild(sourceBox);

    const instance: WidgetInstance = {
      destroyed: false,
      generation: 1,
      showingSource: false,
    };
    INSTANCES.set(wrap, instance);

    const isRevealActive = this.options.revealActive;
    const contentFrom = this.options.contentFrom;

    toggleButton.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });

    toggleButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (isRevealActive) {
        if (view.state.readOnly) return;
        const pos = Math.max(0, Math.min(contentFrom, view.state.doc.length));
        view.dispatch({ selection: { anchor: pos } });
        view.focus();
        return;
      }
      instance.showingSource = !instance.showingSource;
      toggleButton.textContent = instance.showingSource ? "预览" : "源码";
      sourceBox.hidden = !instance.showingSource;
      if (instance.showingSource) {
        stage.hidden = true;
        errorBox.hidden = true;
      } else {
        const failed = wrap.dataset.state === "error";
        stage.hidden = failed;
        errorBox.hidden = !failed;
      }
    });

    const generation = instance.generation;
    const code = this.code;
    const theme = detectMermaidTheme(view.dom);

    void renderMermaidSvg(code, theme).then(
      (svgText) => {
        if (instance.destroyed || instance.generation !== generation || !wrap.isConnected) return;
        const cleanSvg = sanitizeMermaidSvg(svgText);
        if (!cleanSvg) {
          wrap.dataset.state = "error";
          errorMsg.textContent = "Mermaid 渲染失败：SVG 安全校验未通过";
          stage.hidden = true;
          errorBox.hidden = instance.showingSource;
          return;
        }
        stage.replaceChildren(cleanSvg);
        wrap.dataset.state = "ready";
        if (!instance.showingSource) {
          stage.hidden = false;
          errorBox.hidden = true;
        }
      },
      (error) => {
        if (instance.destroyed || instance.generation !== generation || !wrap.isConnected) return;
        wrap.dataset.state = "error";
        errorMsg.textContent = `Mermaid 语法错误：${formatErrorMessage(error)}`;
        stage.hidden = true;
        errorBox.hidden = instance.showingSource;
      },
    );

    return wrap;
  }

  destroy(dom: HTMLElement): void {
    const instance = INSTANCES.get(dom);
    if (instance) {
      instance.destroyed = true;
      instance.generation += 1;
      INSTANCES.delete(dom);
    }
  }
}
