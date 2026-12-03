/**
 * When the import review writes its work to the session store on its own.
 *
 * The review is a route, not a modal: a browser Back, a sidebar click or a
 * reload unmounts the page without asking. The app has no data router, so
 * there is no `useBlocker` to hold the navigation. The next best thing is
 * to keep the session up to date as the user works, and to ask the browser
 * to confirm a reload while there is work to lose.
 *
 * The decision is kept here, pure, so it can be tested without a DOM.
 */

import type { ImportReviewSession } from './session';
import type { ReviewStatus } from './use-import-review';

/** How long the review waits after a change before writing the session. */
export const AUTOSAVE_DELAY_MS = 1000;

export type AutosaveDecision = {
  /** The review is showing rows, not setting up or applying. */
  status: ReviewStatus;
  /** The rows have been parsed; without them there is nothing to save. */
  hasState: boolean;
  /** The user has made a decision or an edit. */
  hasWork: boolean;
  /**
   * The review has finished — it was applied, saved-and-left or thrown
   * away. Once finished, no save may follow: an apply or a discard clears
   * the stored session, and an unmount save after that would bring it back.
   */
  finished: boolean;
};

/**
 * Pure: whether the review should write a session now.
 *
 * A review that has not been touched is not worth a session: there is
 * nothing to resume, and writing one would make the command bar offer to
 * resume an empty review. A review that is applying is already handing its
 * work to the budget; its session is about to be cleared.
 */
export function shouldAutosave(decision: AutosaveDecision): boolean {
  if (decision.finished) return false;
  if (decision.status !== 'reviewing') return false;
  if (!decision.hasState || !decision.hasWork) return false;
  return true;
}

/**
 * Pure: whether the browser should be asked to confirm a reload.
 *
 * The browser prompt is the only guard left on a reload or a tab close —
 * an in-app confirmation cannot fire there. It is shown only while the
 * review holds work that would otherwise be lost.
 */
export function shouldWarnBeforeUnload(decision: AutosaveDecision): boolean {
  return shouldAutosave(decision);
}

/**
 * Pure: whether autosave may write over the session already in the slot.
 *
 * There is ONE slot per budget. A session the user put aside explicitly
 * with `w` is theirs: an autosave from a fresh review must not replace it,
 * even when it came from the same file — the fingerprint ignores the
 * decisions and edits that make the put-aside review worth resuming. Only
 * an empty slot, or a review that was started FROM the stored session, may
 * write. Once this review has autosaved successfully it owns the slot too.
 */
export function canAutosaveOverStored({
  stored,
  resumedFromStored,
}: {
  stored: ImportReviewSession | undefined;
  resumedFromStored: boolean;
}): boolean {
  if (stored === undefined) return true;
  return resumedFromStored;
}
