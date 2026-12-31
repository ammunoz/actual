import { useEffect, useRef, useState } from 'react';

/**
 * How long the cursor must settle before its row is announced.
 *
 * Holding j/k moves the cursor many times in a row; announcing each step
 * would queue a burst of speech. A short pause says only the row the user
 * stopped on.
 */
export const ANNOUNCEMENT_SETTLE_MS = 250;

/**
 * The text for the grid's visually-hidden live region.
 *
 * The grid moves its visual cursor with j/k, and a sighted person sees the
 * focus ring move. A screen reader user gets that from the live region
 * instead.
 *
 * `getText` is called only AFTER the cursor has settled, through a ref so
 * the latest row facts are used. It is not a dependency of the effect:
 * an edit to the row under the cursor must NOT re-announce that row.
 * Rows arrive asynchronously, so `hasRows` is a separate trigger — a
 * cursor position of zero is not a row until the rows exist.
 */
export function useCursorAnnouncement(
  focusedIndex: number,
  hasRows: boolean,
  getText: () => string,
): string {
  const [text, setText] = useState('');
  const getTextRef = useRef(getText);
  getTextRef.current = getText;

  useEffect(() => {
    // No rows means there is no row to announce — the first render of the
    // page is exactly this case. Wait for the rows to arrive.
    if (!hasRows) return;
    const timer = setTimeout(() => {
      setText(getTextRef.current());
    }, ANNOUNCEMENT_SETTLE_MS);
    // The cleanup cancels the pending timer both when the cursor moves
    // again (the debounce) and when the page unmounts.
    return () => clearTimeout(timer);
  }, [focusedIndex, hasRows]);

  return text;
}
