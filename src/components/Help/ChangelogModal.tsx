import { useCallback, useEffect, useState, type MouseEvent } from "react";
import { ExternalLink, Megaphone } from "lucide-react";
import { useSettingsStore } from "@/stores/settingsStore";
import { t, tWithParams } from "@/utils/i18n";
import {
  getCachedChangelog,
  getSnapshotChangelog,
  refreshChangelog,
  type ChangelogViewItem,
} from "@/utils/changelog";
import { isAllowedAnnouncementUrl, stripAnnouncementImages } from "@/utils/announcements";
import { renderMarkdown } from "@/utils/markdown";
import { handleExternalLinkClick, openInDefaultBrowser } from "@/utils/externalLinks";
import ModalShell from "@/components/Layout/ModalShell";
import PanelErrorBoundary from "@/components/PanelErrorBoundary";

interface ChangelogModalProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Release history: a version list on the left, the selected tag's notes on
 * the right (decisions-changelog.md D3).
 *
 * The data source is `utils/changelog.ts` with the same three runtime layers
 * as the announcement board - bundled snapshot first (synchronous, so the
 * dialog is never empty on open), then the disk cache, then the network.
 * Nothing is awaited before the first paint.
 *
 * No read marks and no dismissals: this is an archive, not a notice board.
 */
export default function ChangelogModal({ open, onClose }: ChangelogModalProps) {
  const lang = useSettingsStore((state) => state.lang);
  const [items, setItems] = useState<ChangelogViewItem[]>([]);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  /** HTML of the selected body, tagged with the version it was rendered for. */
  const [rendered, setRendered] = useState<{ tag: string; html: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setSelectedTag(null);
    setRendered(null);
    setItems(getSnapshotChangelog(lang));
    void getCachedChangelog(lang).then((cached) => {
      // An empty result means "no cache", not "nothing to show": it must not
      // wipe the snapshot that is already on screen.
      if (!cancelled && cached.length > 0) setItems(cached);
    });
    void refreshChangelog(lang).then((next) => {
      if (!cancelled && next) setItems(next);
    });
    return () => {
      cancelled = true;
    };
  }, [open, lang]);

  const selected = items.find((item) => item.tag === selectedTag) ?? items[0] ?? null;
  const selectedBody = selected?.body ?? "";
  const selectedTagValue = selected?.tag ?? "";

  useEffect(() => {
    if (!open || !selectedTagValue || !selectedBody) return;
    let cancelled = false;
    void renderMarkdown(selectedBody)
      .then((output) => {
        if (cancelled) return;
        // `renderMarkdown` keeps https images, so the produced HTML is filtered
        // again - the same second gate the announcement board applies.
        setRendered({ tag: selectedTagValue, html: stripAnnouncementImages(output) });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, selectedTagValue, selectedBody]);

  const handleBodyClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as Element | null)?.closest("a[href]");
    if (!anchor) return;
    const href = anchor.getAttribute("href") ?? "";
    if (isAllowedAnnouncementUrl(href)) {
      handleExternalLinkClick(event);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }, []);

  if (!open) return null;

  const html = rendered && rendered.tag === selected?.tag ? rendered.html : "";
  const selectedUrl = selected?.url ?? null;

  return (
    <ModalShell
      onClose={onClose}
      title={t(lang, "helpChangelog")}
      description={
        items.length > 0
          ? tWithParams(lang, "changelogSubtitle", { count: items.length })
          : t(lang, "changelogEmpty")
      }
      icon={<Megaphone size={16} />}
      size="xl"
      scrollBody={false}
    >
      <PanelErrorBoundary lang={lang}>
        <div className="flex h-[min(62vh,520px)] min-h-0">
          <nav
            aria-label={t(lang, "changelogVersionLabel")}
            className="w-44 flex-shrink-0 overflow-y-auto border-r border-border bg-bg-sidebar/20 py-1.5"
          >
            {items.map((item) => {
              const active = selected?.tag === item.tag;
              return (
                <button
                  key={item.tag}
                  type="button"
                  onClick={() => setSelectedTag(item.tag)}
                  aria-current={active ? "true" : undefined}
                  className={`flex w-full flex-col items-start px-3 py-2 text-left transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)] ${
                    active ? "bg-bg-active" : "hover:bg-bg-hover"
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <span
                      className={`text-xs font-semibold ${
                        active ? "text-text-primary" : "text-text-secondary"
                      }`}
                    >
                      {item.tag}
                    </span>
                    {item.isCurrent && (
                      <span className="rounded bg-accent-light px-1 py-px text-2xs font-medium leading-none text-accent-text">
                        {t(lang, "changelogCurrent")}
                      </span>
                    )}
                  </span>
                  {item.date && (
                    <span className="mt-0.5 text-2xs leading-4 text-text-muted">{item.date}</span>
                  )}
                </button>
              );
            })}
          </nav>

          <section className="min-w-0 flex-1 overflow-y-auto px-4 py-4" onClick={handleBodyClick}>
            {selected ? (
              <>
                <h3 className="break-words text-sm font-semibold leading-5 text-text-primary">
                  {selected.title}
                </h3>
                {selected.date && (
                  <p className="mt-1 text-2xs leading-4 text-text-muted">
                    {selected.date}
                    {selected.isCurrent ? ` · ${t(lang, "changelogCurrent")}` : ""}
                  </p>
                )}

                {html ? (
                  <div
                    className="compact-markdown markdown-preview mt-3 text-text-secondary
                      [&_a]:text-accent-text [&_a]:underline
                      [&_code]:rounded [&_code]:bg-bg-secondary [&_code]:px-1 [&_code]:py-0.5
                      [&_strong]:font-semibold [&_strong]:text-text-primary"
                    dangerouslySetInnerHTML={{ __html: html }}
                  />
                ) : selected.body ? (
                  // Markdown is async; the raw text is not shown in the meantime
                  // because it would reflow a frame later.
                  <div className="mt-3 space-y-1.5" aria-hidden="true">
                    <div className="h-3 w-3/4 animate-pulse rounded bg-bg-active/60" />
                    <div className="h-3 w-full animate-pulse rounded bg-bg-active/60" />
                    <div className="h-3 w-2/3 animate-pulse rounded bg-bg-active/60" />
                  </div>
                ) : null}

                {selectedUrl && (
                  <button
                    type="button"
                    onClick={() => void openInDefaultBrowser(selectedUrl)}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-md border border-border bg-bg-primary px-2 py-1 text-xs font-medium text-accent-text transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-bg-hover"
                  >
                    {t(lang, "changelogViewRelease")}
                    <ExternalLink size={10} className="flex-shrink-0" />
                  </button>
                )}
              </>
            ) : (
              <p className="text-xs leading-5 text-text-muted">{t(lang, "changelogEmpty")}</p>
            )}
          </section>
        </div>
      </PanelErrorBoundary>
    </ModalShell>
  );
}
