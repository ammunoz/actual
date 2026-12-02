import { describe, expect, it } from 'vitest';

import type { AutosaveDecision } from './autosave';
import {
  AUTOSAVE_DELAY_MS,
  canAutosaveOverStored,
  shouldAutosave,
  shouldWarnBeforeUnload,
} from './autosave';
import { buildSession } from './session';
import type { ImportReviewSession } from './session';

function storedSession(
  fingerprint = 'abc',
  filename = '/tmp/a.ofx',
): ImportReviewSession {
  return {
    ...buildSession({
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
    }),
    fingerprint,
  };
}

const active: AutosaveDecision = {
  status: 'reviewing',
  hasState: true,
  hasWork: true,
  finished: false,
};

describe('shouldAutosave', () => {
  it('saves an active review the user has worked on', () => {
    expect(shouldAutosave(active)).toBe(true);
  });

  it.each(['idle', 'parsing', 'applying'] as const)(
    'does not save while the review is %s',
    status => {
      expect(shouldAutosave({ ...active, status })).toBe(false);
    },
  );

  it('does not save before the rows are there', () => {
    expect(shouldAutosave({ ...active, hasState: false })).toBe(false);
  });

  it('does not save an untouched review', () => {
    expect(shouldAutosave({ ...active, hasWork: false })).toBe(false);
  });

  it('never saves a review that was applied, saved or discarded', () => {
    expect(shouldAutosave({ ...active, finished: true })).toBe(false);
  });
});

describe('canAutosaveOverStored', () => {
  it('writes when the slot is empty', () => {
    expect(
      canAutosaveOverStored({ stored: undefined, resumedFromStored: false }),
    ).toBe(true);
  });

  it('writes over the session this review was resumed from', () => {
    expect(
      canAutosaveOverStored({
        stored: storedSession('other', '/tmp/b.ofx'),
        resumedFromStored: true,
      }),
    ).toBe(true);
  });

  it('does not overwrite a put-aside session of the same file', () => {
    // The fingerprint ignores decisions and edits, so a fresh review of the
    // same file is NOT the same work as the review the user put aside.
    expect(
      canAutosaveOverStored({
        stored: storedSession(),
        resumedFromStored: false,
      }),
    ).toBe(false);
  });

  it('does not overwrite a put-aside session of another file', () => {
    expect(
      canAutosaveOverStored({
        stored: storedSession('other', '/tmp/b.ofx'),
        resumedFromStored: false,
      }),
    ).toBe(false);
  });

  it('waits about a second after a change', () => {
    expect(AUTOSAVE_DELAY_MS).toBeGreaterThanOrEqual(500);
    expect(AUTOSAVE_DELAY_MS).toBeLessThanOrEqual(2000);
  });
});

describe('shouldWarnBeforeUnload', () => {
  it('warns exactly when there is work an unload would lose', () => {
    expect(shouldWarnBeforeUnload(active)).toBe(true);
    expect(shouldWarnBeforeUnload({ ...active, hasWork: false })).toBe(false);
    expect(shouldWarnBeforeUnload({ ...active, finished: true })).toBe(false);
    expect(shouldWarnBeforeUnload({ ...active, status: 'applying' })).toBe(
      false,
    );
  });
});
