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
import type {
  RuleConditionEntity,
  RuleEntity,
} from '@actual-app/core/types/models/rule';

import {
  alreadySets,
  coexistingPayeeRuleOutcome,
  coveredByPattern,
  existingRuleCovers,
  isTransferRule,
  newRuleSeed,
  payeeRulesCoveringVendor,
  payeeRuleWinsOverTransfer,
  payeeToCategoryRule,
  rankScore,
  rowPayeeTarget,
  ruleAppliesToRaw,
  rulesForRow,
  ruleToWrite as ruleToWriteImpl,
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

const TRANSFER_PAYEES: readonly ReviewPayee[] = [
  ...PAYEES,
  { id: 'p-transfer-checking', name: '', transferAcct: 'a-checking' },
  { id: 'p-transfer-savings', name: '', transferAcct: 'a-savings' },
];

const CATEGORIES: readonly ReviewCategory[] = [
  { id: 'c-coffee', name: 'Coffee Shops', groupName: 'Dining' },
];

/** Most rules here set ordinary payees; transfer cases pass their own. */
function ruleToWrite(
  rules: readonly RuleEntity[],
  rule: Parameters<typeof ruleToWriteImpl>[1],
  payees: readonly ReviewPayee[] = PAYEES,
) {
  return ruleToWriteImpl(rules, rule, payees);
}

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

  it('keeps the id, other conditions and actions when widening, but forces a transfer rule to pre', () => {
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

    expect(widenRule(transfer, transferPattern, TRANSFER_PAYEES)).toEqual({
      ...transfer,
      // A transfer rule must always be `pre`: every stage runs during
      // import and the last rule to act wins, so a later-stage transfer
      // could be overridden by a rule the review never saw.
      stage: 'pre',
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
    widenRule(original, pattern, PAYEES);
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

describe('the rule-aware target of rulesForRow', () => {
  it('uses the caller-supplied rule target, not the core auto-detect', () => {
    // The row's edits say "a-savings", but a rule set the transfer to
    // "a-checking". The offer must describe what will actually land.
    const row = mkRow({ transferAccountId: 'a-savings' });
    const offered = rulesForRow(row, TRANSFER_PAYEES, CATEGORIES, {
      transferAccountId: 'a-checking',
    });

    expect(offered.toTransfer?.actions).toEqual([
      { op: 'set', field: 'payee', value: 'p-transfer-checking', type: 'id' },
    ]);
  });

  it('offers no transfer rule for a row a rule already made a transfer', () => {
    const row = mkRow({ transferAccountId: 'a-savings' });
    const offered = rulesForRow(row, TRANSFER_PAYEES, CATEGORIES, {
      transferAccountId: 'a-checking',
      isRuledTransfer: true,
    });

    expect(offered.toTransfer).toBeUndefined();
    // The payee is already owned by the rule too, so no vendor rule
    // contradicts it.
    expect(offered.vendorToPayee).toBeUndefined();
  });
});

describe('forcing transfer rules to the pre stage', () => {
  function transferEntity(stage: 'pre' | 'post' | null): RuleEntity {
    return {
      id: 'rule-transfer',
      stage,
      conditionsOp: 'and',
      conditions: [
        { op: 'is', field: 'account', value: 'a-1', type: 'id' },
        {
          op: 'is',
          field: 'imported_payee',
          value: 'Demo Coffee Shop Downtown',
        },
      ],
      actions: [{ op: 'set', field: 'payee', value: 'p-transfer-savings' }],
    };
  }

  it('recognises a transfer by the payee it sets, not just its shape', () => {
    expect(isTransferRule(transferEntity('post'), TRANSFER_PAYEES)).toBe(true);
    expect(
      isTransferRule(
        vendorToPayeeRule(isPattern('X'), { kind: 'id', id: 'p' }),
        PAYEES,
      ),
    ).toBe(false);
  });

  it('leaves a hand-authored scoped ordinary-payee rule at its own stage', () => {
    // Same two conditions and a payee action, but the payee is an
    // ORDINARY payee. That is a rule about a vendor, not a transfer, so
    // its author's stage must be respected.
    const scoped = {
      ...transferEntity('post'),
      actions: [{ op: 'set' as const, field: 'payee', value: 'p-coffee' }],
    };
    expect(isTransferRule(scoped, TRANSFER_PAYEES)).toBe(false);
    expect(
      widenRule(
        scoped,
        { op: 'contains', value: 'Demo Coffee' },
        TRANSFER_PAYEES,
      ).stage,
    ).toBe('post');
    const { id: _id, ...proposed } = scoped;
    expect(ruleToWrite([scoped], proposed, TRANSFER_PAYEES).rule).toEqual(
      scoped,
    );
  });

  it('pulls a post-stage transfer rule back to pre when amending it', () => {
    const existing = transferEntity('post');
    const proposed = {
      ...transferRule(
        mkRow({ transferAccountId: 'a-savings' }),
        'p-transfer-savings',
        isPattern('Demo Coffee Shop Downtown'),
      ),
      actions: [
        { op: 'set' as const, field: 'payee', value: 'p-transfer-checking' },
      ],
    };

    const { method, rule } = ruleToWrite([existing], proposed, TRANSFER_PAYEES);
    expect(method).toBe('rule-update');
    expect(rule.stage).toBe('pre');
  });
});

describe('the warning about coexisting payee rules', () => {
  it('finds every vendor payee rule, whatever its action value', () => {
    const exact: RuleEntity = {
      id: 'rule-exact',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [
        { op: 'is', field: 'imported_payee', value: 'demo coffee shop' },
      ],
      actions: [{ op: 'set', field: 'payee', value: 'p-other' }],
    };
    const broad: RuleEntity = {
      id: 'rule-broad',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [
        { op: 'contains', field: 'imported_payee', value: 'Coffee' },
      ],
      actions: [{ op: 'set', field: 'payee_name', value: 'A New Payee' }],
    };

    // An exact `is` must equal the raw vendor; a substring matches.
    expect(
      payeeRulesCoveringVendor([exact], 'Demo Coffee Shop Downtown'),
    ).toEqual([]);
    expect(payeeRulesCoveringVendor([exact], 'Demo Coffee Shop')).toEqual([
      exact,
    ]);
    expect(
      payeeRulesCoveringVendor([exact, broad], 'DEMO COFFEE SHOP DOWNTOWN'),
    ).toEqual([broad]);
    expect(
      payeeRulesCoveringVendor([exact, broad], 'Demo Coffee Shop'),
    ).toEqual([exact, broad]);
  });

  it('ignores a rule with no payee action', () => {
    const rule: RuleEntity = {
      id: 'rule-category',
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [
        { op: 'is', field: 'imported_payee', value: 'Demo Coffee Shop' },
      ],
      actions: [{ op: 'set', field: 'category', value: 'c-coffee' }],
    };

    expect(payeeRulesCoveringVendor([rule], 'Demo Coffee Shop')).toEqual([]);
  });

  // Pin the mirrored weights from loot-core's `computeScore`. A later
  // review must not silently change the warning when upstream changes
  // its ranking.
  it('pins the mirrored rank scores', () => {
    const conditions = (ops: string[]) => ({
      conditions: ops.map(op => ({ op })),
    });
    expect(rankScore(conditions(['is', 'is']))).toBe(40); // 10+10, doubled
    expect(rankScore(conditions(['is', 'contains']))).toBe(10); // 10+0
    expect(rankScore(conditions(['contains']))).toBe(0);
    expect(rankScore(conditions(['oneOf']))).toBe(18); // 9, doubled
  });

  const transfer = transferRule(
    mkRow({ transferAccountId: 'a-savings' }),
    'p-transfer-savings',
    isPattern('Demo Coffee Shop Downtown'),
  );

  function payeeRule(
    stage: RuleEntity['stage'],
    op: 'is' | 'contains' | 'oneOf' = 'is',
  ): RuleEntity {
    return {
      id: 'rule-payee',
      stage,
      conditionsOp: 'and',
      conditions: [{ op, field: 'imported_payee', value: 'Demo Coffee' }],
      actions: [{ op: 'set', field: 'payee', value: 'p-coffee' }],
    };
  }

  it('says the transfer wins when it ranks later within the same stage', () => {
    // Transfer: account `is` + imported_payee `is` → score (10+10)*2 = 40.
    // The one-condition vendor rule scores 20, so the transfer acts last.
    expect(payeeRuleWinsOverTransfer(payeeRule('pre', 'is'), transfer)).toBe(
      'transfer',
    );
  });

  it('says the payee rule wins when its `is` outranks a contains transfer', () => {
    // A `contains` transfer scores 10, below the vendor rule's 20.
    const containsTransfer = {
      ...transfer,
      conditions: [
        transfer.conditions[0],
        { ...transfer.conditions[1], op: 'contains' as const },
      ],
    };
    expect(
      payeeRuleWinsOverTransfer(payeeRule('pre', 'is'), containsTransfer),
    ).toBe('payee');
  });

  it('says a later stage wins regardless of score', () => {
    expect(
      payeeRuleWinsOverTransfer(payeeRule('post', 'contains'), transfer),
    ).toBe('payee');
    expect(payeeRuleWinsOverTransfer(payeeRule(null, 'is'), transfer)).toBe(
      'payee',
    );
  });

  it('is undecided on an equal stage and score, since the offered rule has no id', () => {
    // Upstream breaks a tie by rule id. The transfer has not been created
    // yet, so there is no id to compare — the warning must not claim a
    // winner it cannot know.
    // One `is` condition scores 20 — the same as the payee rule.
    const oneConditionTransfer = {
      ...transfer,
      conditions: [transfer.conditions[1]],
    };
    expect(
      payeeRuleWinsOverTransfer(payeeRule('pre', 'is'), oneConditionTransfer),
    ).toBe('undecided');
  });

  it('takes the latest-running rule when several payee rules match', () => {
    const early = payeeRule('pre', 'contains'); // score 0
    const late = payeeRule('post', 'contains'); // later stage, wins
    expect(coexistingPayeeRuleOutcome([early, late], transfer)).toBe('payee');
    expect(coexistingPayeeRuleOutcome([late, early], transfer)).toBe('payee');
    // Both lose to the transfer's score 40.
    expect(
      coexistingPayeeRuleOutcome(
        [payeeRule('pre', 'is'), payeeRule('pre', 'contains')],
        transfer,
      ),
    ).toBe('transfer');
  });

  it('stays undecided when the best matching payee rule ties', () => {
    const tied = payeeRule('pre'); // score 20
    const transferWithOneCondition = {
      ...transfer,
      conditions: [transfer.conditions[1]], // score 20
    };
    expect(
      coexistingPayeeRuleOutcome(
        [payeeRule('pre', 'contains'), tied],
        transferWithOneCondition,
      ),
    ).toBe('undecided');
  });
});

describe('ruleAppliesToRaw', () => {
  const row = { accountId: 'a-1', payeeRaw: 'Demo Coffee Shop Downtown' };

  function rule(
    conditions: RuleEntity['conditions'],
    conditionsOp: RuleEntity['conditionsOp'] = 'and',
  ): RuleEntity {
    return {
      id: 'rule-1',
      stage: null,
      conditionsOp,
      conditions,
      actions: [{ op: 'set', field: 'payee', value: 'p-coffee' }],
    };
  }

  it('matches an exact vendor condition case-insensitively', () => {
    expect(
      ruleAppliesToRaw(
        rule([
          {
            op: 'is',
            field: 'imported_payee',
            value: 'demo coffee shop downtown',
          },
        ]),
        row,
      ),
    ).toBe(true);
  });

  it('matches a contains condition whose value is a substring', () => {
    expect(
      ruleAppliesToRaw(
        rule([{ op: 'contains', field: 'imported_payee', value: 'COFFEE' }]),
        row,
      ),
    ).toBe(true);
  });

  it('does not match a contains condition whose value is not a substring', () => {
    expect(
      ruleAppliesToRaw(
        rule([{ op: 'contains', field: 'imported_payee', value: 'Tea' }]),
        row,
      ),
    ).toBe(false);
  });

  it('does not try to interpret a matches condition', () => {
    expect(
      ruleAppliesToRaw(
        rule([{ op: 'matches', field: 'imported_payee', value: '^Demo.*$' }]),
        row,
      ),
    ).toBe(false);
  });

  it("matches a transfer rule scoped to the row's account", () => {
    expect(
      ruleAppliesToRaw(
        rule([
          { op: 'is', field: 'account', value: 'a-1', type: 'id' },
          { op: 'is', field: 'imported_payee', value: 'Demo Coffee Shop' },
        ]),
        { accountId: 'a-1', payeeRaw: 'Demo Coffee Shop' },
      ),
    ).toBe(true);
    expect(
      ruleAppliesToRaw(
        rule([
          { op: 'is', field: 'account', value: 'a-1', type: 'id' },
          { op: 'contains', field: 'imported_payee', value: 'Coffee Shop' },
        ]),
        row,
      ),
    ).toBe(true);
  });

  it('does not match a transfer rule scoped to another account', () => {
    expect(
      ruleAppliesToRaw(
        rule([
          { op: 'is', field: 'account', value: 'a-2', type: 'id' },
          { op: 'contains', field: 'imported_payee', value: 'Coffee' },
        ]),
        row,
      ),
    ).toBe(false);
  });

  it('covers no raw vendor when there is no vendor condition', () => {
    expect(
      ruleAppliesToRaw(
        rule([{ op: 'is', field: 'payee', value: 'p-coffee', type: 'id' }]),
        row,
      ),
    ).toBe(false);
  });

  it('does not match a row with an empty vendor string', () => {
    expect(
      ruleAppliesToRaw(
        rule([{ op: 'contains', field: 'imported_payee', value: '' }]),
        { accountId: 'a-1', payeeRaw: '  ' },
      ),
    ).toBe(false);
  });

  it('does not claim a match when a condition it cannot decide is present', () => {
    // A category (or amount, or payee) condition could exclude this row
    // even though the vendor matches. Saying a rule matches when it might
    // not would be worse than saying nothing.
    expect(
      ruleAppliesToRaw(
        rule([
          { op: 'is', field: 'category', value: 'c-coffee', type: 'id' },
          {
            op: 'is',
            field: 'imported_payee',
            value: 'Demo Coffee Shop Downtown',
          },
        ]),
        row,
      ),
    ).toBe(false);
  });

  it('does not claim a match when a vendor operator is unsupported', () => {
    // `isNot` would be TRUE for most rows, but the helper does not
    // interpret it: deciding it from raw data would be guessing. The
    // cast is deliberate — we are testing a shape the type system
    // disallows, to pin that the helper refuses it at runtime too.
    expect(
      ruleAppliesToRaw(
        rule([
          {
            op: 'isNot',
            field: 'imported_payee',
            value: 'Another Vendor',
          } as unknown as RuleConditionEntity,
        ]),
        row,
      ),
    ).toBe(false);
  });

  it('does not claim a match when an account operator is unsupported', () => {
    expect(
      ruleAppliesToRaw(
        rule([
          { op: 'contains', field: 'account', value: 'a-1' },
          { op: 'contains', field: 'imported_payee', value: 'Coffee' },
        ]),
        row,
      ),
    ).toBe(false);
  });

  it('matches an account oneOf whose list contains the row account', () => {
    expect(
      ruleAppliesToRaw(
        rule([
          { op: 'oneOf', field: 'account', value: ['a-2', 'a-1'] },
          { op: 'contains', field: 'imported_payee', value: 'Coffee' },
        ]),
        row,
      ),
    ).toBe(true);
    expect(
      ruleAppliesToRaw(
        rule([
          { op: 'oneOf', field: 'account', value: ['a-2', 'a-3'] },
          { op: 'contains', field: 'imported_payee', value: 'Coffee' },
        ]),
        row,
      ),
    ).toBe(false);
  });

  it('does not claim a match for a nested condition group', () => {
    expect(
      ruleAppliesToRaw(
        rule([
          {
            op: 'is',
            field: 'imported_payee',
            value: 'Demo Coffee Shop Downtown',
            conditionsOp: 'and',
          },
        ]),
        row,
      ),
    ).toBe(false);
  });

  it('evaluates an or rule as true when a decidable condition is true', () => {
    expect(
      ruleAppliesToRaw(
        rule(
          [
            { op: 'is', field: 'account', value: 'a-2' },
            {
              op: 'is',
              field: 'imported_payee',
              value: 'Demo Coffee Shop Downtown',
            },
          ],
          'or',
        ),
        row,
      ),
    ).toBe(true);
    // An undecidable condition cannot be the branch that fires.
    expect(
      ruleAppliesToRaw(
        rule(
          [
            { op: 'is', field: 'category', value: 'c-coffee', type: 'id' },
            { op: 'is', field: 'imported_payee', value: 'Another Vendor' },
          ],
          'or',
        ),
        row,
      ),
    ).toBe(false);
    // An undecidable condition does NOT make an otherwise-true or fail.
    expect(
      ruleAppliesToRaw(
        rule(
          [
            { op: 'is', field: 'category', value: 'c-coffee', type: 'id' },
            {
              op: 'is',
              field: 'imported_payee',
              value: 'Demo Coffee Shop Downtown',
            },
          ],
          'or',
        ),
        row,
      ),
    ).toBe(true);
  });
});
