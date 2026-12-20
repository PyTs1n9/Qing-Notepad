/**
 * Memoized row views for the explorer tree.
 *
 * `flattenNoteTree` builds fresh row objects on every render and the tree view
 * re-renders on selection, drag, rename and menu state; rendering the rows
 * inline meant every one of those passes rebuilt the virtual DOM of every row
 * in a 1,000-note library. These views take primitives only (plus one stable
 * `actions` object that delegates to the tree's latest handlers), so a memo
 * pass skips every row whose visible state did not change: rename keystrokes
 * touch one row, a drag target touches two, selection touches two.
 */
import React, { memo } from "react";
import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen, Pin } from "lucide-react";
import { getTreeIndent } from "@/components/Layout/noteTreeModel";

export interface NoteTreeRowActions {
  selectFolder: (rowIndex: number) => void;
  selectNote: (rowIndex: number) => void;
  pinNote: (rowIndex: number) => void;
  dragFolder: (rowIndex: number, event: React.MouseEvent<HTMLElement>) => void;
  dragNote: (rowIndex: number, event: React.MouseEvent<HTMLElement>) => void;
  openRowMenu: (rowIndex: number, event: React.MouseEvent) => void;
  focusRow: (key: string) => void;
  setEditingFolderName: (name: string) => void;
  setEditingNoteTitle: (title: string) => void;
  finishFolderRename: () => void;
  cancelFolderRename: () => void;
  finishNoteRename: () => void;
  cancelNoteRename: () => void;
}

/** Row drop markers; null = not a drop target. */
export type FolderDropPosition = "inside" | "before" | "after" | null;
export type NoteDropPosition = "before" | "after" | null;

/**
 * Inline rename field: keep every key inside the input, and let the IME own
 * Space/Enter while a composition (e.g. pinyin candidates) is active.
 */
export function handleRenameKeyDown(
  event: React.KeyboardEvent<HTMLInputElement>,
  finish: () => void,
  cancel: () => void,
): void {
  event.stopPropagation();
  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  if (event.key === "Enter") {
    event.preventDefault();
    finish();
  } else if (event.key === "Escape") {
    event.preventDefault();
    cancel();
  }
}

export interface TreeFolderRowViewProps {
  folderId: string;
  name: string;
  virtual: boolean;
  pinned: boolean;
  depth: number;
  noteCount: number;
  folderCount: number;
  expanded: boolean;
  isActive: boolean;
  insideActive: boolean;
  dropPosition: FolderDropPosition;
  tabIndex: number;
  rowIndex: number;
  editing: boolean;
  editingName: string;
  canDrag: boolean;
  unnamedLabel: string;
  actions: NoteTreeRowActions;
}

export const TreeFolderRowView = memo(function TreeFolderRowView({
  folderId,
  name,
  virtual,
  pinned,
  depth,
  noteCount,
  folderCount,
  expanded,
  isActive,
  insideActive,
  dropPosition,
  tabIndex,
  rowIndex,
  editing,
  editingName,
  canDrag,
  unnamedLabel,
  actions,
}: TreeFolderRowViewProps) {
  const indent = getTreeIndent(depth);
  const displayName = name || unnamedLabel;

  return (
    <div
      data-tree-row
      data-tree-folder-id={folderId}
      data-tree-row-index={rowIndex}
      role="treeitem"
      aria-expanded={expanded}
      aria-selected={isActive}
      tabIndex={tabIndex}
      onClick={() => actions.selectFolder(rowIndex)}
      onMouseDown={canDrag ? (event) => actions.dragFolder(rowIndex, event) : undefined}
      onContextMenu={(event) => actions.openRowMenu(rowIndex, event)}
      onFocus={() => actions.focusRow(`folder:${folderId}`)}
      title={displayName}
      className={`group relative mb-0.5 rounded-lg pr-2 text-xs transition-colors cursor-pointer
        ${isActive
          ? "flat-active-row text-text-primary"
          : `text-text-secondary ${insideActive ? "tree-subtree-tint" : "hover:bg-bg-hover"}`}
        ${dropPosition === "inside" ? "drag-target-inside" : ""}`}
    >
      {dropPosition === "before" && <span aria-hidden="true" className="drag-insertion-line drag-insertion-line--before" />}
      {dropPosition === "after" && <span aria-hidden="true" className="drag-insertion-line drag-insertion-line--after" />}
      <div
        className="flex h-8 w-full items-center gap-1.5"
        style={{ paddingLeft: indent + 4 }}
      >
        <span
          aria-hidden="true"
          className="flex h-4 w-4 flex-shrink-0 items-center justify-center text-text-muted"
        >
          {expanded ? <ChevronDown size={12} strokeWidth={1.8} /> : <ChevronRight size={12} strokeWidth={1.8} />}
        </span>
        <span className="flex-shrink-0 text-text-muted">
          {expanded
            ? <FolderOpen size={14} strokeWidth={1.8} />
            : <Folder size={14} strokeWidth={1.8} />}
        </span>
        {!virtual && editing ? (
          <input
            value={editingName}
            onClick={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onChange={(event) => actions.setEditingFolderName(event.target.value)}
            onBlur={() => actions.finishFolderRename()}
            onKeyDown={(event) =>
              handleRenameKeyDown(
                event,
                () => actions.finishFolderRename(),
                () => actions.cancelFolderRename(),
              )
            }
            autoFocus
            className="min-w-0 flex-1 rounded border border-border bg-bg-primary px-1 py-0.5 text-xs text-text-primary outline-none"
          />
        ) : (
          <span className={`min-w-0 flex-1 truncate font-medium ${name ? "" : "italic text-text-muted"}`}>
            {displayName}
          </span>
        )}
        {pinned && <Pin size={10} className="flex-shrink-0 text-accent-text" />}
        <span
          className={`inline-flex h-[17px] min-w-[17px] flex-shrink-0 items-center justify-center rounded-full px-1.5 text-[10px] font-semibold leading-none tabular-nums
            ${isActive
              ? "bg-accent text-on-accent"
              : "border border-border/70 bg-bg-primary/70 text-text-muted"}`}
        >
          {noteCount}
        </span>
        {folderCount > 0 && virtual && (
          <span className="flex-shrink-0 text-[10px] text-text-muted">{folderCount}</span>
        )}
      </div>
    </div>
  );
});

export interface TreeNoteRowViewProps {
  noteId: string;
  title: string;
  pinned: boolean;
  depth: number;
  isActive: boolean;
  insideActive: boolean;
  dropPosition: NoteDropPosition;
  tabIndex: number;
  rowIndex: number;
  editing: boolean;
  editingTitle: string;
  actions: NoteTreeRowActions;
}

export const TreeNoteRowView = memo(function TreeNoteRowView({
  noteId,
  title,
  pinned,
  depth,
  isActive,
  insideActive,
  dropPosition,
  tabIndex,
  rowIndex,
  editing,
  editingTitle,
  actions,
}: TreeNoteRowViewProps) {
  const indent = getTreeIndent(depth);

  return (
    <div
      data-tree-row
      data-tree-note-id={noteId}
      data-tree-row-index={rowIndex}
      role="treeitem"
      aria-selected={isActive}
      tabIndex={tabIndex}
      onClick={() => actions.selectNote(rowIndex)}
      onDoubleClick={() => actions.pinNote(rowIndex)}
      onMouseDown={pinned ? undefined : (event) => actions.dragNote(rowIndex, event)}
      onContextMenu={(event) => actions.openRowMenu(rowIndex, event)}
      onFocus={() => actions.focusRow(`note:${noteId}`)}
      className={`group relative mb-0.5 rounded-lg pr-2 transition-colors cursor-pointer
        ${isActive
          ? "flat-active-row text-text-primary"
          : `text-text-secondary ${insideActive ? "tree-subtree-tint" : "hover:bg-bg-hover"}`}`}
    >
      {dropPosition === "before" && <span aria-hidden="true" className="drag-insertion-line drag-insertion-line--before" />}
      {dropPosition === "after" && <span aria-hidden="true" className="drag-insertion-line drag-insertion-line--after" />}
      <div
        className="flex h-8 w-full items-center gap-1.5"
        style={{ paddingLeft: indent + 4 }}
      >
        {/* Same width as the folder chevron, so file icons line up with the
            folder icon above them instead of with the disclosure arrow. */}
        <span aria-hidden="true" className="h-4 w-4 flex-shrink-0" />
        <span
          className={`flex flex-shrink-0 items-center justify-center
            ${isActive ? "text-accent-text" : "text-text-muted"}`}
        >
          {pinned
            ? <Pin size={13} strokeWidth={1.8} />
            : <FileText size={13} strokeWidth={1.8} />}
        </span>
        {editing ? (
          <input
            value={editingTitle}
            onClick={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onChange={(event) => actions.setEditingNoteTitle(event.target.value)}
            onBlur={() => actions.finishNoteRename()}
            onKeyDown={(event) =>
              handleRenameKeyDown(
                event,
                () => actions.finishNoteRename(),
                () => actions.cancelNoteRename(),
              )
            }
            autoFocus
            className="min-w-0 flex-1 rounded border border-border bg-bg-primary px-1 py-0.5 text-[13px] text-text-primary outline-none"
          />
        ) : (
          <span
            className="min-w-0 flex-1 truncate text-left text-[13px] font-medium"
            title={title}
          >
            {title}
          </span>
        )}
      </div>
    </div>
  );
});
