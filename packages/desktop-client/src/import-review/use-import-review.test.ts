import { createElement } from 'react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';

import { send } from '@actual-app/core/platform/client/connection';
import type { RuleEntity } from '@actual-app/core/types/models/rule';
import { configureStore } from '@reduxjs/toolkit';
import { act, renderHook, waitFor } from '@testing-library/react';

import { addNotification } from '#notifications/notificationsSlice';

import { identityPrefKey } from './ofx-identity-prefs';
import { VENDOR_MAP_PREF } from './types';
import { useCustomSyncedPref, useIdentityMap } from './use-custom-synced-pref';
import {
  editsEqual,
  readVendorMap,
  toReviewRows,
  useImportReview,
} from './use-import-review';

vi.mock('@actual-app/core/platform/client/connection', () => ({
  send: vi.fn(),
}));

vi.mock('./use-custom-synced-pref', () => ({
  useCustomSyncedPref: vi.fn(),
  useIdentityMap: vi.fn(),
}));

vi.mock('./use-import-session', () => ({
  useImportSession: vi.fn(() => ({
    session: undefined,
    save: vi.fn(() => true),
    clear: vi.fn(),
  })),
}));

/**
 * A store for the review to dispatch into.
 *
 * The rows that land are MARKED, and that mark is a Redux action. The
 * test does not care what the app's store does with it — only that the
 * action was dispatched — so the store is a stub whose reducer ignores
 * everything it is given.
 */
function testStore() {
  const store = configureStore({ reducer: () => ({}) });
  const dispatch = vi.spyOn(store, 'dispatch');
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(Provider, { store, children });
  return { dispatch, wrapper };
}

describe('toReviewRows', () => {
  it('reads the FITID from imported_id', () => {
    const rows = toReviewRows(
      [{ imported_id: 'FITID-1', date: '2026-09-07', amount: -2500 }],
      { accountId: 'a-1' },
    );
    expect(rows[0].importedId).toBe('FITID-1');
  });

  it('leaves importedId undefined when the file has no FITID', () => {
    const rows = toReviewRows([{ date: '2026-09-07', amount: -2500 }], {
      accountId: 'a-1',
    });
    expect(rows[0].importedId).toBeUndefined();
  });

  it('reads the raw vendor string from imported_payee', () => {
    const rows = toReviewRows(
      [{ imported_payee: 'POS PURCHASE 4251', date: '2026-09-07', amount: -1 }],
      { accountId: 'a-1' },
    );
    expect(rows[0].payeeRaw).toBe('POS PURCHASE 4251');
  });

  it('falls back to payee_name when imported_payee is absent', () => {
    const rows = toReviewRows(
      [{ payee_name: 'Demo Vendor', date: '2026-09-07', amount: -1 }],
      { accountId: 'a-1' },
    );
    expect(rows[0].payeeRaw).toBe('Demo Vendor');
  });

  it('uses an empty payee when the file has neither', () => {
    const rows = toReviewRows([{ date: '2026-09-07', amount: -1 }], {
      accountId: 'a-1',
    });
    expect(rows[0].payeeRaw).toBe('');
  });

  it('assigns a unique previewKey to every row', () => {
    const rows = toReviewRows(
      [
        { date: '2026-09-07', amount: -1 },
        { date: '2026-09-07', amount: -2 },
        { date: '2026-09-07', amount: -3 },
      ],
      { accountId: 'a-1' },
    );
    const keys = rows.map(r => r.previewKey);
    expect(new Set(keys).size).toBe(3);
  });

  it('assigns a previewKey even when the FITIDs repeat', () => {
    const rows = toReviewRows(
      [
        { imported_id: 'SAME', date: '2026-09-07', amount: -1 },
        { imported_id: 'SAME', date: '2026-09-07', amount: -2 },
      ],
      { accountId: 'a-1' },
    );
    expect(rows[0].previewKey).not.toBe(rows[1].previewKey);
  });

  it('converts the amount from major units to integer cents', () => {
    // Actual's OFX parser returns the amount in the currency's major units
    // (e.g. -120.50). The import API wants integer cents.
    const rows = toReviewRows([{ date: '2026-09-07', amount: -120.5 }], {
      accountId: 'a-1',
    });
    expect(rows[0].amountCents).toBe(-12050);
  });

  it('rounds a fractional amount to the nearest cent', () => {
    const rows = toReviewRows([{ date: '2026-09-07', amount: 1.005 }], {
      accountId: 'a-1',
    });
    expect(Number.isInteger(rows[0].amountCents)).toBe(true);
  });

  it('keeps a whole amount intact', () => {
    const rows = toReviewRows([{ date: '2026-09-07', amount: -25 }], {
      accountId: 'a-1',
    });
    expect(rows[0].amountCents).toBe(-2500);
  });

  it('falls back to 0 for a non-numeric amount', () => {
    const rows = toReviewRows([{ date: '2026-09-07', amount: 'oops' }], {
      accountId: 'a-1',
    });
    expect(rows[0].amountCents).toBe(0);
  });

  it('flags a row whose amount could not be read', () => {
    const rows = toReviewRows([{ date: '2026-09-07', amount: 'oops' }], {
      accountId: 'a-1',
    });
    expect(rows[0].flags).toEqual([
      expect.objectContaining({ kind: 'amount-mismatch' }),
    ]);
  });

  it('flags a row whose date could not be read', () => {
    // An empty date is rejected by the import with a confusing error, so
    // the row is flagged instead of being sent.
    const rows = toReviewRows([{ date: 'not-a-date', amount: -100 }], {
      accountId: 'a-1',
    });
    expect(rows[0].flags).toEqual([
      expect.objectContaining({ kind: 'date-out-of-range' }),
    ]);
  });

  it('flags a row with no date at all', () => {
    const rows = toReviewRows([{ amount: -100 }], { accountId: 'a-1' });
    expect(rows[0].flags).toEqual([
      expect.objectContaining({ kind: 'date-out-of-range' }),
    ]);
  });

  it('does not flag a well-formed row', () => {
    const rows = toReviewRows(
      [{ date: '2026-09-07', amount: -100, imported_payee: 'Demo Vendor' }],
      { accountId: 'a-1' },
    );
    expect(rows[0].flags).toBeUndefined();
  });

  it('reads the bank memo', () => {
    const rows = toReviewRows(
      [{ date: '2026-09-07', amount: -1, notes: 'a bank note' }],
      { accountId: 'a-1' },
    );
    expect(rows[0].memo).toBe('a bank note');
  });

  it('handles an empty list', () => {
    expect(toReviewRows([], { accountId: 'a-1' })).toEqual([]);
  });
});

describe('readVendorMap', () => {
  it('is undefined for an unset preference', () => {
    expect(readVendorMap(undefined)).toBeUndefined();
  });

  it('is undefined for an empty string', () => {
    expect(readVendorMap('')).toBeUndefined();
  });

  it('parses a well-formed map', () => {
    const raw = JSON.stringify({
      v: 1,
      updatedAt: '2026-09-07T12:00:00.000Z',
      entries: { 'Demo Vendor': 'p-1' },
    });
    expect(readVendorMap(raw)?.entries['Demo Vendor']).toBe('p-1');
  });

  it('is undefined for malformed JSON rather than throwing', () => {
    expect(readVendorMap('{not json')).toBeUndefined();
  });

  it('is undefined for a well-formed JSON that fails validation', () => {
    expect(readVendorMap(JSON.stringify({ v: 99 }))).toBeUndefined();
  });
});

describe('editsEqual', () => {
  it('compares split legs by value, regardless of key order', () => {
    // The same split can reach the hook with its fields spelled in a
    // different order. A shallow JSON compare would call that a change,
    // write a no-op UPDATE and add an undo step that does nothing.
    const legs = [
      { categoryId: 'c-1', amountCents: -1500 },
      { amountCents: -500, categoryId: 'c-2' },
    ];
    const sameLegsDifferentKeyOrder = [
      { amountCents: -1500, categoryId: 'c-1' },
      { categoryId: 'c-2', amountCents: -500 },
    ];
    expect(
      editsEqual({ splits: legs }, { splits: sameLegsDifferentKeyOrder }),
    ).toBe(true);
  });

  it('treats undefined and missing keys alike, but not cleared values', () => {
    expect(editsEqual({ memo: undefined }, {})).toBe(true);
    expect(editsEqual({ memo: '' }, {})).toBe(false);
    expect(editsEqual({}, { memo: 'a note' })).toBe(false);
  });
});

describe('useImportReview', () => {
  const sendMock = vi.mocked(send);
  const prefMock = vi.mocked(useCustomSyncedPref);
  const identityMapMock = vi.mocked(useIdentityMap);

  const PAYEES = [
    { id: 'p-1', name: 'Demo Grocery Store', transfer_acct: null },
    { id: 'p-2', name: 'Demo Vendor', transfer_acct: null },
  ];
  const ACCOUNTS = [
    { id: 'a-1', name: 'Demo Checking', offbudget: 0, closed: 0 },
    { id: 'a-2', name: 'Demo Savings', offbudget: 0, closed: 0 },
  ];
  const CATEGORIES = {
    list: [{ id: 'c-1', name: 'Groceries', hidden: 0, is_income: 0 }],
  };
  /** The budget's rules. Empty: the review starts with none. */
  const RULES: RuleEntity[] = [];
  const PARSED = {
    transactions: [
      {
        imported_id: 'FITID-1',
        date: '2026-09-07',
        amount: -25,
        imported_payee: 'Demo Vendor',
      },
      {
        imported_id: 'FITID-2',
        date: '2026-09-08',
        amount: -10,
        imported_payee: 'Demo Other',
      },
    ],
    errors: [],
  };

  beforeEach(() => {
    sendMock.mockReset();
    prefMock.mockReset();
    prefMock.mockReturnValue([undefined, vi.fn()]);
    identityMapMock.mockReset();
    identityMapMock.mockReturnValue([new Map(), vi.fn(() => ({}))]);
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          // The budget's rules. The review reads them so a rule it
          // creates can be AMENDED rather than added.
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          // The review asks the budget which of its rows are already in
          // it, by FITID. Nothing is in the budget yet.
          return { data: [], dependencies: [] };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          // The apply reports a change, so it counts as having changed
          // something.
          return {
            added: ['trx-1'],
            updated: [],
            errors: [],
            didChange: true,
          };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);
  });

  async function renderReview() {
    const { wrapper, dispatch } = testStore();
    const view = renderHook(
      () =>
        useImportReview({
          accountId: 'a-1',
          filename: '/tmp/demo.ofx',
          onImported: vi.fn(),
        }),
      { wrapper },
    );
    await waitFor(() => expect(view.result.current.status).toBe('reviewing'));
    return { ...view, dispatch };
  }

  it('parses the file into rows', async () => {
    const { result } = await renderReview();
    expect(result.current.state?.rows).toHaveLength(2);
    expect(result.current.summary.total).toBe(2);
  });

  it('sets the trust level directly, keeping the rows and their edits', async () => {
    const { result } = await renderReview();

    act(() => {
      result.current.edit(0, { memo: 'a note' });
    });
    expect(result.current.unsavedWork.hasWork).toBe(true);

    act(() => {
      result.current.setTrustLevel('trusted');
    });

    expect(result.current.trustLevel).toBe('trusted');
    // The gate is re-evaluated on the SAME rows: re-parsing the file would
    // discard the note the user just wrote.
    expect(result.current.state?.trustLevel).toBe('trusted');
    expect(result.current.unsavedWork.hasWork).toBe(true);
    expect(result.current.state?.rows[0].edits.memo).toBe('a note');
  });

  it('shows the rows only once the rules have reported their effects', async () => {
    // The rows and the rule effects belong together: the cells, the
    // status line and the rule picker all answer questions about the
    // same row. A table that appeared before the effects arrived would
    // say "this row has no rules" about a row that has one.
    let releaseQuery: () => void = () => undefined;
    const queryGate = new Promise<void>(resolve => {
      releaseQuery = resolve;
    });
    const base = sendMock.getMockImplementation() as
      | ((...args: unknown[]) => unknown)
      | undefined;
    sendMock.mockImplementation((async (name: string, ...args: unknown[]) => {
      if (name === 'query') await queryGate;
      return base?.(name, ...args);
    }) as never);

    const { wrapper } = testStore();
    const view = renderHook(
      () =>
        useImportReview({
          accountId: 'a-1',
          filename: '/tmp/demo.ofx',
          onImported: vi.fn(),
        }),
      { wrapper },
    );
    await waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith('query', expect.anything()),
    );

    // The budget's answer is still on its way: nothing is on screen that
    // a keypress could ask about.
    expect(view.result.current.state).toBeNull();

    await act(async () => {
      releaseQuery();
    });
    await waitFor(() => expect(view.result.current.status).toBe('reviewing'));
    expect(view.result.current.state?.rows).toHaveLength(2);
    expect(view.result.current.ruleEffects).toBeDefined();
  });

  it('reports no unsaved work for a review the user has not touched', async () => {
    const { result } = await renderReview();
    expect(result.current.unsavedWork).toEqual({
      hasWork: false,
      decided: 0,
      edited: 0,
    });
  });

  it('reports the work a decision makes', async () => {
    const { result } = await renderReview();

    act(() => {
      result.current.decide(0, 'accept');
    });

    expect(result.current.unsavedWork).toEqual({
      hasWork: true,
      decided: 1,
      edited: 0,
    });
  });

  it('reports the work an edit makes', async () => {
    const { result } = await renderReview();

    act(() => {
      result.current.edit(0, { memo: 'a note' });
    });

    expect(result.current.unsavedWork).toEqual({
      hasWork: true,
      decided: 0,
      edited: 1,
    });
  });

  it('reports no work for an edit that leaves the row as it was', async () => {
    // Confirming an empty memo is an action for the EDITOR (it moves the
    // chain on), but it is not work the review has to write. Likewise an
    // edit that sets a field back to the value the row already holds.
    const { result } = await renderReview();

    act(() => {
      result.current.edit(0, { memo: '' });
    });
    expect(result.current.unsavedWork).toEqual({
      hasWork: false,
      decided: 0,
      edited: 0,
    });
    expect(result.current.state?.rows[0].edits).toEqual({});

    act(() => {
      result.current.edit(0, { memo: 'a note' });
    });
    act(() => {
      result.current.edit(0, { memo: 'a note' });
    });
    expect(result.current.unsavedWork).toEqual({
      hasWork: true,
      decided: 0,
      edited: 1,
    });
  });

  it('reports no unsaved work again once the work is undone', async () => {
    const { result } = await renderReview();

    act(() => {
      result.current.decide(0, 'accept');
    });
    expect(result.current.unsavedWork.hasWork).toBe(true);

    act(() => {
      result.current.undo();
    });
    expect(result.current.unsavedWork.hasWork).toBe(false);
  });

  it('writes a rule with the shape upstream understands', async () => {
    const { result } = await renderReview();

    let written: unknown;
    sendMock.mockImplementation((async (name: string, args: unknown) => {
      if (name === 'rule-add') {
        written = args;
        return { id: 'rule-1', ...(args as object) };
      }
      if (name === 'rules-get') return RULES;
      if (name === 'payees-get') return PAYEES;
      if (name === 'accounts-get') return ACCOUNTS;
      if (name === 'get-categories') return CATEGORIES;
      if (name === 'transactions-parse-file') return PARSED;
      if (name === 'transactions-import') {
        return { updatedPreview: [], added: [], updated: [], errors: [] };
      }
      if (name === 'query') return { data: [], dependencies: [] };
      throw new Error(`unexpected send: ${name}`);
    }) as never);

    let outcome = 'failed';
    await act(async () => {
      outcome = await result.current.createRule({
        stage: 'pre',
        conditionsOp: 'and',
        conditions: [
          { op: 'is', field: 'imported_payee', value: 'Demo Vendor' },
        ],
        actions: [{ op: 'set', field: 'payee', value: 'p-1' }],
      });
    });

    expect(outcome).toBe('created');
    expect(written).toEqual({
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [{ op: 'is', field: 'imported_payee', value: 'Demo Vendor' }],
      actions: [{ op: 'set', field: 'payee', value: 'p-1' }],
    });
  });

  it('amends a rule that already says the same thing', async () => {
    // Two rules with the same conditions are a tie, and upstream breaks
    // the tie on the rule id — a random UUID. So a second rule would
    // have an unpredictable winner.
    const existing: RuleEntity = {
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [{ op: 'is', field: 'imported_payee', value: 'Demo Vendor' }],
      actions: [{ op: 'set', field: 'payee', value: 'p-old' }],
    };

    // The mock is set BEFORE the review opens: the review reads the
    // rules when it opens, and the amendment is decided against that
    // copy.
    const methods: string[] = [];
    let written: unknown;
    sendMock.mockImplementation((async (name: string, args: unknown) => {
      methods.push(name);
      if (name === 'rule-update') {
        written = args;
        return args;
      }
      if (name === 'rules-get') return [existing];
      if (name === 'payees-get') return PAYEES;
      if (name === 'accounts-get') return ACCOUNTS;
      if (name === 'get-categories') return CATEGORIES;
      if (name === 'transactions-parse-file') return PARSED;
      if (name === 'transactions-import') {
        return { updatedPreview: [], added: [], updated: [], errors: [] };
      }
      if (name === 'query') return { data: [], dependencies: [] };
      throw new Error(`unexpected send: ${name}`);
    }) as never);

    const { result } = await renderReview();

    await act(async () => {
      await result.current.createRule({
        stage: 'pre',
        conditionsOp: 'and',
        conditions: [
          { op: 'is', field: 'imported_payee', value: 'Demo Vendor' },
        ],
        actions: [{ op: 'set', field: 'payee', value: 'p-new' }],
      });
    });

    expect(methods).toContain('rule-update');
    expect(methods).not.toContain('rule-add');
    expect(written).toEqual({
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [{ op: 'is', field: 'imported_payee', value: 'Demo Vendor' }],
      actions: [{ op: 'set', field: 'payee', value: 'p-new' }],
    });
  });

  it('updates an existing rule in place, keeping its id and refreshing effects', async () => {
    // Widening is an explicit UPDATE, not a create: the rule already has
    // an id and every field but its vendor condition must survive.
    const existing: RuleEntity = {
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [
        { op: 'is', field: 'imported_payee', value: 'Demo Vendor 12345' },
      ],
      actions: [{ op: 'set', field: 'payee', value: 'p-1' }],
    };
    const widened: RuleEntity = {
      ...existing,
      conditions: [
        { op: 'contains', field: 'imported_payee', value: 'Demo Vendor' },
      ],
    };

    const methods: string[] = [];
    let written: unknown;
    let rulesReads = 0;
    sendMock.mockImplementation((async (name: string, args: unknown) => {
      methods.push(name);
      if (name === 'rule-update') {
        written = args;
        return args;
      }
      if (name === 'rules-get') {
        rulesReads++;
        // Read 1: the review opening. Read 2: the stale check, which must
        // see the ORIGINAL rule. Read 3+: the refresh after the write.
        return rulesReads > 2 ? [widened] : [existing];
      }
      if (name === 'payees-get') return PAYEES;
      if (name === 'accounts-get') return ACCOUNTS;
      if (name === 'get-categories') return CATEGORIES;
      if (name === 'transactions-parse-file') return PARSED;
      if (name === 'transactions-import') {
        return {
          updatedPreview: [],
          added: [],
          updated: [],
          errors: [],
          ruledTransactions: [
            {
              _previewKey: 'row-1',
              _appliedRules: [{ id: 'rule-1', fields: ['payee'] }],
              payee: 'p-1',
              date: '2026-09-08',
              amount: -1000,
            },
          ],
        };
      }
      if (name === 'query') return { data: [], dependencies: [] };
      throw new Error(`unexpected send: ${name}`);
    }) as never);

    const { result } = await renderReview();
    methods.length = 0;

    let outcome = 'failed';
    await act(async () => {
      outcome = await result.current.updateRule(widened, existing);
    });

    expect(outcome).toBe('created');
    expect(methods).toContain('rule-update');
    expect(methods).not.toContain('rule-add');
    expect(written).toEqual(widened);
    expect((written as RuleEntity).id).toBe('rule-1');
    // The review checks the rule is still unchanged, writes, then re-reads
    // the budget and asks the engine about the rows again, so the widened
    // rule's effect shows up on the focused row.
    expect(rulesReads).toBeGreaterThan(2);
    // The rows are re-resolved, and that asks the engine about the rules
    // again through the import preview — not through the initial `query`.
    expect(
      methods.filter(name => name === 'transactions-import').length,
    ).toBeGreaterThan(0);
    await waitFor(() => {
      expect(result.current.ruleEffects.get('row-1')?.get('payee')).toEqual({
        field: 'payee',
        ruleId: 'rule-1',
        value: 'p-1',
      });
    });
  });

  it('refuses a widen when the rule in the budget has changed', async () => {
    // Another device (or upstream's editor) changed the rule while the
    // review was open. Widening must not overwrite that change with a
    // stale idea of what the rule said.
    const original: RuleEntity = {
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [
        { op: 'is', field: 'imported_payee', value: 'Demo Vendor 12345' },
      ],
      actions: [{ op: 'set', field: 'payee', value: 'p-1' }],
    };
    const changed: RuleEntity = {
      ...original,
      actions: [{ op: 'set', field: 'payee', value: 'p-2' }],
    };
    const widened: RuleEntity = {
      ...original,
      conditions: [
        { op: 'contains', field: 'imported_payee', value: 'Demo Vendor' },
      ],
    };

    const methods: string[] = [];
    sendMock.mockImplementation((async (name: string, args: unknown) => {
      methods.push(name);
      if (name === 'rule-update') return args;
      if (name === 'rules-get') return [changed];
      if (name === 'payees-get') return PAYEES;
      if (name === 'accounts-get') return ACCOUNTS;
      if (name === 'get-categories') return CATEGORIES;
      if (name === 'transactions-parse-file') return PARSED;
      if (name === 'transactions-import') {
        return { updatedPreview: [], added: [], updated: [], errors: [] };
      }
      if (name === 'query') return { data: [], dependencies: [] };
      throw new Error(`unexpected send: ${name}`);
    }) as never);

    const { result } = await renderReview();
    methods.length = 0;

    let outcome = 'created';
    await act(async () => {
      outcome = await result.current.updateRule(widened, original);
    });

    expect(outcome).toBe('stale-rule');
    expect(methods).not.toContain('rule-update');
    expect(methods).not.toContain('rule-add');
  });

  it('refuses a widen when the rule in the budget changed stage', async () => {
    // The stage is part of the rule's identity: a rule moved from `pre`
    // to `post` is a different rule, even with the same condition/action.
    const original: RuleEntity = {
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [
        { op: 'is', field: 'imported_payee', value: 'Demo Vendor 12345' },
      ],
      actions: [{ op: 'set', field: 'payee', value: 'p-1' }],
    };
    const widened: RuleEntity = {
      ...original,
      conditions: [
        { op: 'contains', field: 'imported_payee', value: 'Demo Vendor' },
      ],
    };

    const methods: string[] = [];
    sendMock.mockImplementation((async (name: string, args: unknown) => {
      methods.push(name);
      if (name === 'rule-update') return args;
      if (name === 'rules-get') return [{ ...original, stage: 'post' }];
      if (name === 'payees-get') return PAYEES;
      if (name === 'accounts-get') return ACCOUNTS;
      if (name === 'get-categories') return CATEGORIES;
      if (name === 'transactions-parse-file') return PARSED;
      if (name === 'transactions-import') {
        return { updatedPreview: [], added: [], updated: [], errors: [] };
      }
      if (name === 'query') return { data: [], dependencies: [] };
      throw new Error(`unexpected send: ${name}`);
    }) as never);

    const { result } = await renderReview();
    methods.length = 0;

    let outcome = 'created';
    await act(async () => {
      outcome = await result.current.updateRule(widened, original);
    });

    expect(outcome).toBe('stale-rule');
    expect(methods).not.toContain('rule-update');
  });

  it('reports a failed read as a failure, not a stale rule', async () => {
    // A rules-get error says nothing about whether the rule changed. The
    // user must hear "could not be created", not "the rule changed".
    const original: RuleEntity = {
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [
        { op: 'is', field: 'imported_payee', value: 'Demo Vendor 12345' },
      ],
      actions: [{ op: 'set', field: 'payee', value: 'p-1' }],
    };
    const widened: RuleEntity = {
      ...original,
      conditions: [
        { op: 'contains', field: 'imported_payee', value: 'Demo Vendor' },
      ],
    };

    const methods: string[] = [];
    let rulesReads = 0;
    sendMock.mockImplementation((async (name: string, args: unknown) => {
      methods.push(name);
      if (name === 'rules-get') {
        rulesReads++;
        // Read 1 is the review opening. The stale check's read fails.
        if (rulesReads > 1) throw new Error('the budget is gone');
        return RULES;
      }
      if (name === 'rule-update') return args;
      if (name === 'payees-get') return PAYEES;
      if (name === 'accounts-get') return ACCOUNTS;
      if (name === 'get-categories') return CATEGORIES;
      if (name === 'transactions-parse-file') return PARSED;
      if (name === 'transactions-import') {
        return { updatedPreview: [], added: [], updated: [], errors: [] };
      }
      if (name === 'query') return { data: [], dependencies: [] };
      throw new Error(`unexpected send: ${name}`);
    }) as never);

    const { result } = await renderReview();
    methods.length = 0;

    let outcome = 'created';
    await act(async () => {
      outcome = await result.current.updateRule(widened, original);
    });

    expect(outcome).toBe('failed');
    expect(methods).not.toContain('rule-update');
  });

  it('does not write a rule that already says the same thing', async () => {
    // A write that changes nothing still takes a step in the undo
    // history and still syncs. So there is no write at all, and the
    // review says the rule was already there.
    const existing: RuleEntity = {
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [{ op: 'is', field: 'imported_payee', value: 'Demo Vendor' }],
      actions: [{ op: 'set', field: 'payee', value: 'p-1' }],
    };

    const methods: string[] = [];
    sendMock.mockImplementation((async (name: string) => {
      methods.push(name);
      if (name === 'rules-get') return [existing];
      if (name === 'payees-get') return PAYEES;
      if (name === 'accounts-get') return ACCOUNTS;
      if (name === 'get-categories') return CATEGORIES;
      if (name === 'transactions-parse-file') return PARSED;
      if (name === 'transactions-import') {
        return { updatedPreview: [], added: [], updated: [], errors: [] };
      }
      if (name === 'query') return { data: [], dependencies: [] };
      throw new Error(`unexpected send: ${name}`);
    }) as never);

    const { result } = await renderReview();

    let outcome = 'created';
    await act(async () => {
      outcome = await result.current.createRule({
        stage: 'pre',
        conditionsOp: 'and',
        conditions: [
          { op: 'is', field: 'imported_payee', value: 'Demo Vendor' },
        ],
        actions: [{ op: 'set', field: 'payee', value: 'p-1' }],
      });
    });

    expect(outcome).toBe('unchanged');
    expect(methods).not.toContain('rule-add');
    expect(methods).not.toContain('rule-update');
  });

  it('says so when the rule could not be written', async () => {
    const { result } = await renderReview();

    sendMock.mockImplementation((async (name: string) => {
      if (name === 'rule-add') {
        return { error: { conditionErrors: ['no-null'] } };
      }
      if (name === 'rules-get') return RULES;
      if (name === 'payees-get') return PAYEES;
      if (name === 'accounts-get') return ACCOUNTS;
      if (name === 'get-categories') return CATEGORIES;
      if (name === 'transactions-parse-file') return PARSED;
      if (name === 'transactions-import') {
        return { updatedPreview: [], added: [], updated: [], errors: [] };
      }
      if (name === 'query') return { data: [], dependencies: [] };
      throw new Error(`unexpected send: ${name}`);
    }) as never);

    let outcome = 'created';
    await act(async () => {
      outcome = await result.current.createRule({
        stage: 'pre',
        conditionsOp: 'and',
        conditions: [
          { op: 'is', field: 'imported_payee', value: 'Demo Vendor' },
        ],
        actions: [{ op: 'set', field: 'payee', value: 'p-1' }],
      });
    });

    expect(outcome).toBe('failed');
    // The hook does not raise the banner for a rule that would not
    // write: the notice carries it, and a banner would sit there for
    // the rest of the review over something the user can fix by
    // pressing the button again.
    expect(result.current.error).toBeNull();
  });

  it('says the rule was made even when the refresh failed', async () => {
    // The rule IS in the budget once the write lands. Everything after
    // that only refreshes the review's copy of the budget, and a
    // failure there does not undo the rule. So the outcome must not be
    // "failed" — that would tell the user nothing was changed, and it
    // would be a lie.
    const { result } = await renderReview();

    sendMock.mockImplementation((async (name: string) => {
      if (name === 'rule-add') return { id: 'rule-1' };
      if (name === 'rules-get') throw new Error('the budget is gone');
      if (name === 'payees-get') return PAYEES;
      if (name === 'accounts-get') return ACCOUNTS;
      if (name === 'get-categories') return CATEGORIES;
      if (name === 'transactions-parse-file') return PARSED;
      if (name === 'transactions-import') {
        return { updatedPreview: [], added: [], updated: [], errors: [] };
      }
      if (name === 'query') return { data: [], dependencies: [] };
      throw new Error(`unexpected send: ${name}`);
    }) as never);

    let outcome = 'failed';
    await act(async () => {
      outcome = await result.current.createRule({
        stage: 'pre',
        conditionsOp: 'and',
        conditions: [
          { op: 'is', field: 'imported_payee', value: 'Demo Vendor' },
        ],
        actions: [{ op: 'set', field: 'payee', value: 'p-1' }],
      });
    });

    expect(outcome).toBe('created-stale');
  });

  it('refuses a second rule write while one is in flight', async () => {
    // Two writes at once would both read the same list of rules, and
    // both would decide to ADD — and two rules with the same
    // conditions are a tie that upstream breaks on the rule id, which
    // is a random UUID.
    const { result } = await renderReview();

    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });

    sendMock.mockImplementation((async (name: string) => {
      if (name === 'rule-add') {
        await gate;
        return { id: 'rule-1' };
      }
      if (name === 'rules-get') return RULES;
      if (name === 'payees-get') return PAYEES;
      if (name === 'accounts-get') return ACCOUNTS;
      if (name === 'get-categories') return CATEGORIES;
      if (name === 'transactions-parse-file') return PARSED;
      if (name === 'transactions-import') {
        return { updatedPreview: [], added: [], updated: [], errors: [] };
      }
      if (name === 'query') return { data: [], dependencies: [] };
      throw new Error(`unexpected send: ${name}`);
    }) as never);

    const rule = {
      stage: 'pre' as const,
      conditionsOp: 'and' as const,
      conditions: [
        {
          op: 'is' as const,
          field: 'imported_payee' as const,
          value: 'Demo Vendor',
        },
      ],
      actions: [{ op: 'set' as const, field: 'payee', value: 'p-1' }],
    };

    let first = 'created';
    let second = 'created';
    await act(async () => {
      const firstWrite = result.current.createRule(rule);
      second = await result.current.createRule(rule);
      release?.();
      first = await firstWrite;
    });

    expect(second).toBe('busy');
    expect(first).toBe('created');
  });

  it('imports every row into the account the review was opened for', async () => {
    const { result } = await renderReview();

    await act(async () => {
      await result.current.apply();
    });

    // Upstream's import takes ONE account per call, and every row of the
    // file goes to that account through the single apply call.
    const applies = sendMock.mock.calls.filter(
      call => call[0] === 'import-review-apply',
    );
    expect(applies).toHaveLength(1);
    expect(applies[0][1]).toEqual(
      expect.objectContaining({
        accountId: 'a-1',
        transactions: expect.any(Array),
      }),
    );
  });

  it('marks the rows that landed, so the budget says what just arrived', async () => {
    const { dispatch, wrapper } = testStore();
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          return { data: [], dependencies: [] };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return {
            added: ['trx-1'],
            updated: ['trx-2'],
            errors: [],
            didChange: true,
          };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const view = renderHook(
      () =>
        useImportReview({
          accountId: 'a-1',
          filename: '/tmp/demo.ofx',
          onImported: vi.fn(),
        }),
      { wrapper },
    );
    await waitFor(() => expect(view.result.current.status).toBe('reviewing'));

    await act(async () => {
      await view.result.current.apply();
    });

    // The mark is a REDUX action, so the transaction list can render the
    // new rows the way it renders upstream's own import.
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'transactions/setNewTransactions',
        payload: {
          newTransactions: ['trx-1'],
          matchedTransactions: ['trx-2'],
        },
      }),
    );
  });

  it('asks the budget about the account the rows go into', async () => {
    await renderReview();

    // The FITID lookup is scoped to the account: a FITID is only unique
    // within one, so a row is matched against the account it is in.
    const queryCalls = sendMock.mock.calls.filter(call => call[0] === 'query');
    const lookup = queryCalls[queryCalls.length - 1];
    expect(lookup?.[1]).toEqual(
      expect.objectContaining({
        filterExpressions: [
          {
            account: { $oneof: ['a-1'] },
            imported_id: { $oneof: ['FITID-1', 'FITID-2'] },
            is_child: false,
          },
        ],
      }),
    );
  });

  it('hands a new payee name to the single apply call for both updates', async () => {
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          // The budget's rules. The review reads them so a rule it
          // creates can be AMENDED rather than added.
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          // Both rows are already in the budget, in the account they are
          // imported into.
          return {
            data: [
              { id: 'txn-1', imported_id: 'FITID-1', account: 'a-1' },
              { id: 'txn-2', imported_id: 'FITID-2', account: 'a-1' },
            ],
            dependencies: [],
          };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return { added: [], updated: [], errors: [], didChange: true };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result } = await renderReview();

    act(() => {
      result.current.edit(0, { payeeCanonical: 'Brand New Payee' });
      result.current.edit(1, { payeeCanonical: 'Brand New Payee' });
    });

    await act(async () => {
      await result.current.apply();
    });

    const applies = sendMock.mock.calls.filter(
      call => call[0] === 'import-review-apply',
    );
    expect(applies).toHaveLength(1);
    const updates = (
      applies[0][1] as { updates: { payeeNameToCreate?: string }[] }
    ).updates;
    expect(updates).toHaveLength(2);
    expect(updates.every(u => u.payeeNameToCreate === 'Brand New Payee')).toBe(
      true,
    );
    // The server creates the payee once, in the same undone call.
    expect(sendMock).not.toHaveBeenCalledWith(
      'payee-create',
      expect.anything(),
    );
  });

  it('writes nothing when a row cannot be imported', async () => {
    const { result } = await renderReview();

    // A transfer to an account with no transfer payee cannot be
    // imported, and the refusal happens while the payload is built.
    act(() => {
      result.current.edit(1, { transferAccountId: 'a-2' });
    });

    await act(async () => {
      await result.current.apply();
    });

    // Nothing was written: the payload is built before anything is sent.
    expect(sendMock).not.toHaveBeenCalledWith(
      'import-review-apply',
      expect.anything(),
    );
  });

  // A review that was put aside: two rows, both pending.
  const SAVED_SESSION = {
    v: 4,
    savedAt: '2026-09-07T12:00:00.000Z',
    ofxIdentities: [],
    accountId: 'a-1',
    filename: '/tmp/demo.ofx',
    trustLevel: 'cautious' as const,
    focusedIndex: 0,
    rows: [
      {
        accountId: 'a-1',
        importedId: 'FITID-1',
        date: '2026-09-07',
        amountCents: -2500,
        payeeRaw: 'Demo Vendor',
        previewKey: 'row-0',
        payeeCanonical: 'Demo Vendor',
        payeeMatchSource: 'existing-prefix' as const,
        matchedPayeeId: 'p-2',
        flags: [],
        decision: 'pending' as const,
        edits: {},
      },
      {
        accountId: 'a-1',
        importedId: 'FITID-2',
        date: '2026-09-08',
        amountCents: -1000,
        payeeRaw: 'Demo Other',
        previewKey: 'row-1',
        payeeCanonical: 'Demo Other',
        payeeMatchSource: 'existing-prefix' as const,
        flags: [],
        decision: 'pending' as const,
        edits: {},
      },
    ],
    editedRowKeys: [],
    vendorChoices: [],
    fingerprint: 'abc123',
  };

  it('puts the cursor on a row of the review it picked up', async () => {
    // The session was saved from a review with more rows than this one
    // has, so its cursor points at a row that is not here.
    //
    // The session is a constant: a new object on every render would
    // re-open the review on every render, and the review would never
    // settle.
    const session = { ...SAVED_SESSION, focusedIndex: 99 };
    const { wrapper } = testStore();
    const view = renderHook(
      () =>
        useImportReview({
          accountId: 'a-1',
          filename: '/tmp/demo.ofx',
          session,
          onImported: vi.fn(),
        }),
      { wrapper },
    );
    await waitFor(() => expect(view.result.current.status).toBe('reviewing'));

    expect(view.result.current.focusedIndex).toBe(1);
  });

  it('resolves the rows again when the vendor map arrives late', async () => {
    // The vendor map is a synced preference, so it can arrive after the
    // review has opened. The rows were resolved without it, and nothing
    // resolved them again — so an entry that arrived late was never
    // used.
    const setPref = vi.fn();
    let mapRaw: string | undefined;
    prefMock.mockImplementation(() => [mapRaw, setPref]);

    const view = await renderReview();

    // Without the map, the row's vendor string is a prefix of a payee
    // the budget has.
    expect(view.result.current.state?.rows[0].matchedPayeeId).toBe('p-2');

    // The map arrives, and it says the vendor string is a different
    // payee.
    mapRaw = JSON.stringify({
      v: 1,
      updatedAt: '2026-09-07T12:00:00.000Z',
      entries: { 'Demo Vendor': 'p-1' },
    });

    await act(async () => {
      view.rerender();
    });

    expect(view.result.current.state?.rows[0].matchedPayeeId).toBe('p-1');
    expect(view.result.current.state?.rows[0].payeeMatchSource).toBe(
      'vendor-map',
    );
  });

  it('keeps the decisions when the vendor map arrives late', async () => {
    // The rows are resolved again, and the user's decisions and edits
    // have to survive it: resolving them again is not a reason to throw
    // the work away.
    const setPref = vi.fn();
    let mapRaw: string | undefined;
    prefMock.mockImplementation(() => [mapRaw, setPref]);

    const view = await renderReview();

    act(() => {
      view.result.current.decide(0, 'accept');
      view.result.current.edit(0, { memo: 'a note from the review' });
    });

    mapRaw = JSON.stringify({
      v: 1,
      updatedAt: '2026-09-07T12:00:00.000Z',
      entries: { 'Demo Vendor': 'p-1' },
    });

    await act(async () => {
      view.rerender();
    });

    expect(view.result.current.state?.rows[0].decision).toBe('accept');
    expect(view.result.current.state?.rows[0].edits.memo).toBe(
      'a note from the review',
    );
    // And the row was resolved again, with the map that arrived.
    expect(view.result.current.state?.rows[0].matchedPayeeId).toBe('p-1');
  });

  it('does not resolve a picked-up review again', async () => {
    // A review that was put aside and picked up again comes back with
    // the rows the user approved, resolved as they were then. Resolving
    // them against the budget as it is now would change what the user
    // agreed to.
    const setPref = vi.fn();
    prefMock.mockImplementation(() => [
      JSON.stringify({
        v: 1,
        updatedAt: '2026-09-07T12:00:00.000Z',
        entries: { 'Demo Vendor': 'p-1' },
      }),
      setPref,
    ]);

    const { wrapper } = testStore();
    const view = renderHook(
      () =>
        useImportReview({
          accountId: 'a-1',
          filename: '/tmp/demo.ofx',
          session: SAVED_SESSION,
          onImported: vi.fn(),
        }),
      { wrapper },
    );
    await waitFor(() => expect(view.result.current.status).toBe('reviewing'));

    // The row still has the payee it was approved with, and the map did
    // not resolve it to a different one.
    expect(view.result.current.state?.rows[0].matchedPayeeId).toBe('p-2');
    expect(view.result.current.state?.rows[0].payeeMatchSource).toBe(
      'existing-prefix',
    );
  });

  it('does not re-resolve a picked-up review when the vendor map arrives late', async () => {
    // A map that arrives after a saved review was picked up must not
    // re-resolve the rows the user already approved.
    let mapRaw: string | undefined;
    prefMock.mockImplementation(() => [mapRaw, vi.fn()]);

    const { wrapper } = testStore();
    const view = renderHook(
      () =>
        useImportReview({
          accountId: 'a-1',
          filename: '/tmp/demo.ofx',
          session: SAVED_SESSION,
          onImported: vi.fn(),
        }),
      { wrapper },
    );
    await waitFor(() => expect(view.result.current.status).toBe('reviewing'));
    const before = view.result.current.state?.rows;
    expect(before?.[0].matchedPayeeId).toBe('p-2');

    mapRaw = JSON.stringify({
      v: 1,
      updatedAt: '2026-09-07T13:00:00.000Z',
      entries: { 'Demo Vendor': 'p-1' },
    });
    await act(async () => {
      view.rerender();
    });

    // The map was noted, but the approved payee and flags did not move.
    expect(view.result.current.state?.rows).toEqual(before);
  });

  it('re-resolves a fresh review after a rule is written', async () => {
    // A fresh review starts from the file, so after a rule write its rows
    // ARE resolved again against the budget as it now stands.
    const { result } = await renderReview();
    expect(result.current.state?.rows[0].matchedPayeeId).toBe('p-2');

    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          // The rule renamed the payee the row used to resolve to.
          return [{ id: 'p-1', name: 'Demo Vendor', transfer_acct: null }];
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'rule-add':
          return { id: 'rule-new' };
        case 'query':
          return { data: [], dependencies: [] };
        case 'transactions-import':
          return {
            updatedPreview: [],
            added: [],
            updated: [],
            errors: [],
          };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    let outcome = 'failed';
    await act(async () => {
      outcome = await result.current.createRule({
        stage: 'pre',
        conditionsOp: 'and',
        conditions: [
          { op: 'is', field: 'imported_payee', value: 'Demo Other' },
        ],
        actions: [{ op: 'set', field: 'payee', value: 'p-1' }],
      });
    });

    expect(outcome).toBe('created');
    // The row moved to the payee that is in the budget NOW.
    expect(result.current.state?.rows[0].matchedPayeeId).toBe('p-1');
  });

  it('does not re-resolve a picked-up review when a rule is written', async () => {
    // A rule write re-reads the payees and refreshes the rule effects. In
    // a resumed review that must not resolve the approved rows again:
    // re-resolution would re-run the vendor map and the file flags, and
    // silently change what the user agreed to.
    const setPref = vi.fn();
    prefMock.mockImplementation(() => [
      JSON.stringify({
        v: 1,
        updatedAt: '2026-09-07T12:00:00.000Z',
        // This map would resolve the row to p-1 if it were re-resolved.
        entries: { 'Demo Vendor': 'p-1' },
      }),
      setPref,
    ]);
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'rule-add':
          return { id: 'rule-new' };
        case 'query':
          return { data: [], dependencies: [] };
        case 'transactions-import':
          return {
            updatedPreview: [],
            added: [],
            updated: [],
            errors: [],
            // The engine says the new rule controls row 1.
            ruledTransactions: [
              {
                _previewKey: 'row-1',
                _appliedRules: [{ id: 'rule-new', fields: ['category'] }],
                category: 'c-1',
                date: '2026-09-08',
                amount: -1000,
              },
            ],
          };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const saved = {
      ...SAVED_SESSION,
      rows: SAVED_SESSION.rows.map((row, index) =>
        index === 0
          ? {
              ...row,
              // A flag that re-raising the file flags would drop.
              flags: [
                { kind: 'duplicate' as const, code: 'FITID-DUP-001' as const },
              ],
            }
          : row,
      ),
    };
    const { wrapper } = testStore();
    const view = renderHook(
      () =>
        useImportReview({
          accountId: 'a-1',
          filename: '/tmp/demo.ofx',
          session: saved,
          onImported: vi.fn(),
        }),
      { wrapper },
    );
    await waitFor(() => expect(view.result.current.status).toBe('reviewing'));
    const before = view.result.current.state?.rows;
    expect(before?.[0].matchedPayeeId).toBe('p-2');

    sendMock.mockClear();
    let outcome = 'failed';
    await act(async () => {
      outcome = await view.result.current.createRule({
        stage: 'pre',
        conditionsOp: 'and',
        conditions: [
          { op: 'is', field: 'imported_payee', value: 'Demo Other' },
        ],
        actions: [{ op: 'set', field: 'payee', value: 'p-1' }],
      });
    });

    expect(outcome).toBe('created');
    // The approved payee and flags are exactly as they were on resume.
    expect(view.result.current.state?.rows).toEqual(before);
    // The rule still asked the engine what it does to every row.
    const previews = sendMock.mock.calls.filter(
      call => call[0] === 'transactions-import' && call[1]?.isPreview === true,
    );
    expect(previews).toHaveLength(1);
    // And the refresh landed: row 1 carries the new rule's effect, while
    // the approved row 0 was left completely alone.
    await waitFor(() =>
      expect(
        view.result.current.ruleEffects.get('row-1')?.get('category')?.value,
      ).toBe('c-1'),
    );
    expect(view.result.current.ruleEffects.has('row-0')).toBe(false);
  });

  it('undoes a bulk accept in ONE step', async () => {
    // A bulk action is one change, so it is one undo — not one undo per
    // row.
    const { result } = await renderReview();

    act(() => {
      result.current.decideAll('accept');
    });
    expect(result.current.summary.accepted).toBe(2);

    act(() => {
      result.current.undo();
    });
    expect(result.current.summary.accepted).toBe(0);
    expect(result.current.summary.pending).toBe(2);
  });

  it('updates a row that is already in the budget, in place', async () => {
    // The budget already holds the first row's FITID.
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          // The budget's rules. The review reads them so a rule it
          // creates can be AMENDED rather than added.
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          // The account is part of the answer: a FITID is only unique
          // within an account.
          return {
            data: [{ id: 'txn-1', imported_id: 'FITID-1', account: 'a-1' }],
            dependencies: [],
          };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return { added: [], updated: [], errors: [], didChange: true };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result } = await renderReview();

    act(() => {
      result.current.edit(0, { memo: 'a note from the review' });
    });

    await act(async () => {
      await result.current.apply();
    });

    expect(result.current.error).toBeNull();
    expect(sendMock).toHaveBeenCalledWith(
      'import-review-apply',
      expect.objectContaining({
        updates: expect.arrayContaining([
          {
            update: expect.objectContaining({
              id: 'txn-1',
              notes: 'a note from the review',
            }),
          },
        ]),
      }),
    );
  });

  it('reports a reconciled match as locked', async () => {
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          return {
            data: [
              {
                id: 'txn-1',
                imported_id: 'FITID-1',
                account: 'a-1',
                reconciled: true,
              },
            ],
            dependencies: [],
          };
        case 'transactions-import':
          return {
            updatedPreview: [],
            added: [],
            updated: [],
            errors: [],
          };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result } = await renderReview();
    expect(result.current.isLocked('row-0')).toBe(true);
    expect(result.current.isLocked('row-1')).toBe(false);
    // A locked row is not held or flagged by the gate.
    expect(result.current.evaluations.get('row-0')?.held).toBe(false);
    expect(result.current.evaluations.get('row-0')?.flags).toEqual([]);
  });

  it('sends no update or split write for an edited locked row', async () => {
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          return {
            data: [
              {
                id: 'txn-1',
                imported_id: 'FITID-1',
                account: 'a-1',
                reconciled: true,
              },
            ],
            dependencies: [],
          };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return { added: [], updated: [], errors: [], didChange: true };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result } = await renderReview();
    act(() => {
      result.current.edit(0, {
        memo: 'a note on a reconciled row',
        splits: [
          { amountCents: -1500, categoryId: 'c-1' },
          { amountCents: -1000, categoryId: 'c-1' },
        ],
      });
    });

    await act(async () => {
      await result.current.apply();
    });

    const applyCall = sendMock.mock.calls.find(
      call => call[0] === 'import-review-apply',
    );
    expect(applyCall).toBeDefined();
    expect(applyCall?.[1]).toEqual(
      expect.objectContaining({ updates: [], splits: [] }),
    );
    const payload = (
      applyCall?.[1] as { transactions: Record<string, unknown>[] }
    ).transactions;
    expect(payload).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          imported_id: 'FITID-1',
          notes: 'a note on a reconciled row',
        }),
      ]),
    );
    expect(payload[0]).not.toHaveProperty('forceAddTransaction');
  });

  it('does not warn about an edited duplicated FITID that is locked', async () => {
    const duplicateParsed = {
      transactions: [
        {
          imported_id: 'SAME',
          date: '2026-09-07',
          amount: -25,
          imported_payee: 'Demo Vendor',
        },
        {
          imported_id: 'SAME',
          date: '2026-09-07',
          amount: -30,
          imported_payee: 'Demo Other',
        },
      ],
      errors: [],
    };
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return duplicateParsed;
        case 'query':
          return {
            data: [
              {
                id: 'txn-1',
                imported_id: 'SAME',
                account: 'a-1',
                reconciled: true,
              },
            ],
            dependencies: [],
          };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return { added: [], updated: [], errors: [], didChange: true };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result, dispatch } = await renderReview();
    expect(result.current.isLocked('row-0')).toBe(true);
    expect(result.current.isLocked('row-1')).toBe(true);
    act(() => {
      result.current.edit(0, { memo: 'locked one' });
      result.current.edit(1, { memo: 'locked two' });
    });

    await act(async () => {
      await result.current.apply();
    });

    expect(sendMock).toHaveBeenCalledWith(
      'import-review-apply',
      expect.objectContaining({ updates: [], splits: [] }),
    );
    expect(dispatch).not.toHaveBeenCalledWith(
      addNotification({
        notification: { type: 'warning', message: expect.any(String) },
      }),
    );
  });

  it('applies only the FIRST edited row of a duplicated FITID and warns about the rest', async () => {
    // Both rows carry the same FITID as a transaction already in the
    // budget. Neither is matched at parse time (an ambiguous FITID is left
    // to the ordinary import, where the edits would be silently lost).
    // On apply, the first edited row may update the transaction directly;
    // the second keeps the ordinary path and is reported afterwards.
    const duplicateParsed = {
      transactions: [
        {
          imported_id: 'SAME',
          date: '2026-09-07',
          amount: -25,
          imported_payee: 'Demo Vendor',
        },
        {
          imported_id: 'SAME',
          date: '2026-09-07',
          amount: -30,
          imported_payee: 'Demo Other',
        },
      ],
      errors: [],
    };
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return duplicateParsed;
        case 'query':
          return {
            data: [{ id: 'txn-1', imported_id: 'SAME', account: 'a-1' }],
            dependencies: [],
          };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return {
            added: ['trx-new'],
            updated: [],
            errors: [],
            didChange: true,
          };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result, dispatch } = await renderReview();
    // An ambiguous FITID is not matched at review time.
    expect(result.current.isAlreadyImported('row-0')).toBe(false);

    act(() => {
      result.current.edit(0, { memo: 'the edit that lands' });
      result.current.edit(1, { memo: 'the edit that is lost' });
    });

    let applied: boolean | undefined;
    await act(async () => {
      applied = await result.current.apply();
    });

    expect(applied).toBe(true);
    // Only the first edited row became a direct UPDATE. The second stayed
    // on the import path (skipped by the gate), so its edit could not land.
    const applies = sendMock.mock.calls.filter(
      call => call[0] === 'import-review-apply',
    );
    expect(applies).toHaveLength(1);
    const updates = (applies[0][1] as { updates: { update: unknown }[] })
      .updates;
    expect(updates).toHaveLength(1);
    expect(updates[0].update).toEqual(
      expect.objectContaining({
        id: 'txn-1',
        notes: 'the edit that lands',
      }),
    );
    // The review page navigates away on success, so the warning goes out
    // as an app notification that survives the navigation.
    expect(dispatch).toHaveBeenCalledWith(
      addNotification({
        notification: {
          type: 'warning',
          message:
            'One edited row shares a transaction id with another row and was not applied',
        },
      }),
    );
  });

  it('chooses no duplicate when every edited row is held, so nothing is written', async () => {
    // The duplicate bypass is narrow: it lets the duplicate flag through
    // and nothing else. An unknown payee is a hard block at cautious, so
    // neither row is eligible, no duplicate is chosen at all, and neither
    // the reconciliation path nor the direct-update path may write.
    const duplicateParsed = {
      transactions: [
        {
          imported_id: 'SAME',
          date: '2026-09-07',
          amount: -25,
          imported_payee: '',
        },
        {
          imported_id: 'SAME',
          date: '2026-09-07',
          amount: -30,
          imported_payee: '',
        },
      ],
      errors: [],
    };
    sendMock.mockImplementation((async (name: string, payload?: unknown) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return duplicateParsed;
        case 'query': {
          const opts = (payload as { tableOptions?: { splits?: string } })
            .tableOptions;
          if (opts?.splits === 'grouped') {
            return {
              data: [
                {
                  id: 'txn-1',
                  account: 'a-1',
                  date: '2026-09-07',
                  amount: -2500,
                  payee: 'p-2',
                  is_parent: true,
                  imported_id: 'SAME',
                  subtransactions: [],
                },
              ],
              dependencies: [],
            };
          }
          return {
            data: [{ id: 'txn-1', imported_id: 'SAME', account: 'a-1' }],
            dependencies: [],
          };
        }
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return { added: [], updated: [], errors: [], didChange: false };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result } = await renderReview();
    expect(
      result.current.evaluations
        .get('row-0')
        ?.flags.some(flag => flag.kind === 'unknown-payee'),
    ).toBe(true);

    act(() => {
      result.current.edit(0, {
        splits: [
          { amountCents: -1500, categoryId: 'c-1' },
          { amountCents: -1000, categoryId: 'c-1' },
        ],
      });
      result.current.edit(1, { memo: 'another edit' });
    });

    let applied: boolean | undefined;
    await act(async () => {
      applied = await result.current.apply();
    });

    expect(applied).toBe(false);
    // Neither path wrote the held row: no split reconciliation and no
    // direct transaction update.
    expect(sendMock).toHaveBeenCalledWith(
      'import-review-apply',
      expect.objectContaining({ updates: [], splits: [] }),
    );
  });

  it('applies a later edited duplicate when the first one was dropped', async () => {
    const duplicateParsed = {
      transactions: [
        {
          imported_id: 'SAME',
          date: '2026-09-07',
          amount: -25,
          imported_payee: 'Demo Vendor',
        },
        {
          imported_id: 'SAME',
          date: '2026-09-07',
          amount: -30,
          imported_payee: 'Demo Other',
        },
      ],
      errors: [],
    };
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return duplicateParsed;
        case 'query':
          return {
            data: [{ id: 'txn-1', imported_id: 'SAME', account: 'a-1' }],
            dependencies: [],
          };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return {
            added: ['trx-new'],
            updated: [],
            errors: [],
            didChange: true,
          };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result, dispatch } = await renderReview();
    act(() => {
      result.current.edit(0, { memo: 'a dropped edit' });
      result.current.decide(0, 'drop');
      result.current.edit(1, { memo: 'the edit that lands' });
    });

    await act(async () => {
      await result.current.apply();
    });

    const applies = sendMock.mock.calls.filter(
      call => call[0] === 'import-review-apply',
    );
    expect(applies).toHaveLength(1);
    const updates = (applies[0][1] as { updates: { update: unknown }[] })
      .updates;
    expect(updates).toHaveLength(1);
    expect(updates[0].update).toEqual(
      expect.objectContaining({ id: 'txn-1', notes: 'the edit that lands' }),
    );
    // The dropped row has no edit to lose, so it is not warned about.
    expect(dispatch).not.toHaveBeenCalledWith(
      addNotification({
        notification: { type: 'warning', message: expect.any(String) },
      }),
    );
  });

  it('warns about a held first row even when a later duplicate was applied', async () => {
    const duplicateParsed = {
      transactions: [
        {
          imported_id: 'SAME',
          date: '2026-09-07',
          amount: -25,
          // No vendor string: `unknown-payee` blocks this row at cautious.
          imported_payee: '',
        },
        {
          imported_id: 'SAME',
          date: '2026-09-07',
          amount: -30,
          imported_payee: 'Demo Vendor',
        },
      ],
      errors: [],
    };
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return duplicateParsed;
        case 'query':
          return {
            data: [{ id: 'txn-1', imported_id: 'SAME', account: 'a-1' }],
            dependencies: [],
          };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return {
            added: ['trx-new'],
            updated: [],
            errors: [],
            didChange: true,
          };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result, dispatch } = await renderReview();
    act(() => {
      result.current.edit(0, { memo: 'held edit' });
      result.current.edit(1, { memo: 'applied edit' });
    });

    await act(async () => {
      await result.current.apply();
    });

    const applies = sendMock.mock.calls.filter(
      call => call[0] === 'import-review-apply',
    );
    expect(applies).toHaveLength(1);
    const updates = (applies[0][1] as { updates: { update: unknown }[] })
      .updates;
    expect(updates).toHaveLength(1);
    expect(updates[0].update).toEqual(
      expect.objectContaining({ id: 'txn-1', notes: 'applied edit' }),
    );
    expect(dispatch).toHaveBeenCalledWith(
      addNotification({
        notification: {
          type: 'warning',
          message:
            'One edited row shares a transaction id with another row and was not applied',
        },
      }),
    );
  });

  it('sends no warning notification when no edited row was skipped', async () => {
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          return {
            data: [{ id: 'txn-1', imported_id: 'FITID-1', account: 'a-1' }],
            dependencies: [],
          };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return {
            added: ['trx-new'],
            updated: [],
            errors: [],
            didChange: true,
          };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result, dispatch } = await renderReview();
    act(() => {
      result.current.edit(0, { memo: 'a note' });
    });
    await act(async () => {
      await result.current.apply();
    });
    expect(dispatch).not.toHaveBeenCalledWith(
      addNotification({
        notification: { type: 'warning', message: expect.any(String) },
      }),
    );
  });

  it('does not update an already-imported row for a no-op memo edit', async () => {
    // Confirming an empty memo moves the editor on, but the row is
    // already in the budget: writing an UPDATE for it would be a no-op
    // write that claims the user changed something.
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          return {
            data: [{ id: 'txn-1', imported_id: 'FITID-1', account: 'a-1' }],
            dependencies: [],
          };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return { added: [], updated: [], errors: [], didChange: false };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result } = await renderReview();

    act(() => {
      result.current.edit(0, { memo: '' });
    });
    expect(result.current.unsavedWork.edited).toBe(0);

    let applied: boolean | undefined;
    await act(async () => {
      applied = await result.current.apply();
    });

    // With nothing to change, the review says so rather than writing a
    // no-op UPDATE to a transaction that is already in the budget.
    expect(applied).toBe(false);
    expect(sendMock).toHaveBeenCalledWith(
      'import-review-apply',
      expect.objectContaining({ updates: [] }),
    );
  });

  it('updates the payee of a row that is already in the budget', async () => {
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          // The budget's rules. The review reads them so a rule it
          // creates can be AMENDED rather than added.
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          // The account is part of the answer: a FITID is only unique
          // within an account.
          return {
            data: [{ id: 'txn-1', imported_id: 'FITID-1', account: 'a-1' }],
            dependencies: [],
          };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return { added: [], updated: [], errors: [], didChange: true };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result } = await renderReview();

    act(() => {
      result.current.edit(
        0,
        { payeeCanonical: 'Demo Grocery Store' },
        { chosenPayeeId: 'p-1' },
      );
    });

    await act(async () => {
      await result.current.apply();
    });

    expect(result.current.error).toBeNull();
    expect(sendMock).toHaveBeenCalledWith(
      'import-review-apply',
      expect.objectContaining({
        updates: expect.arrayContaining([
          {
            update: expect.objectContaining({
              id: 'txn-1',
              payee: 'p-1',
            }),
          },
        ]),
      }),
    );
  });

  it('reconciles the legs of a split that is already in the budget', async () => {
    // The row is already in the budget and the user split it. The import
    // cannot do this on its own — its update path writes columns and
    // never touches the legs — so the review rewrites them.
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          // The budget's rules. The review reads them so a rule it
          // creates can be AMENDED rather than added.
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          // The legs come back GROUPED under their parent, which is how
          // the budget is asked for them: without that option the query
          // leaves the split parents out entirely.
          return {
            data: [
              {
                id: 'txn-1',
                account: 'a-1',
                date: '2026-09-07',
                amount: -2500,
                payee: 'p-2',
                is_parent: true,
                imported_id: 'FITID-1',
                subtransactions: [
                  {
                    id: 'child-1',
                    account: 'a-1',
                    date: '2026-09-07',
                    amount: -2500,
                    category: 'c-1',
                    is_child: true,
                    parent_id: 'txn-1',
                    sort_order: -1,
                  },
                ],
              },
            ],
            dependencies: [],
          };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return { added: [], updated: [], errors: [], didChange: true };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result } = await renderReview();

    act(() => {
      result.current.edit(0, {
        // Two legs that add up to the row's -2500: the sum guard now
        // refuses a one-leg split before it reaches reconciliation.
        splits: [
          { amountCents: -1500, categoryId: 'c-1' },
          { amountCents: -1000, categoryId: 'c-1' },
        ],
      });
    });

    await act(async () => {
      await result.current.apply();
    });

    // The legs travel as a split of the matched transaction in the single
    // apply call, and the row is NOT sent to the import: the import's update
    // path cannot touch the legs.
    const applyCall = sendMock.mock.calls.find(
      call => call[0] === 'import-review-apply',
    );
    expect(applyCall).toBeDefined();
    const args = applyCall?.[1] as {
      splits: unknown[];
      transactions: Record<string, unknown>[];
    };
    expect(args.splits).toEqual([
      {
        parentId: 'txn-1',
        legs: [
          { amountCents: -1500, categoryId: 'c-1' },
          { amountCents: -1000, categoryId: 'c-1' },
        ],
        targetCents: -2500,
        isTransfer: false,
        date: undefined,
        importedId: 'FITID-1',
      },
    ]);
    expect(args.transactions.some(t => t.imported_id === 'FITID-1')).toBe(
      false,
    );
  });

  it('sends an edited date with the legs and parent of a matched split', async () => {
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          return {
            data: [
              {
                id: 'txn-1',
                account: 'a-1',
                date: '2026-09-07',
                amount: -2500,
                payee: 'p-2',
                is_parent: true,
                imported_id: 'FITID-1',
                subtransactions: [
                  {
                    id: 'child-1',
                    account: 'a-1',
                    date: '2026-09-07',
                    amount: -2500,
                    category: 'c-1',
                    is_child: true,
                    parent_id: 'txn-1',
                    sort_order: -1,
                  },
                ],
              },
            ],
            dependencies: [],
          };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return { added: [], updated: [], errors: [], didChange: true };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result } = await renderReview();
    act(() => {
      result.current.edit(0, {
        date: '2026-09-09',
        splits: [
          { amountCents: -1500, categoryId: 'c-1' },
          { amountCents: -1000, categoryId: 'c-1' },
        ],
      });
    });

    await act(async () => {
      await result.current.apply();
    });

    const applyCall = sendMock.mock.calls.find(
      call => call[0] === 'import-review-apply',
    );
    const args = applyCall?.[1] as { splits: unknown[] };
    expect(args.splits).toEqual([
      expect.objectContaining({
        parentId: 'txn-1',
        date: '2026-09-09',
        importedId: 'FITID-1',
        legs: [
          { amountCents: -1500, categoryId: 'c-1' },
          { amountCents: -1000, categoryId: 'c-1' },
        ],
      }),
    ]);
  });

  it('shows a matched split as display context, not an edit', async () => {
    // A row that matched a split already in the budget carries its legs as
    // context so pressing `s` shows the real allocation. It must NOT become
    // an edit: an untouched row stays unedited and is not rewritten.
    sendMock.mockImplementation((async (name: string, payload?: unknown) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query': {
          const opts = (payload as { tableOptions?: { splits?: string } })
            .tableOptions;
          if (opts?.splits === 'grouped') {
            return {
              data: [
                {
                  id: 'txn-1',
                  account: 'a-1',
                  date: '2026-09-07',
                  amount: -2500,
                  payee: 'p-2',
                  is_parent: true,
                  imported_id: 'FITID-1',
                  subtransactions: [
                    {
                      id: 'child-1',
                      account: 'a-1',
                      date: '2026-09-07',
                      amount: -1500,
                      category: 'c-1',
                      is_child: true,
                      parent_id: 'txn-1',
                      sort_order: -1,
                    },
                    {
                      id: 'child-2',
                      account: 'a-1',
                      date: '2026-09-07',
                      amount: -1000,
                      category: 'c-1',
                      is_child: true,
                      parent_id: 'txn-1',
                      sort_order: -2,
                    },
                  ],
                },
              ],
              dependencies: [],
            };
          }
          // The FITID match for the first row.
          return {
            data: [{ id: 'txn-1', imported_id: 'FITID-1', account: 'a-1' }],
            dependencies: [],
          };
        }
        case 'transactions-import':
          return {
            updatedPreview: [],
            added: [],
            updated: [],
            errors: [],
          };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result } = await renderReview();
    const row = result.current.state?.rows[0];
    expect(row?.existingSplitLegs).toEqual([
      { amountCents: -1500, categoryId: 'c-1' },
      { amountCents: -1000, categoryId: 'c-1' },
    ]);
    // Still not user work: the legs are context, not edits.
    expect(row?.edits.splits).toBeUndefined();
    expect(result.current.unsavedWork.hasWork).toBe(false);
  });

  it('refuses an unbalanced split on a matched row without writing it', async () => {
    // The split guard must run on the reconciliation path too: otherwise
    // the legs' sum silently rewrites the matched parent's amount. The
    // user's split stays in the review so they can fix it and retry.
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          return {
            data: [
              {
                id: 'txn-1',
                account: 'a-1',
                date: '2026-09-07',
                amount: -2500,
                payee: 'p-2',
                is_parent: true,
                imported_id: 'FITID-1',
                subtransactions: [],
              },
            ],
            dependencies: [],
          };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result } = await renderReview();
    act(() => {
      result.current.edit(0, {
        splits: [
          { amountCents: -1500, categoryId: 'c-1' },
          { amountCents: -500, categoryId: 'c-2' },
        ],
      });
    });

    let applied: boolean | undefined;
    await act(async () => {
      applied = await result.current.apply();
    });

    expect(applied).toBe(false);
    expect(result.current.error).toContain('The legs do not add up');
    // No budget write happened: the split is still in the review.
    expect(sendMock).not.toHaveBeenCalledWith(
      'import-review-apply',
      expect.anything(),
    );
    expect(result.current.state?.rows[0].edits.splits).toEqual([
      { amountCents: -1500, categoryId: 'c-1' },
      { amountCents: -500, categoryId: 'c-2' },
    ]);
  });

  it('undoes an edit', async () => {
    const { result } = await renderReview();

    act(() => {
      result.current.edit(0, { payeeCanonical: 'Demo Grocery Store' });
    });
    expect(result.current.state?.rows[0].edits.payeeCanonical).toBe(
      'Demo Grocery Store',
    );

    act(() => {
      result.current.undo();
    });
    expect(result.current.state?.rows[0].edits.payeeCanonical).toBeUndefined();
  });

  it('does not add an undo step for an edit that changes nothing', async () => {
    // A no-op commit (confirming an empty memo) is an action for the
    // editor, but it must not leave an undo step that appears to do
    // nothing when the user presses undo.
    const { result } = await renderReview();

    act(() => {
      result.current.edit(0, { payeeCanonical: 'Demo Grocery Store' });
    });
    act(() => {
      result.current.edit(0, { payeeCanonical: 'Demo Grocery Store' });
    });
    act(() => {
      result.current.edit(0, { memo: '' });
    });

    act(() => {
      result.current.undo();
    });
    // The one undo takes back the REAL edit, not the last no-op.
    expect(result.current.state?.rows[0].edits.payeeCanonical).toBeUndefined();
    expect(result.current.unsavedWork.hasWork).toBe(false);
  });

  it('undoes a decision', async () => {
    const { result } = await renderReview();

    act(() => {
      result.current.decide(0, 'accept');
    });
    expect(result.current.state?.rows[0].decision).toBe('accept');

    act(() => {
      result.current.undo();
    });
    expect(result.current.state?.rows[0].decision).toBe('pending');
  });

  it('undo puts the cursor back on the row it undid', async () => {
    const { result } = await renderReview();

    // Accepting the first row moves the cursor on to the second one —
    // so the undo has to bring it back, or the row the user undid is off
    // screen.
    act(() => {
      result.current.decide(0, 'accept');
      result.current.moveFocus(1);
    });
    expect(result.current.focusedIndex).toBe(1);

    act(() => {
      result.current.undo();
    });

    expect(result.current.state?.rows[0].decision).toBe('pending');
    expect(result.current.focusedIndex).toBe(0);
  });

  it('one undo takes back a chain-terminal accept but keeps the edits', async () => {
    const { result } = await renderReview();

    // The edit chain commits its last field, accepts the row, then moves
    // on. Each call snapshots, so one undo must take back only the accept:
    // the field the user just fixed has to survive, and the cursor has to
    // return to that row rather than the one the chain left it on.
    act(() => {
      result.current.edit(0, { payeeCanonical: 'Kroger' });
      result.current.decide(0, 'accept');
      result.current.moveFocus(1);
    });
    expect(result.current.state?.rows[0].decision).toBe('accept');
    expect(result.current.focusedIndex).toBe(1);

    act(() => {
      result.current.undo();
    });

    expect(result.current.state?.rows[0].decision).toBe('pending');
    expect(result.current.state?.rows[0].edits.payeeCanonical).toBe('Kroger');
    expect(result.current.focusedIndex).toBe(0);
  });

  it('keeps the cursor on a row', async () => {
    const { result } = await renderReview();

    // There are two rows, so the cursor cannot go past the second one.
    act(() => {
      result.current.moveFocus(5);
    });
    expect(result.current.focusedIndex).toBe(1);

    // And it can still move up from there — a cursor that had walked
    // past the end would come back to the end instead of to the row
    // above it.
    act(() => {
      result.current.moveFocus(-1);
    });
    expect(result.current.focusedIndex).toBe(0);

    // And it cannot go before the first one.
    act(() => {
      result.current.moveFocus(-5);
    });
    expect(result.current.focusedIndex).toBe(0);
  });

  it('can move up from the last row', async () => {
    const { result } = await renderReview();

    // The cursor is on the last row and the user moves down: nothing
    // happens, because there is nothing below. But the cursor must not
    // have walked PAST the last row either — otherwise moving up would
    // bring it back to the last row instead of to the one above it, and
    // the key would look broken.
    act(() => {
      result.current.focus(1);
      result.current.moveFocus(1);
    });
    expect(result.current.focusedIndex).toBe(1);

    act(() => {
      result.current.moveFocus(-1);
    });
    expect(result.current.focusedIndex).toBe(0);
  });

  it('does not write the vendor map while the review is open', async () => {
    // Writing the preference re-parses the file, which would throw away
    // the very decisions that produced the entry.
    const setPref = vi.fn();
    prefMock.mockReturnValue([undefined, setPref]);

    const { result } = await renderReview();
    act(() => {
      result.current.edit(
        0,
        { payeeCanonical: 'Demo Grocery Store' },
        { chosenPayeeId: 'p-1' },
      );
    });

    expect(setPref).not.toHaveBeenCalled();
  });

  it('reads the rules again when they are asked for', async () => {
    // The rules can change while the review is open — the user edits one
    // in upstream's own editor. The review's copy of the rules has to
    // follow, because the next rule the review writes is an AMENDMENT of
    // the rule with the same conditions, and the amendment is built from
    // the copy the review holds. A stale copy would amend the OLD rule:
    // the user's edit to it would be undone, silently.
    const { result } = await renderReview();

    const EDITED: RuleEntity = {
      ...RULES[0],
      actions: [{ op: 'set', field: 'notes', value: 'edited by the user' }],
    };
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'rules-get':
          return [EDITED];
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'get-categories':
          return CATEGORIES;
        case 'query':
          return { data: [], dependencies: [] };
        case 'transactions-import':
          return {
            updatedPreview: [],
            added: [],
            updated: [],
            errors: [],
            ruledTransactions: [],
          };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    await act(async () => {
      await result.current.refreshRuleEffects();
    });

    // The review holds the rule the user edited, not the one it read
    // when it opened.
    expect(result.current.rules).toHaveLength(1);
    expect(result.current.rules[0].actions).toEqual([
      { op: 'set', field: 'notes', value: 'edited by the user' },
    ]);
  });

  it('sends the vendor map in the apply call and saves no preference separately', async () => {
    const setPref = vi.fn();
    prefMock.mockReturnValue([undefined, setPref]);

    const { result, dispatch } = await renderReview();
    act(() => {
      result.current.edit(
        0,
        { payeeCanonical: 'Demo Grocery Store' },
        { chosenPayeeId: 'p-1' },
      );
    });

    await act(async () => {
      await result.current.apply();
    });

    const applyCall = sendMock.mock.calls.find(
      call => call[0] === 'import-review-apply',
    );
    expect(applyCall).toBeDefined();
    const args = applyCall?.[1] as { prefs: Record<string, string | null> };
    const written = JSON.parse(args.prefs[VENDOR_MAP_PREF]!);
    expect(written.entries['Demo Vendor']).toBe('p-1');
    expect(setPref).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalledWith(
      'preferences/save',
      expect.anything(),
    );
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'prefs/mergeSyncedPrefs',
        payload: expect.objectContaining({
          [VENDOR_MAP_PREF]: expect.any(String),
        }),
      }),
    );
  });

  it('sends identity prefs in the apply call and merges them without a separate save', async () => {
    const setPref = vi.fn();
    prefMock.mockReturnValue([undefined, setPref]);
    const changesFor = vi.fn(() => ({
      [identityPrefKey('BANK|ACC')]: 'encoded-entry',
    }));
    identityMapMock.mockReturnValue([new Map(), changesFor]);
    const base = sendMock.getMockImplementation() as
      | ((name: string, ...args: unknown[]) => unknown)
      | undefined;
    sendMock.mockImplementation((async (name: string, ...args: unknown[]) => {
      if (name === 'transactions-parse-file') {
        return { ...PARSED, ofxIdentities: ['BANK|ACC'] };
      }
      return base?.(name, ...args);
    }) as never);

    const { result, dispatch } = await renderReview();
    await act(async () => {
      await result.current.apply();
    });

    const applyCall = sendMock.mock.calls.find(
      call => call[0] === 'import-review-apply',
    );
    const args = applyCall?.[1] as { prefs: Record<string, string | null> };
    expect(args.prefs[identityPrefKey('BANK|ACC')]).toBe('encoded-entry');
    expect(changesFor).toHaveBeenCalledTimes(1);
    expect(setPref).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalledWith(
      'preferences/save',
      expect.anything(),
    );
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'prefs/mergeSyncedPrefs',
        payload: expect.objectContaining({
          [identityPrefKey('BANK|ACC')]: 'encoded-entry',
        }),
      }),
    );
  });

  it('keeps a confirmed payee through a no-op re-confirmation', async () => {
    // Confirming a highlighted resolver match is a real edit: `withPayee`
    // adds `transferAccountId: ''`, so the first confirmation teaches the
    // vendor map. Re-confirming the same pick is a no-op for the review's
    // state, and must not erase or duplicate that choice.
    const setPref = vi.fn();
    prefMock.mockReturnValue([undefined, setPref]);

    const { result } = await renderReview();
    act(() => {
      result.current.edit(
        0,
        { payeeCanonical: 'Demo Grocery Store', transferAccountId: '' },
        { chosenPayeeId: 'p-1' },
      );
    });
    act(() => {
      result.current.edit(
        0,
        { payeeCanonical: 'Demo Grocery Store', transferAccountId: '' },
        { chosenPayeeId: 'p-1' },
      );
    });
    expect(result.current.unsavedWork.edited).toBe(1);

    await act(async () => {
      await result.current.apply();
    });

    const applyCall = sendMock.mock.calls.find(
      call => call[0] === 'import-review-apply',
    );
    const args = applyCall?.[1] as { prefs: Record<string, string | null> };
    expect(
      JSON.parse(args.prefs[VENDOR_MAP_PREF]!).entries['Demo Vendor'],
    ).toBe('p-1');
    expect(setPref).not.toHaveBeenCalled();
  });

  it('does not write a vendor map entry for a payee whose name is the raw name', async () => {
    // The map maps a VENDOR string to a payee. A payee that already has
    // the name does not need an entry: the resolver finds it by itself.
    const setPref = vi.fn();
    prefMock.mockReturnValue([undefined, setPref]);

    const { result } = await renderReview();
    act(() => {
      result.current.edit(
        0,
        { payeeCanonical: 'Demo Vendor' },
        { chosenPayeeId: 'p-2' },
      );
    });

    await act(async () => {
      await result.current.apply();
    });

    const applyCall = sendMock.mock.calls.find(
      call => call[0] === 'import-review-apply',
    );
    const args = applyCall?.[1] as { prefs: Record<string, string | null> };
    expect(args.prefs).toEqual({});
    expect(setPref).not.toHaveBeenCalled();
  });

  it('does not merge prefs when the import changed nothing', async () => {
    // The choices were not used, so they are not worth remembering.
    const setPref = vi.fn();
    prefMock.mockReturnValue([undefined, setPref]);
    sendMock.mockImplementation((async (name: string) => {
      if (name === 'transactions-import') {
        return { updatedPreview: [], added: [], updated: [], errors: [] };
      }
      if (name === 'import-review-apply') {
        return { added: [], updated: [], errors: [], didChange: false };
      }
      if (name === 'payees-get') return PAYEES;
      if (name === 'accounts-get') return ACCOUNTS;
      if (name === 'get-categories') return CATEGORIES;
      if (name === 'rules-get') return RULES;
      if (name === 'transactions-parse-file') return PARSED;
      if (name === 'query') return { data: [], dependencies: [] };
      throw new Error(`unexpected send: ${name}`);
    }) as never);

    const { result, dispatch } = await renderReview();
    act(() => {
      result.current.edit(
        0,
        { payeeCanonical: 'Demo Grocery Store' },
        { chosenPayeeId: 'p-1' },
      );
    });

    await act(async () => {
      await result.current.apply();
    });

    expect(setPref).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'prefs/mergeSyncedPrefs' }),
    );
  });

  it('does not remember a payee choice for a row the user dropped', async () => {
    // A row the user threw away says nothing about how the vendor string
    // should be resolved.
    const setPref = vi.fn();
    prefMock.mockReturnValue([undefined, setPref]);

    const { result } = await renderReview();
    act(() => {
      result.current.edit(
        0,
        { payeeCanonical: 'Demo Grocery Store' },
        { chosenPayeeId: 'p-1' },
      );
    });
    act(() => {
      result.current.decide(0, 'drop');
    });
    act(() => {
      result.current.edit(
        1,
        { payeeCanonical: 'Demo Grocery Store' },
        { chosenPayeeId: 'p-1' },
      );
    });

    await act(async () => {
      await result.current.apply();
    });

    const applyCall = sendMock.mock.calls.find(
      call => call[0] === 'import-review-apply',
    );
    const args = applyCall?.[1] as { prefs: Record<string, string | null> };
    const written = JSON.parse(args.prefs[VENDOR_MAP_PREF]!);
    expect(written.entries['Demo Other']).toBe('p-1');
    expect(written.entries['Demo Vendor']).toBeUndefined();
    expect(setPref).not.toHaveBeenCalled();
  });

  it('forgets a vendor map entry the user undid', async () => {
    const setPref = vi.fn();
    prefMock.mockReturnValue([undefined, setPref]);

    const { result } = await renderReview();
    act(() => {
      result.current.edit(
        0,
        { payeeCanonical: 'Demo Grocery Store' },
        { chosenPayeeId: 'p-1' },
      );
    });
    act(() => {
      result.current.undo();
    });

    await act(async () => {
      await result.current.apply();
    });

    const applyCall = sendMock.mock.calls.find(
      call => call[0] === 'import-review-apply',
    );
    const args = applyCall?.[1] as { prefs: Record<string, string | null> };
    expect(args.prefs).toEqual({});
    expect(setPref).not.toHaveBeenCalled();
  });

  it('does not import twice when apply succeeds and is pressed again', async () => {
    // A changing apply navigates away. A second Ctrl+S in the gap before the
    // navigation must not re-run the import on the same rows: a row without
    // a FITID has no dedup key to protect it from being added twice.
    const { result } = await renderReview();

    let first: boolean | undefined;
    let second: boolean | undefined;
    await act(async () => {
      first = await result.current.apply();
      second = await result.current.apply();
    });

    expect(first).toBe(true);
    expect(second).toBe(false);
    const applies = sendMock.mock.calls.filter(
      call => call[0] === 'import-review-apply',
    );
    expect(applies).toHaveLength(1);
  });

  it('allows a retry after an apply fails', async () => {
    // A failure must RELEASE the reentrancy guard: the user has to be able
    // to press Import again after a transient server error.
    let failOnce = true;
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          return { data: [], dependencies: [] };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply': {
          if (failOnce) {
            failOnce = false;
            throw new Error('server unavailable');
          }
          return {
            added: ['trx-1'],
            updated: [],
            errors: [],
            didChange: true,
          };
        }
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result } = await renderReview();

    let first: boolean | undefined;
    let second: boolean | undefined;
    await act(async () => {
      first = await result.current.apply();
    });
    expect(result.current.error).toBe(
      'The import into Demo Checking failed: server unavailable',
    );
    await act(async () => {
      second = await result.current.apply();
    });

    expect(first).toBe(false);
    expect(second).toBe(true);
    const applies = sendMock.mock.calls.filter(
      call => call[0] === 'import-review-apply',
    );
    expect(applies).toHaveLength(2);
  });

  it('uses refreshed rule effects when apply follows an edit immediately', async () => {
    // `edit` refreshes the effects fire-and-forget. A keypress in the same
    // tick must still import the RULE's value for the controlled field, not
    // the value the apply closure captured before the refresh answered.
    const { result } = await renderReview();
    const key = result.current.state?.rows[0].previewKey;
    expect(key).toBeDefined();

    let ruleFired = false;
    sendMock.mockImplementation((async (name: string, args: unknown) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          return { data: [], dependencies: [] };
        case 'transactions-import': {
          if ((args as { isPreview?: boolean })?.isPreview === true) {
            return {
              updatedPreview: [],
              added: [],
              updated: [],
              errors: [],
              ruledTransactions: ruleFired
                ? [
                    {
                      _previewKey: key,
                      _appliedRules: [{ id: 'rule-1', fields: ['category'] }],
                      category: 'c-1',
                      date: '2026-09-07',
                      amount: -2500,
                    },
                  ]
                : [],
            };
          }
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        }
        case 'import-review-apply':
          return {
            added: ['trx-1'],
            updated: [],
            errors: [],
            didChange: true,
          };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    ruleFired = true;
    await act(async () => {
      result.current.edit(0, { memo: 'edited just before applying' });
      await result.current.apply();
    });

    const applies = sendMock.mock.calls.filter(
      call => call[0] === 'import-review-apply',
    );
    expect(applies).toHaveLength(1);
    const transactions = (
      applies[0][1] as {
        transactions: { category?: string; notes?: string }[];
      }
    ).transactions;
    expect(transactions[0].category).toBe('c-1');
    // The edit itself must be in the payload too. `apply` reads the state
    // ref, not the state its closure captured before the keypress.
    expect(transactions[0].notes).toBe('edited just before applying');
  });

  it('applies only the newest answer when the same row is refreshed twice', async () => {
    // Two edits in one tick kick off two effects requests for the same row.
    // The first is superseded before its work starts: it must not spend a
    // network call, and only the second answer may change the effects.
    const { result } = await renderReview();
    const key = result.current.state?.rows[0].previewKey;
    expect(key).toBeDefined();

    sendMock.mockImplementation((async (name: string, args: unknown) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          return { data: [], dependencies: [] };
        case 'transactions-import': {
          if ((args as { isPreview?: boolean })?.isPreview === true) {
            const transactions = (
              args as { transactions?: { notes?: string }[] }
            ).transactions;
            // The first edit's answer is deliberately DIFFERENT, so a
            // stale answer landing would be visible in the effects.
            const category =
              transactions?.[0]?.notes === 'second edit' ? 'c-new' : 'c-old';
            return {
              updatedPreview: [],
              added: [],
              updated: [],
              errors: [],
              ruledTransactions: [
                {
                  _previewKey: key,
                  _appliedRules: [{ id: 'rule-1', fields: ['category'] }],
                  category,
                  date: '2026-09-07',
                  amount: -2500,
                },
              ],
            };
          }
          return {
            updatedPreview: [],
            added: [{ id: 'trx-1' }],
            updated: [],
            errors: [],
          };
        }
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    sendMock.mockClear();
    act(() => {
      result.current.edit(0, { memo: 'first edit' });
      result.current.edit(0, { memo: 'second edit' });
    });

    await waitFor(() =>
      expect(result.current.ruleEffects.get(key!)?.get('category')?.value).toBe(
        'c-new',
      ),
    );

    const previews = sendMock.mock.calls.filter(
      call => call[0] === 'transactions-import' && call[1]?.isPreview === true,
    );
    // The superseded request skipped its network call entirely.
    expect(previews).toHaveLength(1);
  });

  it('records only the file identities and preserves unrelated ones', async () => {
    const otherEntry = {
      accountId: 'a-2',
      updatedAt: '2026-01-01T00:00:00.000Z',
      hits: 1,
      lastN: [{ accountId: 'a-2', at: '2026-01-01T00:00:00.000Z' }],
    };
    const changesFor = vi.fn((_next: ReadonlyMap<string, unknown>) => ({}));
    identityMapMock.mockReturnValue([
      new Map([['OTHER-BANK|ACC', otherEntry]]),
      changesFor,
    ]);
    // The parsed file carries one identity. Keep the rest of the fixture's
    // `send` behaviour intact by capturing the implementation set in
    // `beforeEach` before overriding it.
    const base = sendMock.getMockImplementation() as
      | ((name: string, ...args: unknown[]) => unknown)
      | undefined;
    sendMock.mockImplementation((async (name: string, ...args: unknown[]) => {
      if (name === 'transactions-parse-file') {
        return { ...PARSED, ofxIdentities: ['BANK|ACC'] };
      }
      return base?.(name, ...args);
    }) as never);

    const { result } = await renderReview();
    expect(changesFor).not.toHaveBeenCalled();

    // Apply through the normal path, which computes the identity-map diff
    // for a successful import.
    await act(async () => {
      await result.current.apply();
    });

    expect(changesFor).toHaveBeenCalledTimes(1);
    const written = changesFor.mock.calls[0][0] as unknown as Map<
      string,
      typeof otherEntry & { hits: number }
    >;
    expect([...written.keys()].sort()).toEqual(['BANK|ACC', 'OTHER-BANK|ACC']);
    expect(written.get('OTHER-BANK|ACC')).toEqual(otherEntry);
    expect(written.get('BANK|ACC')?.accountId).toBe('a-1');
    expect(written.get('BANK|ACC')?.hits).toBe(1);
  });

  it('does not prune entries when the account list has not loaded', async () => {
    const otherEntry = {
      accountId: 'a-deleted',
      updatedAt: '2026-01-01T00:00:00.000Z',
      hits: 1,
      lastN: [{ accountId: 'a-deleted', at: '2026-01-01T00:00:00.000Z' }],
    };
    const changesFor = vi.fn((_next: ReadonlyMap<string, unknown>) => ({}));
    identityMapMock.mockReturnValue([
      new Map([['OTHER', otherEntry]]),
      changesFor,
    ]);
    const base = sendMock.getMockImplementation() as
      | ((name: string, ...args: unknown[]) => unknown)
      | undefined;
    sendMock.mockImplementation((async (name: string, ...args: unknown[]) => {
      if (name === 'transactions-parse-file') {
        return { ...PARSED, ofxIdentities: ['BANK|ACC'] };
      }
      if (name === 'accounts-get') return [];
      return base?.(name, ...args);
    }) as never);

    const { result } = await renderReview();
    await act(async () => {
      await result.current.apply();
    });

    expect(changesFor).toHaveBeenCalledTimes(1);
    const written = changesFor.mock.calls[0][0] as unknown as Map<
      string,
      unknown
    >;
    // An unloaded (empty) account list must not make every entry look
    // deleted. The unrelated identity survives untouched.
    expect(written.get('OTHER')).toEqual(otherEntry);
  });

  it('re-reads accounts on a re-parse instead of pruning against the old list', async () => {
    const otherEntry = {
      accountId: 'a-2',
      updatedAt: '2026-01-01T00:00:00.000Z',
      hits: 1,
      lastN: [{ accountId: 'a-2', at: '2026-01-01T00:00:00.000Z' }],
    };
    const changesFor = vi.fn((_next: ReadonlyMap<string, unknown>) => ({}));
    identityMapMock.mockReturnValue([
      new Map([['OTHER', otherEntry]]),
      changesFor,
    ]);
    const base = sendMock.getMockImplementation() as
      | ((name: string, ...args: unknown[]) => unknown)
      | undefined;
    sendMock.mockImplementation((async (name: string, ...args: unknown[]) => {
      if (name === 'transactions-parse-file') {
        return { ...PARSED, ofxIdentities: ['BANK|ACC'] };
      }
      return base?.(name, ...args);
    }) as never);

    const { wrapper } = testStore();
    const view = renderHook(
      ({ filename }: { filename: string }) =>
        useImportReview({
          accountId: 'a-1',
          filename,
          onImported: vi.fn(),
        }),
      { wrapper, initialProps: { filename: '/tmp/first.ofx' } },
    );
    await waitFor(() => expect(view.result.current.status).toBe('reviewing'));

    // A re-parse with an empty (but loaded) account list must not prune:
    // the flag is reset at the top of the effect and re-derived from the
    // fresh list, so the old two-account list is never reused.
    const current = sendMock.getMockImplementation() as
      | ((name: string, ...args: unknown[]) => unknown)
      | undefined;
    sendMock.mockImplementation((async (name: string, ...args: unknown[]) => {
      if (name === 'accounts-get') return [];
      return current?.(name, ...args);
    }) as never);
    view.rerender({ filename: '/tmp/second.ofx' });
    await waitFor(() => expect(view.result.current.status).toBe('reviewing'));

    await act(async () => {
      await view.result.current.apply();
    });
    const written = changesFor.mock.calls[0][0] as unknown as Map<
      string,
      unknown
    >;
    expect(written.get('OTHER')).toEqual(otherEntry);
  });

  it('says when part of the import was saved before it failed', async () => {
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          return { data: [], dependencies: [] };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return {
            added: [],
            updated: [],
            errors: [{ message: 'import blew up' }],
            didChange: true,
          };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result, dispatch } = await renderReview();
    let applied: boolean | undefined;
    await act(async () => {
      applied = await result.current.apply();
    });

    expect(applied).toBe(false);
    expect(result.current.status).toBe('reviewing');
    expect(result.current.error).toBe(
      'Part of the import into Demo Checking was saved before it failed: import blew up. Press Ctrl+Z to take it back.',
    );
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'prefs/mergeSyncedPrefs' }),
    );
  });

  it('shows the friendly wording for a split error returned by the server', async () => {
    sendMock.mockImplementation((async (name: string) => {
      switch (name) {
        case 'payees-get':
          return PAYEES;
        case 'accounts-get':
          return ACCOUNTS;
        case 'rules-get':
          return RULES;
        case 'get-categories':
          return CATEGORIES;
        case 'transactions-parse-file':
          return PARSED;
        case 'query':
          return { data: [], dependencies: [] };
        case 'transactions-import':
          return { updatedPreview: [], added: [], updated: [], errors: [] };
        case 'import-review-apply':
          return {
            added: [],
            updated: [],
            errors: [
              { message: 'SPLIT-004: legs do not sum', code: 'SPLIT-004' },
            ],
            didChange: false,
          };
        default:
          throw new Error(`unexpected send: ${name}`);
      }
    }) as never);

    const { result } = await renderReview();
    await act(async () => {
      await result.current.apply();
    });

    expect(result.current.error).toBe(
      'The import into Demo Checking failed: The legs do not add up to the row amount',
    );
  });
});
