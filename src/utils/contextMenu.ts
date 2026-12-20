/**
 * Whether a `contextmenu` event landed on a text-editing surface that should
 * keep the WebView's native menu (cut / copy / paste / select all).
 *
 * `main.tsx` suppresses the system menu everywhere else, and in-app row menus
 * (note tree, tabs, sidebars) call `preventDefault` themselves. Those handlers
 * must let editable targets through untouched, otherwise a rename input inside
 * a row would lose its native menu and open the row's menu on top instead.
 */
export function isNativeTextMenuTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Node)) return false;
  const element = target instanceof Element ? target : target.parentElement;
  if (!element) return false;
  return (element instanceof HTMLElement && element.isContentEditable) || element.closest("input, textarea") !== null;
}
