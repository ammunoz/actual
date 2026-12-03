import { describe, expect, it, vi } from 'vitest';

import { aqlQuery } from '#queries/aqlQuery';

import {
  countUnappliedEditedDuplicates,
  findImportedTransactions,
  matchRowsToTransactions,
} from './already-imported';

vi.mock('#queries/aqlQuery', () => ({
  aqlQuery: vi.fn(),
}));

const mockedAqlQuery = vi.mocked(aqlQuery);

describe('findImportedTransactions', () => {
  it('asks for the transactions that carry the FITIDs, in the account', async () => {
    mockedAqlQuery.mockResolvedValue({
      data: [{ id: 'txn-1', imported_id: 'FITID-1', account: 'acct-1' }],
      dependencies: [],
    });

    await findImportedTransactions({
      accountId: 'acct-1',
      importedIds: ['FITID-1'],
    });

    expect(mockedAqlQuery).toHaveBeenCalledTimes(1);
    const query = mockedAqlQuery.mock.calls[0][0];
    expect(query.state.table).toBe('transactions');
    // Split parents are the rows that carry the FITID of an already
    // imported transaction. The default `inline` shape hides them, so the
    // query has to ask for `all` splits explicitly.
    expect(query.state.tableOptions).toEqual({ splits: 'all' });
    // The account and the FITIDs are ONE filter: the transaction has to
    // be in the account AND carry one of these FITIDs.
    expect(query.state.filterExpressions).toEqual([
      {
        account: { $oneof: ['acct-1'] },
        imported_id: { $oneof: ['FITID-1'] },
        // A child is never what the import updates; only the parent (or
        // an ordinary transaction) may be matched.
        is_child: false,
      },
    ]);
  });

  it('matches an already-imported split parent by its FITID', async () => {
    // A split parent is a transaction of its own: it carries the FITID and
    // has a normal transaction id. With `splits: 'all'` the query returns
    // it, and the id we keep must be the PARENT's id.
    mockedAqlQuery.mockResolvedValue({
      data: [
        {
          id: 'parent-txn',
          imported_id: 'FITID-SPLIT',
          account: 'acct-1',
        },
      ],
      dependencies: [],
    });

    const found = await findImportedTransactions({
      accountId: 'acct-1',
      importedIds: ['FITID-SPLIT'],
    });

    expect(found.get('acct-1')?.get('FITID-SPLIT')).toBe('parent-txn');

    const matched = matchRowsToTransactions(
      [
        {
          previewKey: 'row-0',
          importedId: 'FITID-SPLIT',
          accountId: 'acct-1',
        },
      ],
      found,
    );
    expect(matched.get('row-0')).toBe('parent-txn');
  });

  it('asks for nothing when the file supplied no FITIDs', async () => {
    mockedAqlQuery.mockClear();

    const found = await findImportedTransactions({
      accountId: 'acct-1',
      importedIds: [],
    });

    expect(mockedAqlQuery).not.toHaveBeenCalled();
    expect(found.size).toBe(0);
  });

  it('asks for nothing when there is no account', async () => {
    mockedAqlQuery.mockClear();

    const found = await findImportedTransactions({
      accountId: '',
      importedIds: ['FITID-1'],
    });

    expect(mockedAqlQuery).not.toHaveBeenCalled();
    expect(found.size).toBe(0);
  });

  it('asks once for each distinct FITID', async () => {
    mockedAqlQuery.mockResolvedValue({ data: [], dependencies: [] });

    await findImportedTransactions({
      accountId: 'acct-1',
      importedIds: ['FITID-1', 'FITID-1', 'FITID-2'],
    });

    const query = mockedAqlQuery.mock.calls[0][0];
    expect(query.state.filterExpressions).toEqual([
      {
        account: { $oneof: ['acct-1'] },
        imported_id: { $oneof: ['FITID-1', 'FITID-2'] },
        is_child: false,
      },
    ]);
  });

  it('maps a transaction to the account and the FITID that found it', async () => {
    mockedAqlQuery.mockResolvedValue({
      data: [{ id: 'txn-1', imported_id: 'FITID-1', account: 'acct-1' }],
      dependencies: [],
    });

    const found = await findImportedTransactions({
      accountId: 'acct-1',
      importedIds: ['FITID-1'],
    });

    expect(found.get('acct-1')?.get('FITID-1')).toBe('txn-1');
  });

  it('keeps the first transaction when two carry the same FITID', async () => {
    mockedAqlQuery.mockResolvedValue({
      data: [
        { id: 'txn-1', imported_id: 'FITID-1', account: 'acct-1' },
        { id: 'txn-2', imported_id: 'FITID-1', account: 'acct-1' },
      ],
      dependencies: [],
    });

    const found = await findImportedTransactions({
      accountId: 'acct-1',
      importedIds: ['FITID-1'],
    });

    expect(found.get('acct-1')?.get('FITID-1')).toBe('txn-1');
  });

  it('ignores rows that are not transactions', async () => {
    mockedAqlQuery.mockResolvedValue({
      data: [
        null,
        'nonsense',
        { id: 42, imported_id: 'FITID-1', account: 'acct-1' },
      ],
      dependencies: [],
    });

    const found = await findImportedTransactions({
      accountId: 'acct-1',
      importedIds: ['FITID-1'],
    });

    expect(found.size).toBe(0);
  });
});

describe('matchRowsToTransactions', () => {
  it('matches a row to the transaction its FITID found', () => {
    const matched = matchRowsToTransactions(
      [{ previewKey: 'row-0', importedId: 'FITID-1', accountId: 'acct-1' }],
      new Map([['acct-1', new Map([['FITID-1', 'txn-1']])]]),
    );

    expect(matched.get('row-0')).toBe('txn-1');
  });

  it('never matches a transaction in another account', () => {
    // A FITID is only unique WITHIN an account. The same FITID in another
    // account is a different transaction, and editing it would edit the
    // wrong row.
    const matched = matchRowsToTransactions(
      [{ previewKey: 'row-0', importedId: 'FITID-1', accountId: 'acct-1' }],
      new Map([
        ['acct-1', new Map()],
        ['acct-2', new Map([['FITID-1', 'txn-2']])],
      ]),
    );

    expect(matched.size).toBe(0);
  });

  it('matches the same FITID in two accounts to two transactions', () => {
    const matched = matchRowsToTransactions(
      [
        { previewKey: 'row-0', importedId: 'FITID-1', accountId: 'acct-1' },
        { previewKey: 'row-1', importedId: 'FITID-1', accountId: 'acct-2' },
      ],
      new Map([
        ['acct-1', new Map([['FITID-1', 'txn-1']])],
        ['acct-2', new Map([['FITID-1', 'txn-2']])],
      ]),
    );

    expect(matched.get('row-0')).toBe('txn-1');
    expect(matched.get('row-1')).toBe('txn-2');
  });

  it('leaves a row alone when its FITID is in no transaction', () => {
    const matched = matchRowsToTransactions(
      [{ previewKey: 'row-0', importedId: 'FITID-1', accountId: 'acct-1' }],
      new Map(),
    );

    expect(matched.size).toBe(0);
  });

  it('leaves a row alone when it has no FITID', () => {
    const matched = matchRowsToTransactions(
      [{ previewKey: 'row-0', accountId: 'acct-1' }],
      new Map([['acct-1', new Map([['FITID-1', 'txn-1']])]]),
    );

    expect(matched.size).toBe(0);
  });

  it('leaves an ambiguous FITID alone: two rows would edit one transaction', () => {
    const matched = matchRowsToTransactions(
      [
        { previewKey: 'row-0', importedId: 'SAME', accountId: 'acct-1' },
        { previewKey: 'row-1', importedId: 'SAME', accountId: 'acct-1' },
      ],
      new Map([['acct-1', new Map([['SAME', 'txn-1']])]]),
    );

    expect(matched.size).toBe(0);
  });

  it('does not call a FITID ambiguous when the rows are in different accounts', () => {
    // The same FITID in two accounts is two different transactions, so
    // neither row is ambiguous.
    const matched = matchRowsToTransactions(
      [
        { previewKey: 'row-0', importedId: 'SAME', accountId: 'acct-1' },
        { previewKey: 'row-1', importedId: 'SAME', accountId: 'acct-2' },
      ],
      new Map([
        ['acct-1', new Map([['SAME', 'txn-1']])],
        ['acct-2', new Map([['SAME', 'txn-2']])],
      ]),
    );

    expect(matched.get('row-0')).toBe('txn-1');
    expect(matched.get('row-1')).toBe('txn-2');
  });

  it('matches each row to its own transaction', () => {
    const matched = matchRowsToTransactions(
      [
        { previewKey: 'row-0', importedId: 'FITID-1', accountId: 'acct-1' },
        { previewKey: 'row-1', importedId: 'FITID-2', accountId: 'acct-1' },
      ],
      new Map([
        [
          'acct-1',
          new Map([
            ['FITID-1', 'txn-1'],
            ['FITID-2', 'txn-2'],
          ]),
        ],
      ]),
    );

    expect(matched.get('row-0')).toBe('txn-1');
    expect(matched.get('row-1')).toBe('txn-2');
  });

  it('matches the first EDITED row of a duplicated FITID', () => {
    // The import's update path would throw both edits away. The first
    // edited row is allowed to update the transaction directly; the second
    // keeps the ordinary path so it cannot overwrite that update.
    const rows = [
      { previewKey: 'row-0', importedId: 'SAME', accountId: 'acct-1' },
      { previewKey: 'row-1', importedId: 'SAME', accountId: 'acct-1' },
    ];
    const imported = new Map([['acct-1', new Map([['SAME', 'txn-1']])]]);

    const matched = matchRowsToTransactions(rows, imported, {
      editedRowKeys: new Set(['row-0', 'row-1']),
    });

    expect(matched.get('row-0')).toBe('txn-1');
    expect(matched.has('row-1')).toBe(false);
  });

  it('picks the first edited row in FILE order, not the first row', () => {
    // Only the second row was edited. It is the one whose edit would be
    // lost, so it is the one that gets the match.
    const rows = [
      { previewKey: 'row-0', importedId: 'SAME', accountId: 'acct-1' },
      { previewKey: 'row-1', importedId: 'SAME', accountId: 'acct-1' },
      { previewKey: 'row-2', importedId: 'SAME', accountId: 'acct-1' },
    ];
    const imported = new Map([['acct-1', new Map([['SAME', 'txn-1']])]]);

    const matched = matchRowsToTransactions(rows, imported, {
      editedRowKeys: new Set(['row-1', 'row-2']),
    });

    expect(matched.get('row-1')).toBe('txn-1');
    expect(matched.has('row-0')).toBe(false);
    expect(matched.has('row-2')).toBe(false);
  });

  it('skips a dropped or ineligible edited row when choosing the duplicate', () => {
    // A dropped first edit cannot claim the match: the later eligible edit
    // must be the one applied, or both edits would be lost.
    const rows = [
      {
        previewKey: 'row-0',
        importedId: 'SAME',
        accountId: 'acct-1',
        decision: 'drop' as const,
      },
      { previewKey: 'row-1', importedId: 'SAME', accountId: 'acct-1' },
    ];
    const imported = new Map([['acct-1', new Map([['SAME', 'txn-1']])]]);

    const matched = matchRowsToTransactions(rows, imported, {
      editedRowKeys: new Set(['row-0', 'row-1']),
      eligibleRowKeys: new Set(['row-1']),
    });

    expect(matched.has('row-0')).toBe(false);
    expect(matched.get('row-1')).toBe('txn-1');
  });

  it('leaves a duplicated FITID alone when no row was edited', () => {
    // A clean re-import of the same file must not rewrite the budget.
    const rows = [
      { previewKey: 'row-0', importedId: 'SAME', accountId: 'acct-1' },
      { previewKey: 'row-1', importedId: 'SAME', accountId: 'acct-1' },
    ];
    const imported = new Map([['acct-1', new Map([['SAME', 'txn-1']])]]);

    expect(
      matchRowsToTransactions(rows, imported, {
        editedRowKeys: new Set(),
      }).size,
    ).toBe(0);
    // The old call shape (no edits at all) behaves the same way.
    expect(matchRowsToTransactions(rows, imported).size).toBe(0);
  });

  it('never matches a duplicate that found no transaction', () => {
    const rows = [
      { previewKey: 'row-0', importedId: 'SAME', accountId: 'acct-1' },
      { previewKey: 'row-1', importedId: 'SAME', accountId: 'acct-1' },
    ];

    expect(
      matchRowsToTransactions(rows, new Map(), {
        editedRowKeys: new Set(['row-0']),
      }).size,
    ).toBe(0);
  });
});

describe('countUnappliedEditedDuplicates', () => {
  const rows = [
    { previewKey: 'row-0', importedId: 'SAME', accountId: 'acct-1' },
    { previewKey: 'row-1', importedId: 'SAME', accountId: 'acct-1' },
    { previewKey: 'row-2', importedId: 'OTHER', accountId: 'acct-1' },
    { previewKey: 'row-3', importedId: 'SAME', accountId: 'acct-2' },
  ];

  it('counts every edited member of a duplicated group that was not applied', () => {
    expect(
      countUnappliedEditedDuplicates({
        rows,
        // row-0 and row-1 share SAME; row-2's FITID is unique; row-3's
        // SAME belongs to another account and is alone there.
        editedRowKeys: new Set(['row-0', 'row-1', 'row-2']),
        appliedRowKeys: new Set(),
      }),
    ).toBe(2);
  });

  it('counts a held first row even when a later row was applied', () => {
    expect(
      countUnappliedEditedDuplicates({
        rows,
        editedRowKeys: new Set(['row-0', 'row-1']),
        appliedRowKeys: new Set(['row-1']),
      }),
    ).toBe(1); // row-0's edit was lost
  });

  it('does not count a row whose FITID is unique in its account', () => {
    expect(
      countUnappliedEditedDuplicates({
        rows,
        editedRowKeys: new Set(['row-0', 'row-1', 'row-3']),
        appliedRowKeys: new Set(['row-0', 'row-1']),
      }),
    ).toBe(0); // row-3 is the only SAME in its own account
  });

  it('counts each repeat when a FITID appears three times', () => {
    const three = [
      { previewKey: 'r0', importedId: 'SAME', accountId: 'acct-1' },
      { previewKey: 'r1', importedId: 'SAME', accountId: 'acct-1' },
      { previewKey: 'r2', importedId: 'SAME', accountId: 'acct-1' },
    ];
    expect(
      countUnappliedEditedDuplicates({
        rows: three,
        editedRowKeys: new Set(['r0', 'r1', 'r2']),
        appliedRowKeys: new Set(['r1']),
      }),
    ).toBe(2); // r0 and r2 are the unapplied edits
  });

  it('scopes repeats to their account', () => {
    // The same FITID in another account is a different transaction.
    expect(
      countUnappliedEditedDuplicates({
        rows,
        editedRowKeys: new Set(['row-3']),
        appliedRowKeys: new Set(),
      }),
    ).toBe(0);
  });

  it('does not count a row the user dropped', () => {
    const dropped = rows.map(row =>
      row.previewKey === 'row-1' ? { ...row, decision: 'drop' as const } : row,
    );
    expect(
      countUnappliedEditedDuplicates({
        rows: dropped,
        editedRowKeys: new Set(['row-0', 'row-1']),
        appliedRowKeys: new Set(),
      }),
    ).toBe(1); // the dropped row is not counted, but row-0's edit is lost
  });

  it('ignores rows that were not edited', () => {
    expect(
      countUnappliedEditedDuplicates({
        rows,
        editedRowKeys: new Set(),
        appliedRowKeys: new Set(),
      }),
    ).toBe(0);
  });
});
