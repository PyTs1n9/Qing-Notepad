import { useEffect, useRef, useState } from "react";

/**
 * How long a buffer has to stay quiet before its derived panels (statistics,
 * outline) are recomputed from it.
 *
 * 150 ms is below the threshold where a counter reads as "stuck" and above the
 * inter-key gap of normal typing, so a burst of keystrokes costs one scan
 * instead of one per key.
 */
export const SETTLED_DERIVED_DELAY_MS = 150;

/**
 * Trailing-edge settle for a value that changes on every keystroke.
 *
 * The editor buffer updates synchronously (`mdContentRef`), but the derived
 * panels scan the whole document: `computeMarkdownStats` costs ~2.3 ms at 28 KB
 * and ~40 ms at 600 KB, and `extractOutline` is another full pass. Running them
 * inside the keystroke's render is what makes typing in a long note stutter, so
 * they read this settled copy instead — the value lands once it has been stable
 * for `delayMs`.
 *
 * `resetKey` (note switch, external reload) settles immediately: a full-document
 * replacement is not typing, and the status bar must never sit on the previous
 * document's numbers while the next one is already on screen.
 */
export function useSettledValue<T>(
  value: T,
  delayMs: number = SETTLED_DERIVED_DELAY_MS,
  resetKey?: string | number | null,
): T {
  const [settled, setSettled] = useState(value);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetRef = useRef(resetKey);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const reset = resetRef.current !== resetKey;
    resetRef.current = resetKey;
    if (reset) {
      clearTimer();
      setSettled(value);
      return;
    }
    if (Object.is(value, settled)) return;

    clearTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setSettled(value);
    }, delayMs);
    return clearTimer;
  }, [value, delayMs, resetKey, settled]);

  // A note switch unmounts nothing here (the editor stays mounted), so the last
  // timer can outlive the effect's own cleanup when the component goes away.
  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  return settled;
}
