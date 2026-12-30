import type { TransactionEntity } from '@actual-app/core/types/models';
import { describe, expect, it } from 'vitest';

import {
  buildSplitReconciliation,
  legsOf,
  validateMatchedSplit,
} from './split-reconcile';

function parent(overrides: Partial<TransactionEntity> = {}): TransactionEntity {
  return {
    id: 'txn-1',
    account: 'a-1',
    date: '2026-09-07',
    amount: -2500,
    payee: 'p-1',
    ...overrides,
  };
}

function child(overrides: Partial<TransactionEntity> = {}): TransactionEntity {
  return {
    id: 'child-1',
    account: 'a-1',
    date: '2026-09-07',
    amount: -1000,
    category: 'c-1',
    is_child: true,
    parent_id: 'txn-1',
    sort_order: -1,
    ...overrides,
  };
}

const LIVE_CATEGORIES = new Set(['c-1', 'c-2']);

describe('buildSplitReconciliation', () => {
  it('creates the legs of a transaction that is not a split yet', () => {
    const reconciliation = buildSplitReconciliation({
      parent: parent(),
      liveCategoryIds: LIVE_CATEGORIES,
      children: [],
      legs: [
        { amountCents: -1500, categoryId: 'c-1' },
        { amountCents: -1000, categoryId: 'c-2' },
      ],
    });

    expect(reconciliation.added).toHaveLength(2);
    expect(reconciliation.added[0]).toEqual(
      expect.objectContaining({
        amount: -1500,
        category: 'c-1',
        account: 'a-1',
        date: '2026-09-07',
        is_child: true,
        parent_id: 'txn-1',
      }),
    );
    expect(reconciliation.deleted).toEqual([]);
  });

  it('turns the transaction into a split', () => {
    const reconciliation = buildSplitReconciliation({
      parent: parent({ category: 'c-old' }),
      liveCategoryIds: LIVE_CATEGORIES,
      children: [],
      legs: [{ amountCents: -2500, categoryId: 'c-1' }],
    });

    // A split's parent has no category of its own: the legs carry them.
    expect(reconciliation.updated).toContainEqual(
      expect.objectContaining({
        id: 'txn-1',
        is_parent: true,
        category: null,
        amount: -2500,
      }),
    );
  });

  it('updates the legs that are already there, in order', () => {
    // The legs are matched in order, so a leg that is already there keeps
    // its id — and anything the user put on it survives.
    const reconciliation = buildSplitReconciliation({
      parent: parent(),
      liveCategoryIds: LIVE_CATEGORIES,
      children: [
        child({ id: 'child-1', sort_order: -1 }),
        child({ id: 'child-2', sort_order: -2 }),
      ],
      legs: [
        { amountCents: -2000, categoryId: 'c-1' },
        { amountCents: -500, categoryId: 'c-2' },
      ],
    });

    expect(reconciliation.added).toEqual([]);
    expect(reconciliation.deleted).toEqual([]);
    expect(reconciliation.updated).toContainEqual(
      expect.objectContaining({
        id: 'child-1',
        amount: -2000,
        category: 'c-1',
      }),
    );
    expect(reconciliation.updated).toContainEqual(
      expect.objectContaining({ id: 'child-2', amount: -500, category: 'c-2' }),
    );
  });

  it('deletes the legs that are gone', () => {
    const reconciliation = buildSplitReconciliation({
      parent: parent(),
      liveCategoryIds: LIVE_CATEGORIES,
      children: [
        child({ id: 'child-1', sort_order: -1 }),
        child({ id: 'child-2', sort_order: -2 }),
      ],
      legs: [{ amountCents: -2500, categoryId: 'c-1' }],
    });

    expect(reconciliation.deleted).toEqual([{ id: 'child-2' }]);
  });

  it('adds the legs that are new', () => {
    const reconciliation = buildSplitReconciliation({
      parent: parent(),
      liveCategoryIds: LIVE_CATEGORIES,
      children: [child({ id: 'child-1' })],
      legs: [
        { amountCents: -1500, categoryId: 'c-1' },
        { amountCents: -1000, categoryId: 'c-2' },
      ],
    });

    expect(reconciliation.added).toHaveLength(1);
    expect(reconciliation.added[0]).toEqual(
      expect.objectContaining({ amount: -1000, category: 'c-2' }),
    );
  });

  it('says outright that a leg has no category', () => {
    // Upstream's `makeChild` decides inherit-vs-override with
    // `"category" in data`, so leaving the key out would make the leg
    // inherit the parent's category.
    const reconciliation = buildSplitReconciliation({
      parent: parent({ category: 'c-parent' }),
      liveCategoryIds: LIVE_CATEGORIES,
      children: [],
      legs: [{ amountCents: -2500 }],
    });

    expect(reconciliation.added[0]).toEqual(
      expect.objectContaining({ category: null }),
    );
  });

  it('drops a category id that no longer exists', () => {
    // A category deleted since the review was built cannot be written to
    // a leg. It is cleared rather than carried, just as it is on the
    // insert path.
    const reconciliation = buildSplitReconciliation({
      parent: parent(),
      liveCategoryIds: LIVE_CATEGORIES,
      children: [],
      legs: [{ amountCents: -2500, categoryId: 'c-deleted' }],
    });

    expect(reconciliation.added[0]).toEqual(
      expect.objectContaining({ category: null }),
    );
  });

  it('the parent adds up to the legs', () => {
    const reconciliation = buildSplitReconciliation({
      parent: parent(),
      liveCategoryIds: LIVE_CATEGORIES,
      children: [],
      legs: [
        { amountCents: -1500, categoryId: 'c-1' },
        { amountCents: -1000, categoryId: 'c-2' },
      ],
    });

    expect(reconciliation.updated).toContainEqual(
      expect.objectContaining({ id: 'txn-1', amount: -2500 }),
    );
  });

  it('applies an edited date to existing legs, new legs and the parent', () => {
    const reconciliation = buildSplitReconciliation({
      parent: parent(),
      liveCategoryIds: LIVE_CATEGORIES,
      children: [child({ id: 'child-1' })],
      legs: [
        { amountCents: -1500, categoryId: 'c-1' },
        { amountCents: -1000, categoryId: 'c-2' },
      ],
      date: '2026-09-09',
    });

    expect(reconciliation.added[0]).toEqual(
      expect.objectContaining({ date: '2026-09-09' }),
    );
    expect(reconciliation.updated).toContainEqual(
      expect.objectContaining({ id: 'child-1', date: '2026-09-09' }),
    );
    expect(reconciliation.updated).toContainEqual(
      expect.objectContaining({ id: 'txn-1', date: '2026-09-09' }),
    );
  });

  it('writes no date key when the date was not edited', () => {
    const reconciliation = buildSplitReconciliation({
      parent: parent(),
      liveCategoryIds: LIVE_CATEGORIES,
      children: [child({ id: 'child-1' })],
      legs: [
        { amountCents: -1500, categoryId: 'c-1' },
        { amountCents: -1000, categoryId: 'c-2' },
      ],
    });

    for (const update of reconciliation.updated) {
      expect(update).not.toHaveProperty('date');
    }
  });

  it('writes the bank id on the parent only', () => {
    const reconciliation = buildSplitReconciliation({
      parent: parent(),
      liveCategoryIds: LIVE_CATEGORIES,
      children: [child({ id: 'child-1' })],
      legs: [
        { amountCents: -1500, categoryId: 'c-1' },
        { amountCents: -1000, categoryId: 'c-2' },
      ],
      importedId: 'FITID-9',
    });

    expect(reconciliation.updated).toContainEqual(
      expect.objectContaining({ id: 'txn-1', imported_id: 'FITID-9' }),
    );
    for (const update of reconciliation.updated.filter(u => u.id !== 'txn-1')) {
      expect(update).not.toHaveProperty('imported_id');
    }
    for (const leg of reconciliation.added) {
      expect(leg).not.toHaveProperty('imported_id');
    }
  });

  it('clears the error of a parent whose legs did not add up', () => {
    const reconciliation = buildSplitReconciliation({
      parent: parent({
        error: { type: 'SplitTransactionError', version: 1, difference: -100 },
      }),
      liveCategoryIds: LIVE_CATEGORIES,
      children: [],
      legs: [{ amountCents: -2500, categoryId: 'c-1' }],
    });

    expect(reconciliation.updated).toContainEqual(
      expect.objectContaining({ id: 'txn-1', error: null }),
    );
  });
});

describe('legsOf', () => {
  it('returns the legs in the order they are shown', () => {
    // The first leg of a split is the one with the HIGHEST sort_order:
    // the numbers count down, and the budget reads them back that way.
    const parentWithLegs = parent({
      subtransactions: [
        child({ id: 'child-2', sort_order: -2 }),
        child({ id: 'child-1', sort_order: -1 }),
      ],
    });

    expect(legsOf(parentWithLegs).map(t => t.id)).toEqual([
      'child-1',
      'child-2',
    ]);
  });

  it('has nothing for a transaction that is not a split', () => {
    expect(legsOf(parent())).toEqual([]);
  });
});

describe('validateMatchedSplit', () => {
  const legs = [
    { amountCents: -1500, categoryId: 'c-1' },
    { amountCents: -1000, categoryId: 'c-2' },
  ];

  it('accepts a split whose legs add up', () => {
    expect(
      validateMatchedSplit({ legs, targetCents: -2500, isTransfer: false }),
    ).toBeNull();
  });

  it('refuses legs that do not add up (SPLIT-004)', () => {
    // This is the case that would otherwise silently rewrite the parent's
    // amount to the legs' -2000 sum.
    const problem = validateMatchedSplit({
      legs,
      targetCents: -3000,
      isTransfer: false,
    });
    expect(problem?.code).toBe('SPLIT-004');
  });

  it('checks against the rule-controlled amount', () => {
    // A rule sets the row's amount to -3000: the same legs that were fine
    // at -2500 must now be refused.
    expect(
      validateMatchedSplit({ legs, targetCents: -3000, isTransfer: false }),
    ).not.toBeNull();
  });

  it('refuses a split that is also a transfer (SPLIT-006)', () => {
    const problem = validateMatchedSplit({
      legs,
      targetCents: -2500,
      isTransfer: true,
    });
    expect(problem?.code).toBe('SPLIT-006');
  });
});
