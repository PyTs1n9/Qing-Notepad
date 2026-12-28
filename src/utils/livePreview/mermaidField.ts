import { StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { blockAtPosition } from "../editorBlocks";
import { MermaidWidget } from "./mermaidWidget";

/** A fenced `mermaid` block that should be rendered as a diagram. */
export interface MermaidSpec {
  from: number;
  to: number;
  /** Raw diagram source between the opening and closing fences. */
  code: string;
  /** First offset inside the fence body (used to place the caret when editing source). */
  contentFrom: number;
}

interface ParsedMermaidNode {
  from: number;
  to: number;
  code: string;
  contentFrom: number;
}

/**
 * Inspect a `FencedCode` node and return its Mermaid payload when it is
 * eligible for block replacement:
 * - top-level node only (a fence inside a quote or list item keeps its source
 *   form so container caret fallback stays intact, mirroring `tableField.ts`);
 * - covers whole lines (required by CodeMirror block replacements);
 * - has both an opening and a closing fence mark (unclosed fences stay editable
 *   while the user is typing);
 * - first word of `CodeInfo` is `mermaid` (case-insensitive);
 * - body contains non-whitespace text.
 */
export function parseMermaidNode(node: SyntaxNode, state: EditorState): ParsedMermaidNode | null {
  if (node.name !== "FencedCode") return null;
  if (node.parent && node.parent.name !== "Document") return null;

  const doc = state.doc;
  if (doc.lineAt(node.from).from !== node.from) return null;
  if (doc.lineAt(node.to).to !== node.to) return null;

  let open: SyntaxNode | null = null;
  let close: SyntaxNode | null = null;
  let info: SyntaxNode | null = null;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "CodeMark") {
      if (open) close = child;
      else open = child;
    } else if (child.name === "CodeInfo" && child.to > child.from) {
      info = child;
    }
  }

  if (!open || !close || !info) return null;
  const language = doc.sliceString(info.from, info.to).trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "";
  if (language !== "mermaid") return null;

  const openLine = doc.lineAt(open.from).number;
  const closeLine = doc.lineAt(close.from).number;
  if (closeLine <= openLine + 1) return null;

  const contentFrom = doc.line(openLine + 1).from;
  const contentTo = doc.line(closeLine - 1).to;
  const code = doc.sliceString(contentFrom, contentTo);
  if (!code.trim()) return null;

  return { from: node.from, to: node.to, code, contentFrom };
}

/**
 * Whether `decorations.ts` should skip its own line/hide/highlight/chip passes
 * for this node because `mermaidField.ts` replaces the whole block.
 */
export function isReplacedMermaidNode(
  node: SyntaxNode,
  state: EditorState,
  reveal: { from: number; to: number } | undefined,
): boolean {
  if (reveal && node.from >= reveal.from && node.to <= reveal.to) return false;
  return parseMermaidNode(node, state) !== null;
}

/**
 * Pure collector mirroring `collectTableSpecs` so headless checks can assert
 * every boundary condition (caret fallback, empty/unclosed/nested fences).
 */
export function collectMermaidSpecs(state: EditorState, revealActive: boolean): MermaidSpec[] {
  const specs: MermaidSpec[] = [];
  const tree = syntaxTree(state);
  const active = revealActive ? blockAtPosition(state, state.selection.main.head) : null;

  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name !== "FencedCode") continue;
    if (active && node.from >= active.from && node.to <= active.to) continue;
    const parsed = parseMermaidNode(node, state);
    if (!parsed) continue;
    specs.push(parsed);
  }

  return specs;
}

function build(state: EditorState, revealActive: boolean): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  for (const spec of collectMermaidSpecs(state, revealActive)) {
    ranges.push(
      Decoration.replace({
        block: true,
        widget: new MermaidWidget(spec.code, {
          revealActive,
          contentFrom: spec.contentFrom,
        }),
      }).range(spec.from, spec.to),
    );
  }
  return Decoration.set(ranges, true);
}

/**
 * Mermaid diagram rendering as a `StateField` extension.
 *
 * Lives outside the `livePreview` ViewPlugin for the exact same reason as
 * `tableField.ts`: CodeMirror forbids block replacement decorations from view
 * plugins because they change the document's height.
 */
export function mermaidPreview(config: { revealActiveBlock?: boolean } = {}): Extension {
  const revealActive = config.revealActiveBlock !== false;
  return StateField.define<DecorationSet>({
    create: (state) => build(state, revealActive),
    update(value, tr) {
      if (tr.docChanged || tr.selection) return build(tr.state, revealActive);
      return value.map(tr.changes);
    },
    provide: (field) => EditorView.decorations.from(field),
  });
}
