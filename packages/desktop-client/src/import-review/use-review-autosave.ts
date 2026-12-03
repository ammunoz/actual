/**
 * Keep a review on this device as the user works.
 *
 * The review is a route, not a modal: a browser Back, a sidebar click or a
 * reload unmounts the page without asking, and there is no data router here
 * to give us a `useBlocker`. Writing the session as the work happens means
 * the command bar's resume item and `/import?resume=1` can pick it up.
 */

import { useCallback, useEffect, useRef } from 'react';

import {
  AUTOSAVE_DELAY_MS,
  canAutosaveOverStored,
  shouldAutosave,
  shouldWarnBeforeUnload,
} from './autosave';
import type { AutosaveDecision } from './autosave';
import type { ImportReviewSession } from './session';

/**
 * The event `use-import-session` dispatches when the slot changes. The
 * store keeps this name private, so mirror it here: the hook caches the
 * parsed session and listens for the same event instead of reading and
 * parsing `localStorage` on every tick.
 */
const SESSION_CHANGED_EVENT = 'import-review-session-changed';

export type UseReviewAutosaveOpts = {
  /** What the review holds right now. The latch is owned by this hook. */
  decision: Omit<AutosaveDecision, 'finished'>;
  /** Save the review. The hook ignores failure — explicit saves report it. */
  saveSession: () => boolean;
  /** Read the ONE stored session, fresh from the store. */
  readStoredSession: () => ImportReviewSession | undefined;
  /** Whether this review came from the stored session. */
  resumedFromStored: boolean;
};

/**
 * Install the autosave and unload guard for an active review.
 *
 * `finish` latches the guard off. Call it BEFORE clearing or navigating
 * away after an apply, a save-and-leave or a discard: an unmount write must
 * not bring back a session that was just cleared.
 */
export function useReviewAutosave({
  decision,
  saveSession,
  readStoredSession,
  resumedFromStored,
}: UseReviewAutosaveOpts): { finish: () => void } {
  const finishedRef = useRef(false);
  const decisionRef = useRef<AutosaveDecision>({
    ...decision,
    finished: false,
  });
  const saveRef = useRef(saveSession);
  const resumedRef = useRef(resumedFromStored);
  // Parsing the session on every debounce tick is wasted work. Read it once
  // here, and refresh the cache only when the slot actually changes.
  const cachedStoredRef = useRef<ImportReviewSession | undefined>(undefined);
  // Once THIS review has written the slot, it owns it: later ticks may keep
  // updating its own session even though it did not come from a resume.
  const ownsSlotRef = useRef(false);

  // Keep the callbacks' view fresh without making them change identity: the
  // unmount write and the unload handler are installed once per decision,
  // not once per render.
  useEffect(() => {
    decisionRef.current = { ...decision, finished: finishedRef.current };
    saveRef.current = saveSession;
    resumedRef.current = resumedFromStored;
  }, [decision, saveSession, resumedFromStored]);

  useEffect(() => {
    const refresh = () => {
      cachedStoredRef.current = readStoredSession();
    };
    refresh();
    window.addEventListener(SESSION_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(SESSION_CHANGED_EVENT, refresh);
  }, [readStoredSession]);

  const autosaveNow = useCallback(() => {
    const now = decisionRef.current;
    if (!shouldAutosave(now)) return;
    if (
      !canAutosaveOverStored({
        stored: cachedStoredRef.current,
        resumedFromStored: resumedRef.current || ownsSlotRef.current,
      })
    ) {
      // The slot holds a review the user put aside. Autosave is silent;
      // the unload guard still warns, because THIS review can still be lost.
      return;
    }
    let saved = false;
    try {
      saved = saveRef.current();
    } catch {
      // A full or unavailable store must not interrupt the user. The
      // explicit save still says so when it fails.
    }
    if (saved) ownsSlotRef.current = true;
  }, []);

  const finish = useCallback(() => {
    finishedRef.current = true;
    decisionRef.current.finished = true;
  }, []);

  useEffect(() => {
    if (!shouldAutosave({ ...decision, finished: finishedRef.current })) return;
    const timer = window.setTimeout(autosaveNow, AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [decision, autosaveNow]);

  // The debounce must not be what saves on unmount: there may be no second
  // left before the page goes. `localStorage` is synchronous, so this write
  // is too.
  useEffect(
    () => () => {
      autosaveNow();
    },
    [autosaveNow],
  );

  useEffect(() => {
    if (
      !shouldWarnBeforeUnload({ ...decision, finished: finishedRef.current })
    ) {
      return;
    }
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      autosaveNow();
      // Re-read the decision: `finish` can be called in the same tick as a
      // navigation, and a finished review must not get a browser prompt.
      if (!shouldWarnBeforeUnload(decisionRef.current)) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [decision, autosaveNow]);

  return { finish };
}
