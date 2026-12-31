import { aqlQuery } from '#server/aql';
import * as db from '#server/db';
import { loadMappings } from '#server/db/mappings';
import { runHandler } from '#server/mutators';
import * as prefs from '#server/prefs';
import { app } from '#server/transactions/import/review/app';
import { clearUndo, undo } from '#server/undo';
import { q } from '#shared/query';

const ACCOUNT = 'acct-1';
const PAYEE = 'payee-1';
const PREF_ID = 'import-review.vendor-map';

type RawTransaction = {
  id: string;
  account: string;
  date: string;
  amount: number;
  payee: string | null;
  category: string | null;
  notes: string | null;
  is_parent: boolean;
  is_child: boolean;
  parent_id: string | null;
  imported_id: string | null;
  reconciled: boolean;
};

async function allTransactions(): Promise<RawTransaction[]> {
  const { data } = await aqlQuery(
    q('transactions').select('*').options({ splits: 'all' }),
  );
  return Array.isArray(data) ? (data as RawTransaction[]) : [];
}

async function transactionById(
  id: string,
): Promise<RawTransaction | undefined> {
  const rows = await allTransactions();
  return rows.find(row => row.id === id);
}

async function aliveChildren(parentId: string): Promise<RawTransaction[]> {
  const rows = await allTransactions();
  return rows.filter(row => row.parent_id === parentId);
}

async function alivePayeesNamed(name: string) {
  const rows = await db.getPayees();
  return rows.filter(row => row.name.toLowerCase() === name.toLowerCase());
}

async function prefValue(id: string): Promise<string | undefined> {
  const row = await db.first<{ value: string }>(
    'SELECT value FROM preferences WHERE id = ?',
    [id],
  );
  return row?.value;
}

function apply(
  args: Parameters<(typeof app.handlers)['import-review-apply']>[0],
) {
  return runHandler(app.handlers['import-review-apply'], args);
}

beforeEach(async () => {
  await global.emptyDatabase()();
  clearUndo();
  await prefs.loadPrefs();
  await loadMappings();
  await db.insertAccount({ id: ACCOUNT, name: 'Demo Checking' });
  await db.insertPayee({ id: PAYEE, name: 'Demo Vendor' });
  await db.insertCategoryGroup({ id: 'group-1', name: 'Group' });
  await db.insertCategory({
    id: 'cat-1',
    name: 'Groceries',
    cat_group: 'group-1',
  });
  await db.insertCategory({
    id: 'cat-2',
    name: 'Household',
    cat_group: 'group-1',
  });
});

describe('import-review-apply', () => {
  it('applies updates, splits, a new payee, an import and prefs as one undo', async () => {
    await db.insertTransaction({
      id: 'txn-edit',
      account: ACCOUNT,
      date: '2026-09-01',
      amount: -2000,
      payee: PAYEE,
      category: 'cat-1',
      notes: 'old note',
    });
    await db.insertTransaction({
      id: 'txn-split',
      account: ACCOUNT,
      date: '2026-09-07',
      amount: -2500,
      payee: PAYEE,
      category: 'cat-1',
      notes: 'split notes',
    });
    await db.update('preferences', { id: PREF_ID, value: 'old' });

    const result = await apply({
      accountId: ACCOUNT,
      updates: [
        {
          update: {
            id: 'txn-edit',
            notes: 'edited note',
            amount: -3000,
          },
          payeeNameToCreate: 'Brand New Payee',
        },
      ],
      splits: [
        {
          parentId: 'txn-split',
          legs: [
            { amountCents: -1500, categoryId: 'cat-1' },
            { amountCents: -1000, categoryId: 'cat-2' },
          ],
          targetCents: -2500,
          isTransfer: false,
          date: '2026-09-09',
          importedId: 'FITID-SPLIT',
        },
      ],
      transactions: [
        {
          account: ACCOUNT,
          date: '2026-09-10',
          amount: -1200,
          imported_payee: 'Fresh Vendor',
          imported_id: 'FITID-NEW',
          payee_name: 'Fresh Payee',
        },
      ],
      prefs: { [PREF_ID]: 'new' },
    });

    expect(result.errors).toEqual([]);
    expect(result.didChange).toBe(true);
    expect(result.added).toHaveLength(1);

    const createdPayees = await alivePayeesNamed('Brand New Payee');
    expect(createdPayees).toHaveLength(1);

    const edited = await transactionById('txn-edit');
    expect(edited).toMatchObject({
      amount: -3000,
      notes: 'edited note',
      payee: createdPayees[0].id,
    });

    const splitParent = await transactionById('txn-split');
    expect(splitParent).toMatchObject({
      amount: -2500,
      date: '2026-09-09',
      category: null,
      imported_id: 'FITID-SPLIT',
    });
    expect(splitParent?.is_parent).toBe(true);
    const splitLegs = await aliveChildren('txn-split');
    expect(splitLegs.map(leg => leg.amount).sort((a, b) => a - b)).toEqual([
      -1500, -1000,
    ]);
    expect(splitLegs.map(leg => leg.category).sort()).toEqual([
      'cat-1',
      'cat-2',
    ]);
    expect(splitLegs.every(leg => leg.date === '2026-09-09')).toBe(true);

    const rows = await allTransactions();
    const importedRow = rows.find(row => row.imported_id === 'FITID-NEW');
    expect(importedRow).toBeDefined();
    expect(importedRow?.amount).toBe(-1200);
    expect(await prefValue(PREF_ID)).toBe('new');

    await undo();

    const undoneEdit = await transactionById('txn-edit');
    expect(undoneEdit).toMatchObject({
      amount: -2000,
      notes: 'old note',
      payee: PAYEE,
    });

    const undoneSplit = await transactionById('txn-split');
    expect(undoneSplit).toMatchObject({
      amount: -2500,
      date: '2026-09-07',
      category: 'cat-1',
      imported_id: null,
    });
    expect(undoneSplit?.is_parent).toBe(false);
    expect(await aliveChildren('txn-split')).toEqual([]);

    expect(await alivePayeesNamed('Brand New Payee')).toEqual([]);
    expect(await alivePayeesNamed('Fresh Payee')).toEqual([]);

    const afterUndoRows = await allTransactions();
    expect(
      afterUndoRows.find(row => row.imported_id === 'FITID-NEW'),
    ).toBeUndefined();
    expect(await prefValue(PREF_ID)).toBe('old');
  });

  it('creates a payee once when an update and an imported row use the same name', async () => {
    await db.insertTransaction({
      id: 'txn-edit',
      account: ACCOUNT,
      date: '2026-09-01',
      amount: -2000,
      payee: PAYEE,
      notes: 'old note',
    });

    const result = await apply({
      accountId: ACCOUNT,
      updates: [
        {
          update: { id: 'txn-edit', notes: 'edited note' },
          payeeNameToCreate: 'Shared Payee',
        },
      ],
      splits: [],
      transactions: [
        {
          account: ACCOUNT,
          date: '2026-09-10',
          amount: -1200,
          imported_payee: 'Shared Vendor',
          imported_id: 'FITID-SHARED',
          payee_name: 'Shared Payee',
        },
      ],
      prefs: {},
    });

    expect(result.errors).toEqual([]);
    const payees = await alivePayeesNamed('Shared Payee');
    expect(payees).toHaveLength(1);

    const rows = await allTransactions();
    expect(rows.find(row => row.id === 'txn-edit')?.payee).toBe(payees[0].id);
    expect(rows.find(row => row.imported_id === 'FITID-SHARED')?.payee).toBe(
      payees[0].id,
    );
  });

  it('leaves reconciled targets untouched by updates and splits', async () => {
    await db.insertTransaction({
      id: 'txn-locked',
      account: ACCOUNT,
      date: '2026-09-01',
      amount: -2500,
      payee: PAYEE,
      notes: 'locked note',
      reconciled: true,
    });

    const result = await apply({
      accountId: ACCOUNT,
      updates: [
        {
          update: { id: 'txn-locked', notes: 'changed note', amount: -3000 },
          payeeNameToCreate: 'Should Not Exist',
        },
      ],
      splits: [
        {
          parentId: 'txn-locked',
          legs: [
            { amountCents: -1500, categoryId: 'cat-1' },
            { amountCents: -1000, categoryId: 'cat-2' },
          ],
          targetCents: -2500,
          isTransfer: false,
        },
      ],
      transactions: [],
      prefs: {},
    });

    expect(result.errors).toEqual([]);
    expect(result.didChange).toBe(false);
    expect(result.added).toEqual([]);
    expect(result.updated).toEqual([]);

    const locked = await transactionById('txn-locked');
    expect(locked).toMatchObject({
      amount: -2500,
      notes: 'locked note',
    });
    expect(locked?.is_parent).toBe(false);
    expect(await aliveChildren('txn-locked')).toEqual([]);
    expect(await alivePayeesNamed('Should Not Exist')).toEqual([]);
  });

  it('writes nothing and returns the code when a split is invalid', async () => {
    await db.insertTransaction({
      id: 'txn-edit',
      account: ACCOUNT,
      date: '2026-09-01',
      amount: -2000,
      payee: PAYEE,
      notes: 'old note',
    });
    await db.insertTransaction({
      id: 'txn-split',
      account: ACCOUNT,
      date: '2026-09-07',
      amount: -2500,
      payee: PAYEE,
    });

    const result = await apply({
      accountId: ACCOUNT,
      updates: [
        {
          update: { id: 'txn-edit', notes: 'edited note' },
          payeeNameToCreate: 'Should Not Exist',
        },
      ],
      splits: [
        {
          parentId: 'txn-split',
          legs: [
            { amountCents: -1500, categoryId: 'cat-1' },
            { amountCents: -1000, categoryId: 'cat-2' },
          ],
          targetCents: -3000,
          isTransfer: false,
        },
      ],
      transactions: [
        {
          account: ACCOUNT,
          date: '2026-09-10',
          amount: -1200,
          imported_payee: 'Fresh Vendor',
          imported_id: 'FITID-NEW',
        },
      ],
      prefs: { [PREF_ID]: 'new' },
    });

    expect(result.didChange).toBe(false);
    expect(result.added).toEqual([]);
    expect(result.updated).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].code).toBe('SPLIT-004');

    expect(await transactionById('txn-edit')).toMatchObject({
      notes: 'old note',
    });
    expect(await aliveChildren('txn-split')).toEqual([]);
    expect(await alivePayeesNamed('Should Not Exist')).toEqual([]);
    const rows = await allTransactions();
    expect(rows.find(row => row.imported_id === 'FITID-NEW')).toBeUndefined();
    expect(await prefValue(PREF_ID)).toBeUndefined();
  });

  it('reports an import error, skips prefs and lets one undo reverse earlier writes', async () => {
    await db.insertTransaction({
      id: 'txn-edit',
      account: ACCOUNT,
      date: '2026-09-01',
      amount: -2000,
      payee: PAYEE,
      notes: 'old note',
    });
    await db.update('preferences', { id: PREF_ID, value: 'old' });

    const result = await apply({
      accountId: ACCOUNT,
      updates: [
        {
          update: { id: 'txn-edit', notes: 'edited note' },
          payeeNameToCreate: 'Earlier Payee',
        },
      ],
      splits: [],
      transactions: [
        {
          account: ACCOUNT,
          date: '2026-09-10',
          amount: -25.5,
          imported_payee: 'Broken Vendor',
          imported_id: 'FITID-BROKEN',
        },
      ],
      prefs: { [PREF_ID]: 'new' },
    });

    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].message).toMatch(/integer/i);
    expect(result.didChange).toBe(true);
    expect(result.added).toEqual([]);
    expect(result.updated).toEqual([]);
    expect(await prefValue(PREF_ID)).toBe('old');

    expect(await transactionById('txn-edit')).toMatchObject({
      notes: 'edited note',
    });
    expect(await alivePayeesNamed('Earlier Payee')).toHaveLength(1);

    await undo();

    expect(await transactionById('txn-edit')).toMatchObject({
      notes: 'old note',
    });
    expect(await alivePayeesNamed('Earlier Payee')).toEqual([]);
    expect(await prefValue(PREF_ID)).toBe('old');
  });

  it('moves the legs of a split parent when only its date is updated', async () => {
    await db.insertTransaction({
      id: 'txn-split',
      account: ACCOUNT,
      date: '2026-09-07',
      amount: -2500,
      payee: PAYEE,
      is_parent: true,
    });
    await db.insertTransaction({
      id: 'leg-1',
      account: ACCOUNT,
      date: '2026-09-07',
      amount: -1500,
      category: 'cat-1',
      is_child: true,
      parent_id: 'txn-split',
      sort_order: -1,
    });
    await db.insertTransaction({
      id: 'leg-2',
      account: ACCOUNT,
      date: '2026-09-07',
      amount: -1000,
      category: 'cat-2',
      is_child: true,
      parent_id: 'txn-split',
      sort_order: -2,
    });

    const result = await apply({
      accountId: ACCOUNT,
      updates: [{ update: { id: 'txn-split', date: '2026-09-15' } }],
      splits: [],
      transactions: [],
      prefs: {},
    });

    expect(result.errors).toEqual([]);
    expect(result.didChange).toBe(true);
    expect((await transactionById('txn-split'))?.date).toBe('2026-09-15');
    expect((await transactionById('leg-1'))?.date).toBe('2026-09-15');
    expect((await transactionById('leg-2'))?.date).toBe('2026-09-15');
  });

  it('applies a split and other edits of the same transaction together', async () => {
    await db.insertTransaction({
      id: 'txn-split',
      account: ACCOUNT,
      date: '2026-09-07',
      amount: -2500,
      payee: PAYEE,
      is_parent: true,
    });
    for (const [id, amount] of [
      ['leg-1', -1000],
      ['leg-2', -1000],
      ['leg-3', -500],
    ] as const) {
      await db.insertTransaction({
        id,
        account: ACCOUNT,
        date: '2026-09-07',
        amount,
        is_child: true,
        parent_id: 'txn-split',
      });
    }

    const result = await apply({
      accountId: ACCOUNT,
      updates: [
        {
          update: { id: 'txn-split', date: '2026-09-15', notes: 'edited note' },
        },
      ],
      splits: [
        {
          parentId: 'txn-split',
          legs: [
            { amountCents: -1500, categoryId: 'cat-1' },
            { amountCents: -1000, categoryId: 'cat-2' },
          ],
          targetCents: -2500,
          isTransfer: false,
          date: '2026-09-15',
        },
      ],
      transactions: [],
      prefs: {},
    });

    expect(result.errors).toEqual([]);
    expect(await transactionById('txn-split')).toMatchObject({
      date: '2026-09-15',
      notes: 'edited note',
      amount: -2500,
    });
    const legs = await aliveChildren('txn-split');
    expect(legs).toHaveLength(2);
    expect(legs.every(leg => leg.date === '2026-09-15')).toBe(true);
  });

  it('does not create a payee twice when a failed import is retried', async () => {
    await db.insertTransaction({
      id: 'txn-edit',
      account: ACCOUNT,
      date: '2026-09-01',
      amount: -2000,
      payee: PAYEE,
    });
    const args = {
      accountId: ACCOUNT,
      updates: [
        { update: { id: 'txn-edit' }, payeeNameToCreate: 'Earlier Payee' },
      ],
      splits: [],
      prefs: {},
    };
    const row = {
      account: ACCOUNT,
      date: '2026-09-10',
      imported_id: 'FITID-1',
    };

    const failed = await apply({
      ...args,
      transactions: [{ ...row, amount: -25.5 }],
    });
    expect(failed.errors).toHaveLength(1);

    const retried = await apply({
      ...args,
      transactions: [{ ...row, amount: -2550 }],
    });
    expect(retried.errors).toEqual([]);
    const payees = await alivePayeesNamed('Earlier Payee');
    expect(payees).toHaveLength(1);
    expect((await transactionById('txn-edit'))?.payee).toBe(payees[0].id);
  });

  it('undoes the first import, whose preference did not exist before', async () => {
    const result = await apply({
      accountId: ACCOUNT,
      updates: [],
      splits: [],
      transactions: [
        {
          account: ACCOUNT,
          date: '2026-09-10',
          amount: -1200,
          imported_payee: 'Fresh Vendor',
          imported_id: 'FITID-NEW',
        },
      ],
      prefs: { [PREF_ID]: 'new' },
    });
    expect(result.errors).toEqual([]);
    expect(await prefValue(PREF_ID)).toBe('new');

    await undo();

    expect(await allTransactions()).toEqual([]);
    expect(await prefValue(PREF_ID)).toBe('');
  });
});
