import type { PreviewRow } from '@actual-app/core/server/transactions/import/review/index';
import { describe, expect, it } from 'vitest';

import {
  buildSession,
  fingerprintRows,
  isUsableSession,
  MAX_SESSION_BYTES,
  migrateSession,
  readSession,
  sessionToPreviewState,
  staleRowNames,
  writeSession,
} from './session';

function row(overrides: Partial<PreviewRow> = {}): PreviewRow {
  return {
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
    ...overrides,
  };
}

type Session = ReturnType<typeof buildSession>;

function session(
  overrides: Partial<{
    accountId: string;
    filename: string;
    trustLevel: 'paranoid' | 'cautious' | 'trusted';
    focusedIndex: number;
    state: {
      rows: PreviewRow[];
      trustLevel: 'paranoid' | 'cautious' | 'trusted';
    };
    editedRowKeys: ReadonlySet<string>;
    vendorChoices: ReadonlyMap<string, { raw: string; payeeId: string }>;
    ofxIdentities: readonly string[];
    savedAt: string;
  }> = {},
): Session {
  return buildSession({
    accountId: 'a-1',
    filename: '/tmp/demo.ofx',
    trustLevel: 'cautious',
    focusedIndex: 0,
    state: { rows: [row()], trustLevel: 'cautious' },
    editedRowKeys: new Set<string>(),
    vendorChoices: new Map(),
    ofxIdentities: [],
    savedAt: '2026-09-07T12:00:00.000Z',
    ...overrides,
  });
}

describe('buildSession', () => {
  it('holds the rows and what the user did with them', () => {
    const saved = session({
      editedRowKeys: new Set(['row-0']),
      vendorChoices: new Map([
        ['row-0', { raw: 'POS PURCHASE', payeeId: 'p-1' }],
      ]),
    });

    expect(saved.rows).toHaveLength(1);
    expect(saved.editedRowKeys).toEqual(['row-0']);
    expect(saved.vendorChoices).toEqual([
      ['row-0', { raw: 'POS PURCHASE', payeeId: 'p-1' }],
    ]);
    // The format version: a session written by an older version of the
    // review is discarded rather than half-understood.
    expect(saved.v).toBe(4);
  });

  it('holds the OFX identities so a resumed review can warn', () => {
    const saved = session({ ofxIdentities: ['BANKID|ACCTID'] });
    expect(saved.ofxIdentities).toEqual(['BANKID|ACCTID']);
  });

  it('discards a session that held a routing', () => {
    // A version 2 session held a routing — which rows went into which
    // account — and the review has no routing any more. Restoring it
    // would put every row into the account the review was opened for,
    // which is not what the user had done.
    const older = { ...session(), v: 2 };
    expect(isUsableSession(older)).toBe(false);
  });

  it('refuses a version 3 session until it is migrated', () => {
    // v3 sessions have no ofxIdentities. `isUsableSession` still requires
    // the current format; `readSession` migrates them before validating.
    const older = { ...session(), v: 3 };
    expect(isUsableSession(older)).toBe(false);
  });

  it('holds the trust level and the row the user was on', () => {
    const saved = session({
      trustLevel: 'trusted',
      focusedIndex: 3,
      state: { rows: [row()], trustLevel: 'trusted' },
    });

    expect(saved.trustLevel).toBe('trusted');
    expect(saved.focusedIndex).toBe(3);
  });

  it('does NOT hold the undo history', () => {
    // The undo stack holds whole states, and fifty of them would be a few
    // megabytes for a review the user is picking up again, not editing.
    const saved = session();
    expect(Object.keys(saved)).not.toContain('undoStack');
  });
});

describe('fingerprintRows', () => {
  it('is the same for the same rows', () => {
    const rows = [row()];
    expect(fingerprintRows(rows)).toBe(fingerprintRows(rows));
  });

  it('is different for different rows', () => {
    expect(fingerprintRows([row()])).not.toBe(
      fingerprintRows([row({ importedId: 'FITID-2' })]),
    );
  });
});

describe('the session as a string', () => {
  it('survives a round trip', () => {
    const saved = session({
      editedRowKeys: new Set(['row-0']),
      focusedIndex: 2,
      ofxIdentities: ['BANKID|ACCTID'],
    });

    const read = readSession(writeSession(saved));

    expect(read?.rows).toHaveLength(1);
    expect(read?.editedRowKeys).toEqual(['row-0']);
    expect(read?.focusedIndex).toBe(2);
    expect(read?.ofxIdentities).toEqual(['BANKID|ACCTID']);
  });

  it('is nothing when the stored value is not a session', () => {
    expect(readSession(null)).toBeUndefined();
    expect(readSession('')).toBeUndefined();
    expect(readSession('not json')).toBeUndefined();
    expect(readSession('{}')).toBeUndefined();
    expect(readSession('{"v":99}')).toBeUndefined();
  });

  it('is nothing when a row is not a row', () => {
    const broken = { ...session(), rows: [{ date: 42 }] };
    expect(readSession(JSON.stringify(broken))).toBeUndefined();
  });

  it('refuses a session from another version', () => {
    const older = { ...session(), v: 0 };
    expect(isUsableSession(older)).toBe(false);
  });

  it('migrates a version 3 session into a usable version 4 one', () => {
    // v4 added only ofxIdentities, so a v3 review is worth keeping: it is
    // upgraded with no identities, then validated like any other session.
    const v3: Record<string, unknown> = { ...session(), v: 3 };
    delete v3.ofxIdentities;

    const read = readSession(JSON.stringify(v3));

    expect(read?.v).toBe(4);
    expect(read?.ofxIdentities).toEqual([]);
    expect(read?.rows).toHaveLength(1);
    expect(isUsableSession(read)).toBe(true);
  });

  it('discards a malformed version 3 session', () => {
    // Migration does not bypass validation: a broken v3 blob is no more
    // usable than a broken v4 one.
    const v3: Record<string, unknown> = {
      ...session(),
      v: 3,
      focusedIndex: -1,
    };
    delete v3.ofxIdentities;
    expect(readSession(JSON.stringify(v3))).toBeUndefined();
  });

  it('leaves a version 2 session alone so it is discarded', () => {
    // v2 held a routing the review no longer understands. There is no
    // migration for it, so it fails validation and comes back undefined.
    const v2 = { ...session(), v: 2 };
    expect(migrateSession(v2)).toBe(v2);
    expect(readSession(JSON.stringify(v2))).toBeUndefined();
  });

  it('leaves a version 4 session unchanged', () => {
    const v4 = { ...session(), ofxIdentities: ['BANKID|ACCTID'] };
    expect(migrateSession(v4)).toBe(v4);
    expect(readSession(JSON.stringify(v4))?.ofxIdentities).toEqual([
      'BANKID|ACCTID',
    ]);
  });

  it.each([
    ['a fraction', 1.5],
    ['a negative index', -1],
    ['not a number', '0'],
    ['NaN', NaN],
  ])('refuses a focused index that is %s', (_label, focusedIndex) => {
    expect(isUsableSession({ ...session(), focusedIndex })).toBe(false);
  });

  it('accepts a focused index of zero', () => {
    expect(isUsableSession({ ...session(), focusedIndex: 0 })).toBe(true);
  });

  it('refuses an edited key that is not a string', () => {
    expect(isUsableSession({ ...session(), editedRowKeys: [42] })).toBe(false);
  });

  it.each([
    ['a plain object', { 'row-0': { raw: 'x', payeeId: 'p-1' } }],
    ['a short tuple', [['row-0']]],
    ['a choice with a non-string key', [[7, { raw: 'x', payeeId: 'p-1' }]]],
    ['a choice with no value', [['row-0', null]]],
    ['a choice with a non-string raw', [['row-0', { raw: 7, payeeId: 'p-1' }]]],
    [
      'a choice with a non-string payee id',
      [['row-0', { raw: 'x', payeeId: 7 }]],
    ],
  ])('refuses vendor choices that are %s', (_label, vendorChoices) => {
    expect(isUsableSession({ ...session(), vendorChoices })).toBe(false);
  });

  it('accepts a well-formed vendor choice', () => {
    const saved = session({
      vendorChoices: new Map([['row-0', { raw: 'x', payeeId: 'p-1' }]]),
    });
    expect(isUsableSession(JSON.parse(JSON.stringify(saved)))).toBe(true);
  });

  it.each([undefined, 42, null])(
    'refuses a fingerprint that is %s',
    fingerprint => {
      expect(isUsableSession({ ...session(), fingerprint })).toBe(false);
    },
  );

  it.each([undefined, 42, 'not a date', '2026-99-99'])(
    'refuses a savedAt that is %s',
    savedAt => {
      expect(isUsableSession({ ...session(), savedAt })).toBe(false);
    },
  );

  it('accepts a valid fingerprint and savedAt', () => {
    const saved = session({ savedAt: '2026-09-07T12:00:00.000Z' });
    saved.fingerprint = 'abc123';
    expect(isUsableSession(saved)).toBe(true);
  });
});

describe('sessionToPreviewState', () => {
  it('gives the rows and the trust level back', () => {
    const state = sessionToPreviewState(
      session({
        trustLevel: 'trusted',
        state: { rows: [row()], trustLevel: 'trusted' },
      }),
    );

    expect(state.trustLevel).toBe('trusted');
    expect(state.rows).toHaveLength(1);
  });
});

describe('staleRowNames', () => {
  const live = {
    accounts: [{ id: 'a-1', name: 'Demo Checking' }],
    payees: [{ id: 'p-1', name: 'Demo Vendor' }],
    categories: [{ id: 'c-1', name: 'Groceries' }],
  };

  it('says nothing when everything is still there', () => {
    const saved = session();
    expect(staleRowNames(saved, live)).toEqual([]);
  });

  it('says when the account is gone', () => {
    const saved = session({ accountId: 'a-gone' });
    expect(staleRowNames(saved, live)).toContain('a-gone');
  });

  it('says when a category is gone', () => {
    const saved = session();
    saved.rows[0].edits.categoryId = 'c-gone';
    expect(staleRowNames(saved, live)).toContain('c-gone');
  });

  it("says when a leg's category is gone", () => {
    const saved = session();
    saved.rows[0].edits.splits = [{ amountCents: -2500, categoryId: 'c-gone' }];
    expect(staleRowNames(saved, live)).toContain('c-gone');
  });

  it('says when the transfer account is gone', () => {
    // Applying a transfer to a deleted account fails with TRANSFER-001,
    // so the resumed review must not let it through.
    const saved = session();
    saved.rows[0].edits.transferAccountId = 'a-gone';
    expect(staleRowNames(saved, live)).toContain('a-gone');
  });

  it('says nothing when the transfer was cleared', () => {
    // An empty string means the user cleared the transfer, not that an
    // account with no id was picked.
    const saved = session();
    saved.rows[0].edits.transferAccountId = '';
    expect(staleRowNames(saved, live)).toEqual([]);
  });

  it('says nothing about a payee the user TYPED', () => {
    // A payee the user typed is not in the budget yet: the import
    // creates it.
    const saved = session();
    saved.rows[0].edits.payeeCanonical = 'Demo Brand New Payee';
    expect(staleRowNames(saved, live)).toEqual([]);
  });
});

describe('the size of a session', () => {
  it('is bounded', () => {
    expect(MAX_SESSION_BYTES).toBeLessThan(1024 * 1024);
  });
});
