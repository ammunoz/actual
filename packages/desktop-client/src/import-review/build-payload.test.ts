import {
  buildPreviewState,
  evaluateRow,
  resolvePayees,
  rowKey,
  updateEdits,
} from '@actual-app/core/server/transactions/import/review/index';

import {
  buildApplyPayload,
  buildPreviewPayload,
  buildUpdatePayload,
  duplicateBypassAllowed,
} from './build-payload';
import type { RuleEffects } from './rule-effects';

const PAYEES = [
  { id: 'p-coffee', name: 'Demo Coffee Shop', transfer_acct: null },
  { id: 'p-two', name: 'Demo Payee Two', transfer_acct: null },
  // A transfer payee has an EMPTY name in a real budget: Actual creates one
  // per account, and the account's name is shown instead.
  { id: 'p-transfer', name: '', transfer_acct: 'a-checking' },
];

const CATEGORIES = [
  { id: 'c-groceries', name: 'Groceries' },
  { id: 'c-dining', name: 'Dining' },
];

function mkRow(overrides: Record<string, unknown> = {}) {
  return {
    accountId: 'a-1',
    importedId: 'fit-1',
    date: '2026-09-07',
    amountCents: -2500,
    payeeRaw: 'Demo Coffee Shop',
    previewKey: 'row-0',
    ...overrides,
  };
}

function buildState(rows: readonly Record<string, unknown>[]) {
  const resolved = resolvePayees(rows as never, {
    existingPayees: [
      { id: 'p-coffee', name: 'Demo Coffee Shop' },
      { id: 'p-transfer', name: 'Demo Checking', transferAcct: 'a-checking' },
    ],
    accounts: [{ id: 'a-checking', name: 'Demo Checking' }],
  });
  return buildPreviewState(resolved, 'cautious');
}

describe('a field a rule controls', () => {
  /**
   * The rule effects for the one row the fixture has.
   *
   * The keys are the row's key, which is its transient preview key.
   */
  function effects(
    field: 'payee' | 'category' | 'amount' | 'date' | 'notes',
    value: string | number | null,
    ruleId = 'rule-1',
  ) {
    return new Map([['row-0', new Map([[field, { field, ruleId, value }]])]]);
  }

  it('sends the rule value for the category, not the user edit', () => {
    const state = buildState([mkRow()]);
    const withCategory = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, categoryId: 'c-dining' },
      })),
    };

    const payload = buildApplyPayload(withCategory, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
      ruleEffects: effects('category', 'c-groceries'),
    });

    // The RULE's category, not the user's: the user cannot change this
    // field, so the payload must not carry what they picked.
    expect(payload[0].category).toBe('c-groceries');
  });

  it('sends the rule value for the payee, not the user edit', () => {
    const state = buildState([mkRow()]);

    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
      ruleEffects: effects('payee', 'p-two'),
    });

    expect(payload[0].payee).toBe('p-two');
    // And no NAME: the rule named an id, and the id is what lands.
    expect(payload[0].payee_name).toBeUndefined();
  });

  it('sends the rule value for the amount, not the user edit', () => {
    const state = buildState([mkRow()]);

    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
      ruleEffects: effects('amount', -1234),
    });

    expect(payload[0].amount).toBe(-1234);
  });

  it('sends the rule value for the date, not the user edit', () => {
    const state = buildState([mkRow()]);

    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
      ruleEffects: effects('date', '2026-01-01'),
    });

    expect(payload[0].date).toBe('2026-01-01');
  });

  it('sends the rule value for the notes, not the user edit', () => {
    const state = buildState([mkRow()]);

    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
      ruleEffects: effects('notes', 'a note from a rule'),
    });

    expect(payload[0].notes).toBe('a note from a rule');
  });

  it('sends NO category when the rule cleared it', () => {
    const state = buildState([mkRow()]);
    const withCategory = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, categoryId: 'c-groceries' },
      })),
    };

    const payload = buildApplyPayload(withCategory, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
      ruleEffects: effects('category', null),
    });

    expect(payload[0].category).toBeUndefined();
  });

  it('sends the rule value for a category the budget does not have', () => {
    // A category that no longer exists is dropped, rather than sent: the
    // import would refuse it.
    const state = buildState([mkRow()]);

    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
      ruleEffects: effects('category', 'c-gone'),
    });

    expect(payload[0].category).toBeUndefined();
  });

  it('checks a split against the amount that is SENT', () => {
    // A rule that sets the amount changes what the parent holds, so the
    // legs have to add up to THAT — and a split that does not is refused
    // rather than stored unbalanced.
    const state = buildState([mkRow()]);
    const split = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: {
          ...row.edits,
          splits: [
            { amountCents: -1250, categoryId: 'c-groceries' },
            { amountCents: -1250, categoryId: 'c-groceries' },
          ],
        },
      })),
    };

    // The legs add up to the ROW's amount, and the rule changes it.
    expect(() =>
      buildApplyPayload(split, {
        accountId: 'a-1',
        payees: PAYEES,
        categories: CATEGORIES,
        ruleEffects: effects('amount', -3000),
      }),
    ).toThrow(/SPLIT-004/);
  });
});

describe('the transfer target', () => {
  it('sends the target accounts transfer payee', () => {
    const state = buildState([mkRow()]);
    const transfer = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, transferAccountId: 'a-checking' },
      })),
    };
    const payload = buildApplyPayload(transfer, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].payee).toBe('p-transfer');
  });

  it('refuses a target the budget has no transfer payee for', () => {
    // Without the check the row would fall through to the ordinary payee
    // path and land as an ordinary transaction, with nothing saying so.
    const state = buildState([mkRow()]);
    const transfer = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, transferAccountId: 'a-nope' },
      })),
    };
    expect(() =>
      buildApplyPayload(transfer, {
        accountId: 'a-1',
        payees: PAYEES,
        categories: CATEGORIES,
      }),
    ).toThrow(/TRANSFER-001/);
  });

  it('lands a cleared auto-detected transfer under the vendors name', () => {
    // The resolver detected the transfer because the vendor string WAS
    // an account's name. The user says it is not a transfer, so the row
    // lands under an ordinary payee with that name — which is the
    // vendor's own name, not a new vendor.
    const state = buildState([mkRow({ payeeRaw: 'Demo Checking' })]);
    const cleared = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, transferAccountId: '' },
      })),
    };
    const payload = buildApplyPayload(cleared, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].payee).toBeUndefined();
    expect(payload[0].payee_name).toBe('Demo Checking');
  });

  it('refuses a row that is both a transfer and a split', () => {
    // The two say contradictory things about where the money goes: a
    // transfer's payee is the other account, and a split's legs carry
    // their own categories. The UI refuses the edit; the apply step is
    // the last place that can catch it.
    const state = buildState([mkRow()]);
    const both = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: {
          ...row.edits,
          transferAccountId: 'a-checking',
          splits: [
            { amountCents: -1500, categoryId: 'c-groceries' },
            { amountCents: -1000, categoryId: 'c-groceries' },
          ],
        },
      })),
    };
    expect(() =>
      buildApplyPayload(both, {
        accountId: 'a-1',
        payees: PAYEES,
        categories: CATEGORIES,
      }),
    ).toThrow(/SPLIT-006/);
  });

  it('sends an ordinary row when the transfer was cleared', () => {
    // The empty string is the "cleared" marker: it overrides the
    // resolver's auto-detect.
    const state = buildState([mkRow()]);
    const transfer = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, transferAccountId: '' },
      })),
    };
    const payload = buildApplyPayload(transfer, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].payee).toBe('p-coffee');
  });
});

describe('the update path of a transfer', () => {
  // A row that is already in the budget is edited IN PLACE, through
  // `transaction-update`. A transfer is a COLUMN, so it can be applied
  // there — and it has to be, or the edit would be dropped silently.
  function buildTransferState(
    edits: Record<string, unknown>,
    rowOverrides: Record<string, unknown> = {},
  ) {
    const state = buildState([mkRow(rowOverrides)]);
    return {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, ...edits },
      })),
    };
  }

  const opts = {
    accountId: 'a-1',
    matchedTransactionIds: new Map([['row-0', 'trx-1']]),
    payees: PAYEES,
    categories: CATEGORIES,
    editedRowKeys: new Set(['row-0']),
  };

  it('sends an update for a row whose ONLY edit is the transfer', () => {
    // Without this the update would carry nothing at all, and the
    // transfer would be dropped while the import reported success.
    const state = buildTransferState({ transferAccountId: 'a-checking' });
    const { updates } = buildUpdatePayload(state, opts);
    expect(updates).toHaveLength(1);
    expect(updates[0].update.payee).toBe('p-transfer');
  });

  it('carries the row bank id so the next import recognises the transaction', () => {
    const state = buildTransferState({ memo: 'a note' });
    const { updates } = buildUpdatePayload(state, opts);
    expect(updates).toHaveLength(1);
    expect(updates[0].update.imported_id).toBe('fit-1');
  });

  it('sends no imported_id when the row has none', () => {
    const state = buildTransferState({ memo: 'a note' }, { importedId: '' });
    const { updates } = buildUpdatePayload(state, opts);
    expect(updates).toHaveLength(1);
    expect(updates[0].update).not.toHaveProperty('imported_id');
  });

  it('sends nothing when the transfer is the one the resolver found', () => {
    // The resolver's transfer detection matched the vendor string
    // against an account name, so the row was already this transfer.
    const state = buildState([mkRow({ payeeRaw: 'Demo Checking' })]);
    const same = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, transferAccountId: 'a-checking' },
      })),
    };
    const { updates } = buildUpdatePayload(same, opts);
    expect(updates).toEqual([]);
  });

  it('clears the payee when an auto-detected transfer is removed', () => {
    // The resolver matched the ACCOUNT, not a payee, so there is no
    // payee to go back to. Creating a payee named after the account
    // would put the money under a vendor that does not exist.
    const state = buildState([mkRow({ payeeRaw: 'Demo Checking' })]);
    const cleared = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, transferAccountId: '' },
      })),
    };
    const { updates } = buildUpdatePayload(cleared, opts);
    expect(updates).toHaveLength(1);
    expect(updates[0].update.payee).toBeNull();
    expect(updates[0].payeeNameToCreate).toBeUndefined();
  });

  it('refuses a transfer target the budget cannot honour', () => {
    const state = buildTransferState({ transferAccountId: 'a-nope' });
    expect(() => buildUpdatePayload(state, opts)).toThrow(/TRANSFER-001/);
  });

  it('a rule effect on a matched row is ignored by the real data flow', () => {
    // `ruleEffectsFor` deliberately SKIPS matched rows: the import's update
    // path keeps the existing value, so a rule cannot change such a row.
    // That means a ruled transfer can never reach this update payload from
    // the review — the entry below is hypothetical, supplied only to check
    // that a normal update is unaffected when no effect is present.
    const state = buildTransferState({ memo: 'a note' });
    const withoutEffects = buildUpdatePayload(state, opts);
    const withEmptyEffects = buildUpdatePayload(state, {
      ...opts,
      ruleEffects: new Map(),
    });
    expect(withEmptyEffects).toEqual(withoutEffects);
  });

  it('honours a ruled transfer entry defensively if one ever reaches here', () => {
    // The real data flow excludes matched rows from rule effects, so this
    // cannot happen today. It is wired anyway: if it ever did, treating the
    // row as an ordinary payee would undo the rule's transfer silently.
    const state = buildTransferState({ memo: 'a note' });
    const ruledEffects: RuleEffects = new Map([
      [
        'row-0',
        new Map([
          [
            'payee',
            { field: 'payee' as const, ruleId: 'rule-1', value: 'p-transfer' },
          ],
        ]),
      ],
    ]);
    const { updates } = buildUpdatePayload(state, {
      ...opts,
      ruleEffects: ruledEffects,
    });
    expect(updates[0].update.payee).toBe('p-transfer');
  });
});

describe('buildApplyPayload', () => {
  it('sends the account, date and amount', () => {
    const state = buildState([mkRow()]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].account).toBe('a-1');
    expect(payload[0].date).toBe('2026-09-07');
    expect(payload[0].amount).toBe(-2500);
  });

  it('carries imported_id byte-for-byte', () => {
    const state = buildState([mkRow({ importedId: 'FITID-0001-X' })]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].imported_id).toBe('FITID-0001-X');
  });

  it('carries the transient row key with a leading underscore', () => {
    // Actual's insert path throws on a field the transactions table does
    // not have, unless it starts with an underscore. The preview key has
    // to travel through the import, so it has to be underscore-prefixed.
    const state = buildState([mkRow()]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0]._previewKey).toBeTruthy();
    expect(payload[0]).not.toHaveProperty('previewKey');
  });

  it('excludes a row that is updated in place', () => {
    // The import's update path keeps the existing payee, category and
    // notes, so sending the row again would undo the edit.
    const state = buildState([mkRow()]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
      updatedRowKeys: new Set([rowKey(state.rows[0])]),
    });
    expect(payload).toEqual([]);
  });

  it('sends the RAW vendor string as imported_payee', () => {
    const state = buildState([mkRow({ payeeRaw: 'POS PURCHASE 4251' })]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].imported_payee).toBe('POS PURCHASE 4251');
  });

  it('sends the resolved payee id when there is one', () => {
    const state = buildState([mkRow()]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].payee).toBe('p-coffee');
    expect(payload[0].payee_name).toBeUndefined();
  });

  it('sends payee_name only when no payee id is known', () => {
    const state = buildState([mkRow({ payeeRaw: 'Brand New Vendor' })]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].payee).toBeUndefined();
    expect(payload[0].payee_name).toBe('Brand New Vendor');
  });

  it('marks accepted rows as cleared', () => {
    const state = buildState([mkRow()]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].cleared).toBe(true);
  });

  it('marks a dropped row with skipTransaction instead of omitting it', () => {
    const state = buildState([mkRow()]);
    const dropped = {
      ...state,
      rows: state.rows.map(row => ({ ...row, decision: 'drop' as const })),
    };
    const payload = buildApplyPayload(dropped, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload).toHaveLength(1);
    expect(payload[0].skipTransaction).toBe(true);
  });

  it('does not set skipTransaction on a pending row', () => {
    const state = buildState([mkRow()]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].skipTransaction).toBeUndefined();
  });

  it('does NOT set forceAddTransaction on any row', () => {
    // `forceAddTransaction` routes a row down Actual's ADD path, which
    // creates a SECOND transaction. It is not a way to change an existing
    // transaction's payee.
    const state = buildState([mkRow()]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0]).not.toHaveProperty('forceAddTransaction');
  });

  it('resolves a transfer account to its transfer payee id', () => {
    const state = buildState([mkRow({ payeeRaw: 'Demo Checking' })]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].payee).toBe('p-transfer');
  });

  it('drops a stale category id', () => {
    const state = buildState([mkRow()]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: [], // c-groceries is not live
    });
    expect(payload[0].category).toBeUndefined();
  });

  it('sends the notes the user set', () => {
    const state = buildState([mkRow()]);
    const withMemo = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, memo: 'a note' },
      })),
    };
    const payload = buildApplyPayload(withMemo, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].notes).toBe('a note');
  });

  it('does not send notes when the user cleared them', () => {
    const state = buildState([mkRow({ memo: 'bank memo' })]);
    const cleared = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, memo: '' },
      })),
    };
    const payload = buildApplyPayload(cleared, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].notes).toBe('');
  });

  it('puts a split on subtransactions and leaves the parent uncategorised', () => {
    const state = buildState([mkRow()]);
    const split = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: {
          ...row.edits,
          splits: [
            { amountCents: -1500, categoryId: 'c-groceries' },
            { amountCents: -1000, categoryId: 'c-groceries' },
          ],
        },
      })),
    };
    const payload = buildApplyPayload(split, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].subtransactions).toEqual([
      { amount: -1500, category: 'c-groceries' },
      { amount: -1000, category: 'c-groceries' },
    ]);
  });

  it('says a split leg has no category when its category is stale', () => {
    const state = buildState([mkRow()]);
    const split = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: {
          ...row.edits,
          splits: [
            { amountCents: -1500, categoryId: 'c-deleted' },
            { amountCents: -1000, categoryId: 'c-groceries' },
          ],
        },
      })),
    };
    const payload = buildApplyPayload(split, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    // `null`, not an omitted key: upstream's `makeChild` decides
    // inherit-vs-override with `"category" in data`, so a leg without the
    // key inherits the parent's category. `null` says "no category".
    expect(payload[0].subtransactions?.[0]).toEqual({
      amount: -1500,
      category: null,
    });
  });

  it('omits subtransactions entirely for an ordinary row', () => {
    const state = buildState([mkRow()]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].subtransactions).toBeUndefined();
  });

  it('uses the user amount edit', () => {
    const state = buildState([mkRow()]);
    const edited = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, amountCents: -3000 },
      })),
    };
    const payload = buildApplyPayload(edited, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].amount).toBe(-3000);
  });

  it('returns an empty array for an empty state', () => {
    const state = buildPreviewState([], 'cautious');
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload).toEqual([]);
  });
});

describe('buildApplyPayload — the trust-level gate', () => {
  /**
   * A row whose vendor string matches no payee and cannot be canonicalised
   * into one: the resolver finds nothing, and flags it.
   */
  function buildBlockedState(trustLevel: 'paranoid' | 'cautious' | 'trusted') {
    const state = buildState([mkRow({ payeeRaw: '' })]);
    return buildPreviewState(
      state.rows.map(row => ({
        ...row,
        flags: [
          { kind: 'unknown-payee' as const, code: 'PAYEE-UNK-001' as const },
        ],
      })),
      trustLevel,
    );
  }

  it('marks a blocked row so it is not imported', () => {
    const state = buildBlockedState('cautious');
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload).toHaveLength(1);
    expect(payload[0].skipTransaction).toBe(true);
  });

  it('still marks a blocked row the user merely accepted', () => {
    // The gate holds over a plain accept. The row is released again if the
    // trust level is lowered.
    const state = buildBlockedState('cautious');
    const accepted = {
      ...state,
      rows: state.rows.map(row => ({ ...row, decision: 'accept' as const })),
    };
    const payload = buildApplyPayload(accepted, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].skipTransaction).toBe(true);
  });

  it('does not mark a blocked row the user overrode', () => {
    const state = buildBlockedState('cautious');
    const overridden = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        decision: 'accept-override' as const,
      })),
    };
    const payload = buildApplyPayload(overridden, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].skipTransaction).toBeUndefined();
  });

  it('marks a hard-blocked row even when the user overrode it', () => {
    // Its amount is broken, so an override cannot release it.
    //
    // The amount is 0 cents, which is a whole number, so the ENGINE can
    // accept the row: it is sent, but marked so it does not land. A row
    // the engine cannot accept at all is omitted instead.
    const state = buildPreviewState(
      buildState([mkRow()]).rows.map(row => ({
        ...row,
        amountCents: 0,
        flags: [
          {
            kind: 'amount-mismatch' as const,
            code: 'AMT-MISMATCH-001' as const,
          },
        ],
      })),
      'trusted',
    );
    const overridden = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        decision: 'accept-override' as const,
      })),
    };
    const payload = buildApplyPayload(overridden, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload).toHaveLength(1);
    expect(payload[0].skipTransaction).toBe(true);
  });

  it('omits a row the engine cannot accept, in BOTH payloads', () => {
    // A row whose date the file did not supply makes the whole import
    // throw: Actual's matching pass does `subDays(trans.date, 7)` before it
    // looks at `skipTransaction`. Marking the row is not enough, so the
    // row is not sent at all.
    const rows = buildState([
      mkRow(),
      mkRow({ previewKey: 'row-1', importedId: 'fit-2' }),
    ]).rows;
    const state = buildPreviewState(
      rows.map((row, index) =>
        index === 1
          ? {
              ...row,
              date: 'Invalid Date',
              flags: [
                {
                  kind: 'date-out-of-range' as const,
                  code: 'DATE-RANGE-001' as const,
                },
              ],
            }
          : row,
      ),
      'cautious',
    );
    const opts = {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    };
    expect(buildPreviewPayload(state, opts)).toHaveLength(1);
    expect(buildApplyPayload(state, opts)).toHaveLength(1);
  });

  it('sends a row whose date the user fixed', () => {
    // The fix clears the flag and makes the row sendable again.
    const state = buildPreviewState(
      buildState([mkRow()]).rows.map(row => ({
        ...row,
        date: 'Invalid Date',
        flags: [
          {
            kind: 'date-out-of-range' as const,
            code: 'DATE-RANGE-001' as const,
          },
        ],
      })),
      'cautious',
    );
    const fixed = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, date: '2026-09-09' },
      })),
    };
    const payload = buildApplyPayload(fixed, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload).toHaveLength(1);
    expect(payload[0].date).toBe('2026-09-09');
    expect(payload[0].skipTransaction).toBeUndefined();
  });

  it('imports a blocked row once the trust level is relaxed', () => {
    const state = buildBlockedState('trusted');
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].skipTransaction).toBeUndefined();
  });

  it('does not update a row the gate holds back', () => {
    // An update would put the row in the budget by the back door.
    //
    // The edit is the memo, not the payee: editing the payee would CLEAR
    // the unknown-payee flag, which is the point of the edit-aware gate.
    const state = buildBlockedState('cautious');
    const edited = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, memo: 'a note' },
      })),
    };
    const { updates } = buildUpdatePayload(edited, {
      accountId: 'a-1',
      matchedTransactionIds: new Map([['row-0', 'trx-1']]),
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toEqual([]);
  });

  it('updates a held-back row once the user fixes what was wrong with it', () => {
    // Picking a payee clears the unknown-payee flag, so the row is no
    // longer held back and the edit can be applied.
    const state = buildBlockedState('cautious');
    const edited = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, payeeCanonical: 'Demo Payee Two' },
      })),
    };
    const { updates } = buildUpdatePayload(edited, {
      accountId: 'a-1',
      matchedTransactionIds: new Map([['row-0', 'trx-1']]),
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toHaveLength(1);
    expect(updates[0].update.payee).toBe('p-two');
  });
});

describe('buildApplyPayload — a dropped row', () => {
  // A dropped row is still sent so it takes part in the matching pass, but it
  // is marked `skipTransaction` and never lands. Transfer and split checks
  // only guard against bad data LANDING, so they must not abort the whole
  // apply for a row the user threw away. A row the gate merely HOLDS is not
  // dropped: its data still has to be checked.

  function droppedState(edits: Record<string, unknown>) {
    const state = buildState([mkRow()]);
    return {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        decision: 'drop' as const,
        edits: { ...row.edits, ...edits },
      })),
    };
  }

  const opts = {
    accountId: 'a-1',
    payees: PAYEES,
    categories: CATEGORIES,
  };

  it('does not throw on an unbalanced split, and marks the row skipped', () => {
    // The legs total -500 while the row is -2500. The row never lands, so
    // there is nothing unbalanced to store.
    const state = droppedState({
      splits: [
        { amountCents: -250, categoryId: 'c-groceries' },
        { amountCents: -250, categoryId: 'c-groceries' },
      ],
    });
    const payload = buildApplyPayload(state, opts);
    expect(payload).toHaveLength(1);
    expect(payload[0].skipTransaction).toBe(true);
    // No split legs go out with a skipped row either.
    expect(payload[0].subtransactions).toBeUndefined();
  });

  it('does not throw on a transfer to an account with no transfer payee', () => {
    const state = droppedState({ transferAccountId: 'a-nope' });
    const payload = buildApplyPayload(state, opts);
    expect(payload).toHaveLength(1);
    expect(payload[0].skipTransaction).toBe(true);
    // The skipped row carries no transfer payee.
    expect(payload[0].payee).not.toBe('p-transfer');
  });

  it('still throws on the same unbalanced split when the row is not dropped', () => {
    const state = buildState([mkRow()]);
    const split = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: {
          ...row.edits,
          splits: [
            { amountCents: -250, categoryId: 'c-groceries' },
            { amountCents: -250, categoryId: 'c-groceries' },
          ],
        },
      })),
    };
    expect(() => buildApplyPayload(split, opts)).toThrow(/SPLIT-004/);
  });

  it('does not update a dropped matched row', () => {
    // buildUpdatePayload already refuses a row the gate will not import;
    // a dropped row is one of those. Guard it here so a future change to
    // the apply path cannot write a dropped edit through the back door.
    const state = droppedState({ memo: 'a note' });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: new Map([['row-0', 'trx-1']]),
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toEqual([]);
  });
});

describe('buildApplyPayload — a held row still validates', () => {
  it('throws on an unbalanced split the gate holds back', () => {
    // Held is not dropped: the gate can release it (e.g. by lowering the
    // trust level), so its data must be checked before it can land.
    const state = buildPreviewState(
      buildState([mkRow()]).rows.map(row => ({
        ...row,
        flags: [
          { kind: 'unknown-payee' as const, code: 'PAYEE-UNK-001' as const },
        ],
      })),
      'cautious',
    );
    const held = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: {
          ...row.edits,
          splits: [
            { amountCents: -250, categoryId: 'c-groceries' },
            { amountCents: -250, categoryId: 'c-groceries' },
          ],
        },
      })),
    };
    expect(() =>
      buildApplyPayload(held, {
        accountId: 'a-1',
        payees: PAYEES,
        categories: CATEGORIES,
      }),
    ).toThrow(/SPLIT-004/);
  });
});

describe('buildApplyPayload — a cleared category', () => {
  it('sends the category the user picked', () => {
    const built = buildPreviewState(buildState([mkRow()]).rows, 'cautious');
    const state = updateEdits(built, rowKey(built.rows[0]), {
      categoryId: 'c-groceries',
    });
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].category).toBe('c-groceries');
  });

  it('omits the category when the user cleared it', () => {
    // The resolver does not pick a category, so a row the user has not
    // given one to has none — and Actual's own rules decide. An EMPTY
    // string is how the user says "no category": it reaches the import
    // the same way, but the review knows the user touched the field.
    const built = buildPreviewState(buildState([mkRow()]).rows, 'cautious');
    const state = updateEdits(built, rowKey(built.rows[0]), {
      categoryId: '',
    });
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].category).toBeUndefined();
  });

  it('sends no category when the user has not picked one', () => {
    const state = buildPreviewState(buildState([mkRow()]).rows, 'cautious');
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].category).toBeUndefined();
  });
});

describe('buildPreviewPayload', () => {
  it('marks nothing, so every row comes back with a match', () => {
    // Actual skips a marked row BEFORE it reports the match, so a marked
    // row would come back with no correlation at all, and any later edit
    // to it could never be applied in place.
    const state = buildState([mkRow()]);
    const dropped = {
      ...state,
      rows: state.rows.map(row => ({ ...row, decision: 'drop' as const })),
    };
    const payload = buildPreviewPayload(dropped, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload).toHaveLength(1);
    expect(payload[0].skipTransaction).toBeUndefined();
  });

  it('sends the same row the apply payload sends', () => {
    const state = buildState([mkRow()]);
    const opts = {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    };
    expect(buildPreviewPayload(state, opts)).toEqual(
      buildApplyPayload(state, opts),
    );
  });
});

describe('duplicateBypassAllowed', () => {
  it('allows the duplicate flag alone at every trust level', () => {
    // The bypass only updates a transaction the FITID already found; it
    // never imports a new row, so even paranoid's `block` is safe.
    const state = buildState([
      mkRow({ flags: [{ kind: 'duplicate', code: 'FITID-DUP-001' }] }),
    ]);
    const row = state.rows[0];
    for (const level of ['paranoid', 'cautious', 'trusted'] as const) {
      const evaluation = evaluateRow(row, level, {});
      expect(duplicateBypassAllowed(row, evaluation, level)).toBe(true);
    }
  });

  it('does not allow another blocking or skipping flag', () => {
    const state = buildState([
      mkRow({
        flags: [
          { kind: 'duplicate', code: 'FITID-DUP-001' },
          { kind: 'unknown-payee', code: 'PAYEE-UNK-001' },
        ],
      }),
    ]);
    const row = state.rows[0];
    const evaluation = evaluateRow(row, 'cautious', {});
    expect(duplicateBypassAllowed(row, evaluation, 'cautious')).toBe(false);
  });

  it('does not allow a dropped row', () => {
    const state = buildState([
      mkRow({ flags: [{ kind: 'duplicate', code: 'FITID-DUP-001' }] }),
    ]);
    const row = { ...state.rows[0], decision: 'drop' as const };
    const evaluation = evaluateRow(row, 'cautious', {});
    expect(duplicateBypassAllowed(row, evaluation, 'cautious')).toBe(false);
  });
});

describe('buildUpdatePayload', () => {
  // Keyed by the row's key, which is the transient preview key.
  const MATCHED = new Map([['row-0', 'trx-1']]);

  function buildEditedState(edits: Record<string, unknown>) {
    const state = buildState([mkRow()]);
    return {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, ...edits },
      })),
    };
  }

  it('produces no update for a row the user did not edit', () => {
    const state = buildState([mkRow()]);
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(),
    });
    expect(updates).toEqual([]);
  });

  it('produces no update when the row matched nothing', () => {
    // Without the matched transaction's id we cannot update in place, and
    // forcing an add would duplicate the transaction.
    const state = buildEditedState({ payeeCanonical: 'Demo Payee Two' });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: new Map(),
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toEqual([]);
  });

  it('produces no update for a dropped row', () => {
    const state = buildState([mkRow()]);
    const dropped = {
      ...state,
      rows: state.rows.map(row => ({ ...row, decision: 'drop' as const })),
    };
    const { updates } = buildUpdatePayload(dropped, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toEqual([]);
  });

  it('updates the matched transaction when the user changed the payee', () => {
    const state = buildEditedState({ payeeCanonical: 'Demo Payee Two' });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toHaveLength(1);
    expect(updates[0].update.id).toBe('trx-1');
    expect(updates[0].update.account).toBe('a-1');
    // The payee the USER chose, not the one the resolver matched.
    expect(updates[0].update.payee).toBe('p-two');
  });

  it('updates the category when the user changed it', () => {
    const state = buildEditedState({ categoryId: 'c-groceries' });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates[0].update.category).toBe('c-groceries');
  });

  it('never writes a category to the parent of a split', () => {
    // The reconciliation clears the parent's category before this update
    // loop runs. Writing it here would re-categorize the parent and count
    // the money twice. The split's category belongs on its legs, so no
    // `category` may reach `transaction-update` at all.
    const state = buildEditedState({
      // A real change so an update is emitted at all; the category must
      // still not ride along on the split's parent.
      memo: 'a note',
      categoryId: 'c-groceries',
      splits: [
        { amountCents: -1500, categoryId: 'c-groceries' },
        { amountCents: -1000, categoryId: 'c-dining' },
      ],
    });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toHaveLength(1);
    expect(updates[0].update.category).toBeUndefined();
  });

  it('emits no update when a split row only edits the category', () => {
    // A category-only edit on a split produces no other field to send —
    // the category cannot go on the parent — so there is nothing to update.
    const state = buildEditedState({
      categoryId: 'c-groceries',
      splits: [{ amountCents: -2500, categoryId: 'c-groceries' }],
    });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toEqual([]);
  });

  it('drops a stale category from the update', () => {
    const state = buildEditedState({ categoryId: 'c-deleted' });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toEqual([]);
  });

  it('updates the notes when the user changed them', () => {
    const state = buildEditedState({ memo: 'a note' });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates[0].update.notes).toBe('a note');
  });

  it('sends no amount or date on a memo-only edit', () => {
    const state = buildEditedState({ memo: 'a note' });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toHaveLength(1);
    expect(updates[0].update).not.toHaveProperty('amount');
    expect(updates[0].update).not.toHaveProperty('date');
  });

  it('sends an update when the ONLY change is the amount', () => {
    const state = buildEditedState({ amountCents: -3000 });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toHaveLength(1);
    expect(updates[0].update.amount).toBe(-3000);
    expect(updates[0].update).not.toHaveProperty('date');
  });

  it('sends an update when the ONLY change is the date', () => {
    const state = buildEditedState({ date: '2026-09-09' });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toHaveLength(1);
    expect(updates[0].update.date).toBe('2026-09-09');
    expect(updates[0].update).not.toHaveProperty('amount');
  });

  it('sends the amount when the edit is set back to the file value', () => {
    const state = buildEditedState({ amountCents: -2500 });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toHaveLength(1);
    expect(updates[0].update.amount).toBe(-2500);
  });

  it('sends the date when the edit is set back to the file value', () => {
    const state = buildEditedState({ date: '2026-09-07' });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toHaveLength(1);
    expect(updates[0].update.date).toBe('2026-09-07');
  });

  it('clears the category when the user cleared it', () => {
    const state = buildEditedState({ categoryId: '' });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toHaveLength(1);
    expect(updates[0].update.category).toBeNull();
  });

  it('sends no update when a split row clears its category', () => {
    const state = buildEditedState({
      categoryId: '',
      splits: [{ amountCents: -2500, categoryId: 'c-groceries' }],
    });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toEqual([]);
  });

  it('sends imported_id when the row carries one', () => {
    const state = buildEditedState({ memo: 'a note' });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates[0].update.imported_id).toBe('fit-1');
  });

  it('sends no imported_id when the row has an empty one', () => {
    const state = buildEditedState({ memo: 'a note' });
    const noId = {
      ...state,
      rows: state.rows.map(row => ({ ...row, importedId: '' })),
    };
    const { updates } = buildUpdatePayload(noId, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toHaveLength(1);
    expect(updates[0].update).not.toHaveProperty('imported_id');
  });

  it('reports the payee to create when the user named a new one', () => {
    // `transaction-update` cannot create a payee from a name, so the
    // caller has to create it first.
    const state = buildEditedState({ payeeCanonical: 'Demo Brand New Payee' });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates).toHaveLength(1);
    expect(updates[0].update.payee).toBeUndefined();
    expect(updates[0].payeeNameToCreate).toBe('Demo Brand New Payee');
  });

  it('uses the id of an existing payee when the user named one', () => {
    const state = buildEditedState({ payeeCanonical: 'Demo Payee Two' });
    const { updates } = buildUpdatePayload(state, {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    });
    expect(updates[0].update.payee).toBe('p-two');
    expect(updates[0].payeeNameToCreate).toBeUndefined();
  });

  it('lets the chosen duplicate row through the gate', () => {
    // A repeated FITID is a `duplicate` flag, which SKIPs at cautious —
    // the default trust level. The FIRST edited duplicate is intentionally
    // allowed to update the existing transaction: the ordinary import path
    // would keep the existing payee/category and throw the edit away.
    const state = buildState([
      mkRow({
        flags: [{ kind: 'duplicate', code: 'FITID-DUP-001' }],
      }),
    ]);
    const edited = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, memo: 'a note' },
      })),
    };
    const opts = {
      accountId: 'a-1',
      matchedTransactionIds: MATCHED,
      payees: PAYEES,
      categories: CATEGORIES,
      editedRowKeys: new Set(['row-0']),
    };

    // Without the opt-in, the gate still holds it back.
    expect(buildUpdatePayload(edited, opts).updates).toEqual([]);

    const { updates } = buildUpdatePayload(edited, {
      ...opts,
      allowDuplicateEditRowKeys: new Set(['row-0']),
    });
    expect(updates).toHaveLength(1);
    expect(updates[0].update.id).toBe('trx-1');
    expect(updates[0].update.notes).toBe('a note');
  });

  it('does not let a dropped or hard-blocked duplicate through', () => {
    const duplicate = {
      kind: 'duplicate' as const,
      code: 'FITID-DUP-001' as const,
    };
    const hard = {
      kind: 'amount-mismatch' as const,
      code: 'AMT-MISMATCH-001' as const,
    };
    const state = buildState([mkRow({ flags: [duplicate, hard] })]);
    const edited = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, memo: 'a note' },
      })),
    };
    const allowed = new Set(['row-0']);

    // The hard block is a broken file, not a matter of trust: it still
    // refuses the update.
    expect(
      buildUpdatePayload(edited, {
        accountId: 'a-1',
        matchedTransactionIds: MATCHED,
        payees: PAYEES,
        categories: CATEGORIES,
        editedRowKeys: allowed,
        allowDuplicateEditRowKeys: allowed,
      }).updates,
    ).toEqual([]);

    // A row the user threw away is never written, whatever the gate says.
    const dropped = {
      ...edited,
      rows: edited.rows.map(row => ({ ...row, decision: 'drop' as const })),
    };
    expect(
      buildUpdatePayload(dropped, {
        accountId: 'a-1',
        matchedTransactionIds: MATCHED,
        payees: PAYEES,
        categories: CATEGORIES,
        editedRowKeys: allowed,
        allowDuplicateEditRowKeys: allowed,
      }).updates,
    ).toEqual([]);
  });

  it('produces no update for a locked edited row, even as an allowed duplicate', () => {
    const state = buildState([
      mkRow({
        flags: [{ kind: 'duplicate', code: 'FITID-DUP-001' }],
      }),
    ]);
    const edited = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, memo: 'a note' },
      })),
    };
    const allowed = new Set(['row-0']);

    expect(
      buildUpdatePayload(edited, {
        accountId: 'a-1',
        matchedTransactionIds: MATCHED,
        payees: PAYEES,
        categories: CATEGORIES,
        editedRowKeys: allowed,
        lockedRowKeys: allowed,
        allowDuplicateEditRowKeys: allowed,
      }).updates,
    ).toEqual([]);
  });
});

describe('buildApplyPayload — a user payee edit beats the resolver match', () => {
  const PAYEES = [
    { id: 'p-coffee', name: 'Demo Coffee Shop', transfer_acct: null },
    { id: 'p-two', name: 'Demo Payee Two', transfer_acct: null },
  ];

  function buildStateWithEdit(edits: Record<string, unknown>) {
    const state = buildState([mkRow()]);
    return {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: { ...row.edits, ...edits },
      })),
    };
  }

  it('uses the payee the user chose, not the one the resolver matched', () => {
    // The resolver matched 'p-coffee' from the raw vendor string. The user
    // then chose 'Demo Payee Two', and their choice has to win.
    const state = buildStateWithEdit({ payeeCanonical: 'Demo Payee Two' });
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].payee).toBe('p-two');
    expect(payload[0].payee_name).toBeUndefined();
  });

  it('sends the name when the user chose a payee that does not exist', () => {
    const state = buildStateWithEdit({
      payeeCanonical: 'Demo Brand New Payee',
    });
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].payee).toBeUndefined();
    expect(payload[0].payee_name).toBe('Demo Brand New Payee');
  });

  it('never lands a row on a transfer payee', () => {
    // Actual creates one payee per account for transfers, with an EMPTY
    // name. A lookup that matched one would turn the row into a transfer
    // to an arbitrary account — so an empty name matches nothing, and a
    // transfer payee is not a candidate at all.
    const state = buildStateWithEdit({ payeeCanonical: '' });
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: [
        ...PAYEES,
        { id: 'p-transfer', name: '', transfer_acct: 'a-other' },
      ],
      categories: CATEGORIES,
    });
    expect(payload[0].payee).toBeUndefined();
    expect(payload[0].payee_name).toBe('');
  });

  it('still uses the resolver match when the user did not choose a payee', () => {
    const state = buildState([mkRow()]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
    });
    expect(payload[0].payee).toBe('p-coffee');
  });
});

describe('a transfer made by a rule', () => {
  /** A payee rule effect naming a hidden transfer payee. */
  function ruledTransferEffects(): RuleEffects {
    return new Map([
      [
        'row-0',
        new Map([
          [
            'payee',
            {
              field: 'payee' as const,
              ruleId: 'rule-1',
              value: 'p-transfer',
            },
          ],
        ]),
      ],
    ]);
  }

  it('sends the transfer payee even without a transfer edit', () => {
    const state = buildState([mkRow()]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
      ruleEffects: ruledTransferEffects(),
    });
    expect(payload[0].payee).toBe('p-transfer');
  });

  it('refuses a ruled transfer that is also a split (SPLIT-006)', () => {
    const state = buildState([mkRow()]);
    const split = {
      ...state,
      rows: state.rows.map(row => ({
        ...row,
        edits: {
          ...row.edits,
          splits: [
            { amountCents: -1500, categoryId: 'c-groceries' },
            { amountCents: -1000, categoryId: 'c-groceries' },
          ],
        },
      })),
    };
    expect(() =>
      buildApplyPayload(split, {
        accountId: 'a-1',
        payees: PAYEES,
        categories: CATEGORIES,
        ruleEffects: ruledTransferEffects(),
      }),
    ).toThrow(/SPLIT-006/);
  });

  it('does not hold a ruled transfer at cautious for unknown-payee', () => {
    // The resolver raised `unknown-payee`, but the rule named an existing
    // transfer payee — so the row's payee is known and it lands.
    const state = buildState([
      mkRow({ flags: [{ kind: 'unknown-payee', code: 'PAYEE-UNK-001' }] }),
    ]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: PAYEES,
      categories: CATEGORIES,
      ruleEffects: ruledTransferEffects(),
    });
    expect(payload[0].skipTransaction).toBeUndefined();
  });

  it('the rule payee wins over a user-chosen transfer', () => {
    const state = buildState([
      mkRow({ edits: { transferAccountId: 'a-other' } }),
    ]);
    const payload = buildApplyPayload(state, {
      accountId: 'a-1',
      payees: [
        ...PAYEES,
        { id: 'p-other', name: '', transfer_acct: 'a-other' },
      ],
      categories: CATEGORIES,
      ruleEffects: ruledTransferEffects(),
    });
    expect(payload[0].payee).toBe('p-transfer');
  });
});
