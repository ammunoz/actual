import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AUTOSAVE_DELAY_MS } from './autosave';
import { buildSession } from './session';
import type { ImportReviewSession } from './session';
import { useReviewAutosave } from './use-review-autosave';

type Decision = {
  status: 'idle' | 'parsing' | 'reviewing' | 'applying';
  hasState: boolean;
  hasWork: boolean;
};

const active: Decision = {
  status: 'reviewing',
  hasState: true,
  hasWork: true,
};
function stored(
  fingerprint = 'abc',
  filename = '/tmp/a.ofx',
): ImportReviewSession {
  return buildSession({
    accountId: 'a-1',
    filename,
    trustLevel: 'cautious',
    focusedIndex: 0,
    state: {
      rows: [
        {
          accountId: 'a-1',
          importedId: 'FITID-1',
          date: '2026-09-07',
          amountCents: -2500,
          payeeRaw: 'Demo Vendor',
          previewKey: 'row-0',
          payeeCanonical: 'Demo Vendor',
          payeeMatchSource: 'existing-prefix',
          flags: [],
          decision: 'pending',
          edits: {},
        },
      ],
      trustLevel: 'cautious',
    },
    editedRowKeys: new Set(),
    vendorChoices: new Map(),
    ofxIdentities: [],
    savedAt: '2026-09-07T12:00:00.000Z',
  });
}

type AutosaveOpts = {
  decision?: Decision;
  saveSession?: () => boolean;
  readStoredSession?: () => ImportReviewSession | undefined;
  resumedFromStored?: boolean;
};

function renderAutosave(initial: AutosaveOpts = {}) {
  let opts = initial;
  const saveSession = vi.fn(() => true);
  const view = renderHook(() =>
    useReviewAutosave({
      decision: opts.decision ?? active,
      saveSession: opts.saveSession ?? saveSession,
      readStoredSession: opts.readStoredSession ?? (() => undefined),
      resumedFromStored: opts.resumedFromStored ?? false,
    }),
  );
  return {
    ...view,
    saveSession,
    // A new decision object stands for the next edit: it re-arms the
    // debounce the same way a changed review state does on the page.
    rerenderWith(next: AutosaveOpts) {
      opts = { ...opts, ...next };
      view.rerender();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useReviewAutosave', () => {
  it('saves after the debounce while the user has work', async () => {
    const { saveSession } = renderAutosave();

    await act(() => vi.advanceTimersByTime(AUTOSAVE_DELAY_MS - 1));
    expect(saveSession).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTime(1));
    expect(saveSession).toHaveBeenCalledTimes(1);
  });

  it('does nothing while the review has no work', async () => {
    const { saveSession } = renderAutosave({
      decision: { ...active, hasWork: false },
    });
    await act(() => vi.advanceTimersByTime(AUTOSAVE_DELAY_MS * 2));
    expect(saveSession).not.toHaveBeenCalled();
  });

  it('saves synchronously on unmount', () => {
    const { saveSession, unmount } = renderAutosave();
    expect(saveSession).not.toHaveBeenCalled();
    unmount();
    expect(saveSession).toHaveBeenCalledTimes(1);
  });

  it('does not save on unmount once finished', () => {
    const { saveSession, unmount, result } = renderAutosave();
    act(() => result.current.finish());
    unmount();
    expect(saveSession).not.toHaveBeenCalled();
  });

  it('does not save from a pending timer once finished', async () => {
    const { saveSession, result } = renderAutosave();
    act(() => result.current.finish());
    await act(() => vi.advanceTimersByTime(AUTOSAVE_DELAY_MS * 2));
    expect(saveSession).not.toHaveBeenCalled();
  });

  it('does not overwrite a different review put aside by the user', async () => {
    const other = stored('different');
    const { saveSession, unmount } = renderAutosave({
      readStoredSession: () => other,
    });
    await act(() => vi.advanceTimersByTime(AUTOSAVE_DELAY_MS * 2));
    unmount();
    expect(saveSession).not.toHaveBeenCalled();
  });

  it('does write over the session this review was resumed from', async () => {
    const same = stored('different');
    const { saveSession } = renderAutosave({
      readStoredSession: () => same,
      resumedFromStored: true,
    });
    await act(() => vi.advanceTimersByTime(AUTOSAVE_DELAY_MS));
    expect(saveSession).toHaveBeenCalledTimes(1);
  });

  it('reads the stored session once, not on every edit', async () => {
    const readStoredSession = vi.fn(() => undefined);
    const { saveSession, rerenderWith } = renderAutosave({ readStoredSession });
    await act(() => vi.advanceTimersByTime(AUTOSAVE_DELAY_MS));
    rerenderWith({ decision: { ...active } });
    await act(() => vi.advanceTimersByTime(AUTOSAVE_DELAY_MS));
    rerenderWith({ decision: { ...active } });
    await act(() => vi.advanceTimersByTime(AUTOSAVE_DELAY_MS));
    expect(saveSession).toHaveBeenCalledTimes(3);
    expect(readStoredSession).toHaveBeenCalledTimes(1);
  });

  it('refreshes the cached session when the store signals a change', async () => {
    let slot: ImportReviewSession | undefined;
    const { saveSession } = renderAutosave({
      readStoredSession: () => slot,
    });
    slot = stored('put-aside');
    await act(async () => {
      window.dispatchEvent(new Event('import-review-session-changed'));
    });
    await act(() => vi.advanceTimersByTime(AUTOSAVE_DELAY_MS));
    expect(saveSession).not.toHaveBeenCalled();
  });

  it('keeps saving its own session after its first successful write', async () => {
    const { saveSession, rerenderWith } = renderAutosave();
    await act(() => vi.advanceTimersByTime(AUTOSAVE_DELAY_MS));
    expect(saveSession).toHaveBeenCalledTimes(1);
    // The first write did not come with a SESSION_CHANGED event in this
    // test, so the cache still says "empty". Owning the slot is enough.
    rerenderWith({ decision: { ...active } });
    await act(() => vi.advanceTimersByTime(AUTOSAVE_DELAY_MS));
    expect(saveSession).toHaveBeenCalledTimes(2);
  });

  const beforeUnload = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event;
  };

  it('asks the browser to confirm an unload while there is work', () => {
    const { saveSession } = renderAutosave();
    const event = beforeUnload();
    expect(event.defaultPrevented).toBe(true);
    expect(saveSession).toHaveBeenCalledTimes(1);
  });

  it('stops asking after the review is finished', () => {
    const { saveSession, result } = renderAutosave();
    act(() => result.current.finish());
    const event = beforeUnload();
    expect(event.defaultPrevented).toBe(false);
    expect(saveSession).not.toHaveBeenCalled();
  });

  it('still asks about a different stored review, but does not overwrite it', () => {
    const other = stored('different');
    const { saveSession } = renderAutosave({
      readStoredSession: () => other,
    });
    expect(beforeUnload().defaultPrevented).toBe(true);
    expect(saveSession).not.toHaveBeenCalled();
  });
});
