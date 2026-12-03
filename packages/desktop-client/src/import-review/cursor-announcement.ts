import type { TFunction } from 'i18next';

/**
 * The row the visual cursor is on, in the words a screen reader needs.
 *
 * The grid moves its cursor with j/k, and a sighted person sees the focus
 * ring move. A person using a screen reader gets nothing from a ring, so
 * the same move is announced in a live region. This is the TEXT of that
 * announcement, kept pure so it can be tested without a rendered table.
 */
export type CursorAnnouncementRow = {
  /** The focused row's position, 1-BASED (a person counts from one). */
  index: number;
  /** How many rows the review has. */
  total: number;
  /** The row's payee, as the grid's Payee column spells it. */
  payee: string;
  /** The row's amount, formatted the way the grid formats it. */
  amount: string;
  /** The row's status, as its status badge spells it. */
  status: string;
};

/**
 * The live-region text for a focused row.
 *
 * `t` is passed in rather than called through a hook so this stays PURE:
 * the caller owns the translation, and a test can supply a plain function.
 * Empty fields become an em dash rather than a blank, so the announcement
 * never ends in a dangling comma.
 */
export function cursorAnnouncement(
  row: CursorAnnouncementRow,
  t: TFunction,
): string {
  const text = (value: string) => (value.trim() === '' ? '—' : value.trim());
  return t('Row {{index}} of {{total}}: {{payee}}, {{amount}}, {{status}}', {
    index: row.index,
    total: row.total,
    payee: text(row.payee),
    amount: text(row.amount),
    status: text(row.status),
  });
}
