import {
  buildPreviewState,
  resolvePayees,
  rowKey,
  updateEdits,
} from '@actual-app/core/server/transactions/import/review/index';
import type {
  ImportPreviewState,
  PreviewEdits,
  PreviewRow,
  ReviewCategory,
  ReviewPayee,
} from '@actual-app/core/server/transactions/import/review/index';
import type { RuleEntity } from '@actual-app/core/types/models/rule';

import {
  alreadySets,
  coveredByPattern,
  existingRuleCovers,
  newRuleSeed,
  payeeToCategoryRule,
  rowPayeeTarget,
  rulesForRow,
  ruleToWrite,
  sameConditions,
  transferRule,
  vendorToPayeeRule,
  widenRule,
} from './rules';
import type { VendorRulePattern } from './rules';
import type { VendorPattern } from './vendor-pattern';
import { deriveVendorPattern } from './vendor-pattern';

/** An exact pattern, for the cases where no variable metadata is involved. */
function isPattern(value: string): VendorRulePattern {
  return { op: 'is', value };
}

const PAYEES: readonly ReviewPayee[] = [
  { id: 'p-coffee', name: 'Demo Coffee Shop' },
  { id: 'p-other', name: 'Demo Other Payee' },
];

const CATEGORIES: readonly ReviewCategory[] = [
  { id: 'c-coffee', name: 'Coffee Shops', groupName: 'Dining' },
];

/** The review's state, with one row, as the resolver and the preview build it. */
function mkState(overrides: Record<string, unknown> = {}): ImportPreviewState {
  const resolved = resolvePayees(
    [
      {
        accountId: 'a-1',
        importedId: 'fit-1',
        date: '2026-09-07',
        amountCents: -2500,
        payeeRaw: 'Demo Coffee Shop Downtown',
        previewKey: 'row-0',
        ...overrides,
      },
    ] as never,
    {
      existingPayees: PAYEES,
      accounts: [{ id: 'a-checking', name: 'Demo Checking' }],
    },
  );
  return buildPreviewState(resolved, 'cautious');
}

/** The row, with the user's edits applied. */
function mkRow(edits: PreviewEdits = {}): PreviewRow {
  const state = mkState();
  const next = updateEdits(state, rowKey(state.rows[0]), edits);
  return next.rows[0];
}

describe('the blank rule', () => {
  it('starts with one empty condition and one empty action, and no id', () => {
    const seed = newRuleSeed();

    expect(seed).toEqual({
      stage: null,
      conditionsOp: 'and',
      conditions: [{ field: 'payee', op: 'is', value: '', type: 'id' }],
      actions: [{ op: 'set', field: 'category', value: '', type: 'id' }],
    });
    // It is a NewRuleEntity: the editor adds the id when it is saved.
    expect('id' in seed).toBe(false);
  });

  it('matches nothing until it is filled in', () => {
    const [condition] = newRuleSeed().conditions;
    // `is ''` cannot match a real payee, so saving the seed untouched
    // cannot silently rewrite rows on import.
    expect(condition?.field).toBe('payee');
    expect(condition?.op).toBe('is');
    expect(condition?.value).toBe('');
  });
});

describe('the vendor rule', () => {
  it('matches the raw vendor string, exactly', () => {
    const rule = vendorToPayeeRule(isPattern('Demo Coffee'), {
      kind: 'id',
      id: 'p-coffee',
    });

    expect(rule.conditions).toEqual([
      { op: 'is', field: 'imported_payee', value: 'Demo Coffee' },
    ]);
    expect(rule.actions).toEqual([
      { op: 'set', field: 'payee', value: 'p-coffee' },
    ]);
  });

  it('names a payee the budget does not have yet', () => {
    // There is no id for a payee that does not exist, so the rule names
    // it and upstream creates it the first time the rule fires.
    const rule = vendorToPayeeRule(isPattern('Demo Coffee'), {
      kind: 'name',
      name: 'Demo Coffee',
    });

    expect(rule.actions).toEqual([
      { op: 'set', field: 'payee_name', value: 'Demo Coffee' },
    ]);
  });

  it('runs before the transaction is posted', () => {
    expect(
      vendorToPayeeRule(isPattern('X'), { kind: 'id', id: 'p' }).stage,
    ).toBe('pre');
  });

  it('uses the derived contains pattern for a vendor with a variable id', () => {
    const pattern = deriveVendorPattern('AMZN Marketplace 7F3K2QX9A');
    expect(pattern).toEqual({ op: 'contains', value: 'AMZN Marketplace' });

    const rule = vendorToPayeeRule(pattern, { kind: 'id', id: 'p-coffee' });
    expect(rule.conditions).toEqual([
      { op: 'contains', field: 'imported_payee', value: 'AMZN Marketplace' },
    ]);
  });

  it('does not treat different operators as the same conditions', () => {
    // `sameConditions` is deliberately strict: widening an existing rule
    // is a separate, explicit step, not an implicit amendment here.
    expect(
      sameConditions(
        {
          conditionsOp: 'and',
          conditions: vendorToPayeeRule(isPattern('AMZN Marketplace'), {
            kind: 'id',
            id: 'p',
          }).conditions,
        },
        {
          conditionsOp: 'and',
          conditions: vendorToPayeeRule(
            { op: 'contains', value: 'AMZN Marketplace' },
            { kind: 'id', id: 'p' },
          ).conditions,
        },
      ),
    ).toBe(false);
  });
});

describe('the category rule', () => {
  it('matches the payee by id, not by the vendor string', () => {
    const rule = payeeToCategoryRule('p-coffee', 'c-coffee');

    expect(rule.conditions).toEqual([
      { op: 'is', field: 'payee', value: 'p-coffee' },
    ]);
    expect(rule.actions).toEqual([
      { op: 'set', field: 'category', value: 'c-coffee' },
    ]);
  });
});

describe('same conditions', () => {
  it('is true for the same conditions', () => {
    expect(
      sameConditions(
        {
          conditionsOp: 'and',
          conditions: vendorToPayeeRule(isPattern('A'), { kind: 'id', id: 'p' })
            .conditions,
        },
        {
          conditionsOp: 'and',
          conditions: vendorToPayeeRule(isPattern('A'), { kind: 'id', id: 'q' })
            .conditions,
        },
      ),
    ).toBe(true);
  });

  it('is false for a different value', () => {
    expect(
      sameConditions(
        {
          conditionsOp: 'and',
          conditions: vendorToPayeeRule(isPattern('A'), { kind: 'id', id: 'p' })
            .conditions,
        },
        {
          conditionsOp: 'and',
          conditions: vendorToPayeeRule(isPattern('B'), { kind: 'id', id: 'p' })
            .conditions,
        },
      ),
    ).toBe(false);
  });

  it('is false for a different operator', () => {
    expect(
      sameConditions(
        {
          conditionsOp: 'and',
          conditions: [{ op: 'is', field: 'imported_payee', value: 'A' }],
        },
        {
          conditionsOp: 'and',
          conditions: [{ op: 'contains', field: 'imported_payee', value: 'A' }],
        },
      ),
    ).toBe(false);
  });

  it('is false for a different field', () => {
    expect(
      sameConditions(
        {
          conditionsOp: 'and',
          conditions: [{ op: 'is', field: 'imported_payee', value: 'A' }],
        },
        {
          conditionsOp: 'and',
          conditions: [{ op: 'is', field: 'notes', value: 'A' }],
        },
      ),
    ).toBe(false);
  });

  it('is false for a different operator between the conditions', () => {
    expect(
      sameConditions(
        { conditionsOp: 'and', conditions: [] },
        { conditionsOp: 'or', conditions: [] },
      ),
    ).toBe(false);
  });
});

describe('the action a rule already has', () => {
  it('is found', () => {
    const rule = vendorToPayeeRule(isPattern('A'), {
      kind: 'id',
      id: 'p-coffee',
    });

    expect(alreadySets(rule, 'payee', 'p-coffee')).toBe(true);
    expect(alreadySets(rule, 'payee', 'p-other')).toBe(false);
    expect(alreadySets(rule, 'category', 'p-coffee')).toBe(false);
  });
});

describe('the rule to write', () => {
  it('adds a rule when there is none', () => {
    const { method, rule } = ruleToWrite(
      [],
      vendorToPayeeRule(isPattern('A'), { kind: 'id', id: 'p' }),
    );

    expect(method).toBe('rule-add');
    expect(rule).not.toHaveProperty('id');
  });

  it('amends a rule with the same conditions', () => {
    // Two rules with the same conditions are a tie, and upstream breaks
    // the tie on the rule id — a random UUID. So a second rule would
    // have an unpredictable winner.
    const existing: RuleEntity = {
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [{ op: 'is', field: 'imported_payee', value: 'A' }],
      actions: [{ op: 'set', field: 'payee', value: 'p-old' }],
    };

    const { method, rule } = ruleToWrite(
      [existing],
      vendorToPayeeRule(isPattern('A'), { kind: 'id', id: 'p-new' }),
    );

    expect(method).toBe('rule-update');
    expect(rule).toEqual({
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [{ op: 'is', field: 'imported_payee', value: 'A' }],
      // The action on the SAME field is REPLACED, not added: two
      // actions on one field would contradict each other.
      actions: [{ op: 'set', field: 'payee', value: 'p-new' }],
    });
  });

  it('does not treat a rule that says two things as saying this', () => {
    // The rule sets the field twice, and the LAST action wins. So it
    // does not say what the user asked for, and the review must not
    // answer "already says this".
    const existing: RuleEntity = {
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [{ op: 'is', field: 'imported_payee', value: 'A' }],
      actions: [
        { op: 'set', field: 'payee', value: 'p-coffee' },
        { op: 'set', field: 'payee', value: 'p-other' },
      ],
    };

    const { method } = ruleToWrite(
      [existing],
      vendorToPayeeRule(isPattern('A'), { kind: 'id', id: 'p-coffee' }),
    );

    expect(method).toBe('rule-update');
  });

  it('keeps the actions on the fields the new rule does not set', () => {
    const existing: RuleEntity = {
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [{ op: 'is', field: 'imported_payee', value: 'A' }],
      actions: [
        { op: 'set', field: 'payee', value: 'p-old' },
        { op: 'set', field: 'category', value: 'c-old' },
      ],
    };

    const { rule } = ruleToWrite(
      [existing],
      vendorToPayeeRule(isPattern('A'), { kind: 'id', id: 'p-new' }),
    );

    expect((rule as RuleEntity).actions).toEqual([
      { op: 'set', field: 'category', value: 'c-old' },
      { op: 'set', field: 'payee', value: 'p-new' },
    ]);
  });

  it('does not write a rule that already says the same thing', () => {
    // A write that changes nothing still takes a step in the undo
    // history and still syncs, so there is no write at all.
    const existing: RuleEntity = {
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [{ op: 'is', field: 'imported_payee', value: 'A' }],
      actions: [{ op: 'set', field: 'payee', value: 'p-coffee' }],
    };

    const { method, rule } = ruleToWrite(
      [existing],
      vendorToPayeeRule(isPattern('A'), { kind: 'id', id: 'p-coffee' }),
    );

    expect(method).toBe('none');
    expect(rule).toEqual(existing);
  });

  it('adds a rule when the existing one matches the raw string exactly', () => {
    // An `is <raw>` rule and a `contains <stable core>` rule are different
    // conditions. `ruleToWrite` must not quietly treat them as the same:
    // widening is a separate, explicit step (`coveredByPattern`/`widenRule`).
    const existing: RuleEntity = {
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [
        { op: 'is', field: 'imported_payee', value: 'AMZN Marketplace 7F3K2' },
      ],
      actions: [{ op: 'set', field: 'payee', value: 'p-coffee' }],
    };
    const before = Object.freeze(structuredClone(existing));
    const containsPattern = deriveVendorPattern('AMZN Marketplace 7F3K2');

    const { method, rule } = ruleToWrite(
      [existing],
      vendorToPayeeRule(containsPattern, { kind: 'id', id: 'p-coffee' }),
    );

    expect(method).toBe('rule-add');
    expect(rule).toEqual(
      vendorToPayeeRule(containsPattern, { kind: 'id', id: 'p-coffee' }),
    );
    // The existing rule was not amended in place.
    expect(existing).toEqual(before);
  });
});

describe('the payee a row would be imported with', () => {
  it('is the one the user chose, by id', () => {
    const row = mkRow({ payeeCanonical: 'Demo Other Payee' });

    expect(rowPayeeTarget(row, PAYEES)).toEqual({
      kind: 'id',
      id: 'p-other',
    });
  });

  it('is named, not an id, when the budget does not have the payee', () => {
    const row = mkRow({ payeeCanonical: 'A New Payee' });

    expect(rowPayeeTarget(row, PAYEES)).toEqual({
      kind: 'name',
      name: 'A New Payee',
    });
  });

  it('is the one the resolver matched', () => {
    // "Demo Coffee Shop" is a prefix of the raw vendor string, so the
    // resolver's prefix layer matches it.
    const row = mkRow();

    expect(rowPayeeTarget(row, PAYEES)).toEqual({
      kind: 'id',
      id: 'p-coffee',
    });
  });

  it('is nothing for a transfer', () => {
    // A transfer's payee is the hidden payee Actual keeps for one
    // account. A rule that named it would be about transfers, not about
    // a vendor.
    const row = mkRow({ transferAccountId: 'a-checking' });

    expect(rowPayeeTarget(row, PAYEES)).toBeUndefined();
  });
});

describe('the transfer rule', () => {
  const TRANSFER_PAYEES: readonly ReviewPayee[] = [
    ...PAYEES,
    { id: 'p-transfer-savings', name: '', transferAcct: 'a-savings' },
  ];

  function transferRow(): PreviewRow {
    return mkRow({ transferAccountId: 'a-savings' });
  }

  it('is scoped to the source account and sets the hidden transfer payee', () => {
    const rule = transferRule(
      transferRow(),
      'p-transfer-savings',
      isPattern('Demo Coffee Shop Downtown'),
    );

    expect(rule).toEqual({
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [
        { op: 'is', field: 'account', value: 'a-1', type: 'id' },
        {
          op: 'is',
          field: 'imported_payee',
          value: 'Demo Coffee Shop Downtown',
          type: 'string',
        },
      ],
      actions: [
        { op: 'set', field: 'payee', value: 'p-transfer-savings', type: 'id' },
      ],
    });
  });

  it('uses the pattern for the vendor condition, after the account condition', () => {
    const rule = transferRule(
      transferRow(),
      'p-transfer-savings',
      deriveVendorPattern('TRANSFER TO SAV 12345 REF 9F3A'),
    );

    expect(rule.conditions).toEqual([
      { op: 'is', field: 'account', value: 'a-1', type: 'id' },
      {
        op: 'contains',
        field: 'imported_payee',
        value: 'TRANSFER TO SAV',
        type: 'string',
      },
    ]);
  });

  it('is offered for a transfer row whose target has a transfer payee', () => {
    const offered = rulesForRow(transferRow(), TRANSFER_PAYEES, CATEGORIES);

    expect(offered.toTransfer).toBeDefined();
    // A transfer row still gets no ordinary vendor rule.
    expect(offered.vendorToPayee).toBeUndefined();
  });

  it('is not offered when the target account has no transfer payee', () => {
    const offered = rulesForRow(transferRow(), PAYEES, CATEGORIES);
    expect(offered.toTransfer).toBeUndefined();
  });

  it('uses a canonical condition order so reordering cannot create a tie', () => {
    const rule = transferRule(
      transferRow(),
      'p-transfer-savings',
      isPattern('Demo Coffee Shop Downtown'),
    );
    const existing = { ...rule, id: 'rule-1' };

    // A rule with the SAME conditions in the same order is found and
    // amended, not added alongside as a random-winner tie.
    expect(ruleToWrite([existing], rule).method).toBe('none');
  });

  it('never collides with a one-condition vendor rule', () => {
    const vendor = {
      ...vendorToPayeeRule(isPattern('Demo Coffee Shop Downtown'), {
        kind: 'id' as const,
        id: 'p-coffee',
      }),
      id: 'rule-vendor',
    };
    const transfer = transferRule(
      transferRow(),
      'p-transfer-savings',
      isPattern('Demo Coffee Shop Downtown'),
    );

    expect(ruleToWrite([vendor], transfer).method).toBe('rule-add');
  });
});

describe('the rules a row can offer', () => {
  it('offers the vendor rule', () => {
    const rules = rulesForRow(mkRow(), PAYEES, CATEGORIES);

    expect(rules.vendorToPayee).toEqual({
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [
        {
          op: 'is',
          field: 'imported_payee',
          value: 'Demo Coffee Shop Downtown',
        },
      ],
      actions: [{ op: 'set', field: 'payee', value: 'p-coffee' }],
    });
  });

  it('does not offer the category rule without a category', () => {
    const rules = rulesForRow(mkRow(), PAYEES, CATEGORIES);

    expect(rules.payeeToCategory).toBeUndefined();
  });

  it('offers the category rule once a category is picked', () => {
    const row = mkRow({ categoryId: 'c-coffee' });

    const rules = rulesForRow(row, PAYEES, CATEGORIES);

    expect(rules.payeeToCategory).toEqual({
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [{ op: 'is', field: 'payee', value: 'p-coffee' }],
      actions: [{ op: 'set', field: 'category', value: 'c-coffee' }],
    });
  });

  it('does not offer the category rule for a category the budget has lost', () => {
    // A stale id would make a rule that never fires.
    const row = mkRow({ categoryId: 'c-gone' });

    const rules = rulesForRow(row, PAYEES, CATEGORIES);

    expect(rules.payeeToCategory).toBeUndefined();
  });

  it('does not offer the category rule for a payee that has no id', () => {
    // The condition matches on the payee ID, and a payee the budget
    // does not have yet has none.
    const row = mkRow({
      payeeCanonical: 'A New Payee',
      categoryId: 'c-coffee',
    });

    const rules = rulesForRow(row, PAYEES, CATEGORIES);

    expect(rules.vendorToPayee).toBeDefined();
    expect(rules.payeeToCategory).toBeUndefined();
  });
});

describe('widening an existing rule', () => {
  const pattern: VendorPattern = {
    op: 'contains',
    value: 'AMZN Marketplace',
  };
  const proposed = vendorToPayeeRule(pattern, {
    kind: 'id',
    id: 'p-coffee',
  });

  function existing(overrides: Partial<RuleEntity> = {}): RuleEntity {
    return {
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [
        { op: 'is', field: 'imported_payee', value: 'AMZN Marketplace 7F3K2' },
      ],
      actions: [{ op: 'set', field: 'payee', value: 'p-coffee' }],
      ...overrides,
    };
  }

  it('finds an exact rule whose value contains the stable prefix', () => {
    expect(coveredByPattern([existing()], proposed, pattern)).toEqual([
      existing(),
    ]);
  });

  it('does not offer to widen a rule with a different action', () => {
    const other = existing({
      actions: [{ op: 'set', field: 'payee', value: 'p-other' }],
    });
    expect(coveredByPattern([other], proposed, pattern)).toEqual([]);
  });

  it('does not offer to widen a rule with an extra condition', () => {
    const other = existing({
      conditions: [
        { op: 'is', field: 'account', value: 'a-1', type: 'id' },
        { op: 'is', field: 'imported_payee', value: 'AMZN Marketplace 7F3K2' },
      ],
    });
    expect(coveredByPattern([other], proposed, pattern)).toEqual([]);
  });

  it('does not offer to widen a rule that is not an exact match', () => {
    const alreadyWide = existing({
      conditions: [
        { op: 'contains', field: 'imported_payee', value: 'AMZN Marketplace' },
      ],
    });
    expect(coveredByPattern([alreadyWide], proposed, pattern)).toEqual([]);
  });

  it('keeps the id, stage, other conditions and actions when widening', () => {
    const transferPattern: VendorPattern = {
      op: 'contains',
      value: 'TRANSFER TO SAV',
    };
    const transfer: RuleEntity = {
      id: 'rule-transfer',
      stage: 'post',
      conditionsOp: 'and',
      conditions: [
        { op: 'is', field: 'account', value: 'a-1', type: 'id' },
        {
          op: 'is',
          field: 'imported_payee',
          value: 'TRANSFER TO SAV 12345',
          type: 'string',
        },
      ],
      actions: [
        { op: 'set', field: 'payee', value: 'p-transfer-savings', type: 'id' },
        { op: 'set', field: 'category', value: 'c-coffee' },
      ],
    };

    expect(widenRule(transfer, transferPattern)).toEqual({
      ...transfer,
      conditions: [
        { op: 'is', field: 'account', value: 'a-1', type: 'id' },
        {
          op: 'contains',
          field: 'imported_payee',
          value: 'TRANSFER TO SAV',
          type: 'string',
        },
      ],
    });
  });

  it('does not change the original rule', () => {
    const original = existing();
    widenRule(original, pattern);
    expect(original.conditions[0]).toEqual({
      op: 'is',
      field: 'imported_payee',
      value: 'AMZN Marketplace 7F3K2',
    });
  });
});

describe('whether a rule already covers the row', () => {
  const offered = vendorToPayeeRule(isPattern('AMZN Marketplace 7F3K2'), {
    kind: 'id',
    id: 'p-coffee',
  });

  function covered(overrides: Partial<RuleEntity> = {}): RuleEntity {
    return {
      id: 'rule-1',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [
        { op: 'is', field: 'imported_payee', value: 'AMZN Marketplace 7F3K2' },
      ],
      actions: [{ op: 'set', field: 'payee', value: 'p-coffee' }],
      ...overrides,
    };
  }

  it('is true for the same value, case-insensitively', () => {
    const rule = covered({
      conditions: [
        { op: 'is', field: 'imported_payee', value: 'amzn marketplace 7f3k2' },
      ],
    });
    expect(existingRuleCovers([rule], offered)).toBe(true);
  });

  it('is true for a contains condition whose value is a substring', () => {
    const rule = covered({
      conditions: [
        { op: 'contains', field: 'imported_payee', value: 'AMZN Marketplace' },
      ],
    });
    expect(existingRuleCovers([rule], offered)).toBe(true);
  });

  it('is false for a contains condition whose value is not a substring', () => {
    const rule = covered({
      conditions: [
        { op: 'contains', field: 'imported_payee', value: 'AMZN Outlet' },
      ],
    });
    expect(existingRuleCovers([rule], offered)).toBe(false);
  });

  it('is false for a different action', () => {
    const rule = covered({
      actions: [{ op: 'set', field: 'payee', value: 'p-other' }],
    });
    expect(existingRuleCovers([rule], offered)).toBe(false);
  });

  it('is false for an extra condition', () => {
    const rule = covered({
      conditions: [
        { op: 'is', field: 'account', value: 'a-1', type: 'id' },
        { op: 'is', field: 'imported_payee', value: 'AMZN Marketplace 7F3K2' },
      ],
    });
    expect(existingRuleCovers([rule], offered)).toBe(false);
  });

  it('does not try to interpret a matches condition', () => {
    const rule = covered({
      conditions: [
        { op: 'matches', field: 'imported_payee', value: '^AMZN.*$' },
      ],
    });
    expect(existingRuleCovers([rule], offered)).toBe(false);
  });

  it('is false when there is no such rule', () => {
    expect(existingRuleCovers([], offered)).toBe(false);
  });
});
