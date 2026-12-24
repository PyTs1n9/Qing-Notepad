import { useMemo } from "react";
import { BookOpen, ChevronDown, Folder, FolderCog } from "lucide-react";
import DropdownMenu, { type DropdownEntry } from "@/components/Layout/DropdownMenu";
import { useLinkedFoldersStore } from "@/stores/linkedFoldersStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { t } from "@/utils/i18n";
import { BUILTIN_LOCATION } from "@/types/linkedFolders";

interface LocationSwitcherProps {
  onOpenManager: () => void;
}

/**
 * Sidebar header switcher: built-in notes plus every linked folder. Selecting
 * an entry changes only what the sidebar browses; open tabs and the editor stay
 * untouched. Management lives behind the last entry, never inline here.
 */
const LocationSwitcher: React.FC<LocationSwitcherProps> = ({ onOpenManager }) => {
  const lang = useSettingsStore((s) => s.lang);
  const folders = useLinkedFoldersStore((s) => s.folders);
  const current = useLinkedFoldersStore((s) => s.current);
  const setCurrent = useLinkedFoldersStore((s) => s.setCurrent);

  const currentFolder = folders.find((folder) => folder.id === current) ?? null;
  const currentName = currentFolder ? currentFolder.name : t(lang, "linkedBuiltinNotes");

  const entries = useMemo<DropdownEntry[]>(() => {
    const list: DropdownEntry[] = [
      {
        id: "builtin",
        label: t(lang, "linkedBuiltinNotes"),
        icon: BookOpen,
        checked: current === BUILTIN_LOCATION,
        onSelect: () => void setCurrent(BUILTIN_LOCATION),
      },
    ];
    if (folders.length > 0) list.push({ separator: true });
    for (const folder of folders) {
      list.push({
        id: folder.id,
        label: folder.name,
        hint: folder.exists ? folder.path : `${folder.path} · ${t(lang, "linkedFoldersOffline")}`,
        icon: Folder,
        checked: current === folder.id,
        onSelect: () => void setCurrent(folder.id),
      });
    }
    list.push(
      { separator: true },
      {
        id: "manage",
        label: t(lang, "linkedManageFolders"),
        icon: FolderCog,
        onSelect: onOpenManager,
      },
    );
    return list;
  }, [current, folders, lang, onOpenManager, setCurrent]);

  return (
    <DropdownMenu
      label={t(lang, "linkedLocationSwitch")}
      entries={entries}
      align="start"
      triggerClassName="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left text-xs font-semibold text-text-primary transition-colors hover:bg-bg-hover focus:outline-none focus-visible:bg-bg-hover"
      triggerContent={
        <>
          {currentFolder ? (
            <Folder size={14} strokeWidth={1.9} className="flex-shrink-0 text-text-muted" aria-hidden="true" />
          ) : (
            <BookOpen size={14} strokeWidth={1.9} className="flex-shrink-0 text-text-muted" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1 truncate">{currentName}</span>
          {currentFolder && !currentFolder.exists && (
            <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-danger" aria-hidden="true" />
          )}
          <ChevronDown size={13} strokeWidth={2} className="flex-shrink-0 text-text-muted" aria-hidden="true" />
        </>
      }
    />
  );
};

export default LocationSwitcher;
