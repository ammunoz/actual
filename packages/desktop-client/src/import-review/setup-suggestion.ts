/**
 * Stale-guard decision for the import setup screen's account suggestion.
 *
 * Choosing a file starts an async identity lookup. While that lookup is in
 * flight the user can change the account picker, or pick another file. A late
 * identity result must only prefill the picker when none of that happened.
 * Keeping the decision pure makes the race testable without mounting the page.
 */

import { isKeyboardReviewFile } from './open-import-modal';

export type SuggestionGuard = {
  /** The pick counter captured when the lookup started. */
  pick: number;
  /** The current pick counter; a bump means a newer file was chosen. */
  currentPick: number;
  /** True once the user explicitly changed the account picker. */
  accountPicked: boolean;
};

/**
 * Whether an identity result may still be applied to the setup picker.
 *
 * A new file supersedes the result, and an explicit account choice always wins
 * over a suggestion that arrives afterwards.
 */
export function shouldApplySuggestion({
  pick,
  currentPick,
  accountPicked,
}: SuggestionGuard): boolean {
  return pick === currentPick && !accountPicked;
}

/**
 * Whether a file picked on the setup screen can enter the keyboard review.
 *
 * The dialog only offers OFX/QFX, but a file can still arrive from elsewhere
 * (a drop, a stale dialog filter, a future caller). The setup screen checks
 * this before committing the file to the URL so a non-OFX file gets a clear
 * message instead of a parse failure deep inside the review.
 */
export function isReviewableSetupFile(filename: string): boolean {
  return isKeyboardReviewFile(filename);
}
