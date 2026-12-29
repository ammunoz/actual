/**
 * Finds the transactions that are ALREADY in the budget.
 *
 * The review has to know which of its rows correspond to a transaction the
 * budget already holds, because Actual's import UPDATE path keeps the
 * existing value (`existing.payee || trans.payee`) and throws the user's
 * edit away. A row that is already in the budget is therefore updated
 * directly, through `import-review-apply`, and the transaction's id is what
 * makes that possible.
 *
 * The obvious way to learn that is to ask the import preview, and the
 * review used to do exactly that. It does not work:
 *
 *   Upstream's preview reports the matched transaction ONLY when the
 *   matched row's fields DIFFER from it
 *   (`packages/loot-core/src/server/accounts/sync.ts`: a match whose
 *   fields did not change is reported as `{ ignored: true }`, with no
 *   `existing` at all).
 *
 * A file that is imported a second time matches its own transactions
 * exactly, so the preview reports nothing — and every feature that
 * depended on the preview's answer silently did nothing. A user's edit to
 * an already-imported transaction was discarded, and the review said the
 * import succeeded.
 *
 * So the review asks the budget DIRECTLY, using the FITID — the bank's own
 * transaction id — which is the key Actual's matching pass uses first
 * (`SELECT * FROM v_transactions WHERE imported_id = ? AND account = ?`).
 *
 * The account is part of the question, not an afterthought: a FITID is
 * only unique WITHIN an account, and a transaction in another account
 * that happens to share a FITID is a different transaction entirely.
 * Matching it would edit the wrong row. So the lookup is scoped to the
 * account the rows go into, and each row is matched against its OWN
 * account.
 *
 * This file is the only place in the feature that knows how that question
 * is asked. The mapping from a transaction id to the rows it belongs to is
 * pure, so it can be tested without a budget.
 */

import { rowKey } from '@actual-app/core/server/transactions/import/review/index';
import type { PreviewDecision } from '@actual-app/core/server/transactions/import/review/index';
import { q } from '@actual-app/core/shared/query';

import { aqlQuery } from '#queries/aqlQuery';

/**
 * A row of the review, as far as the lookup is concerned.
 */
export type LookupRow = {
  /** The bank's transaction id, when the file supplied one. */
  importedId?: string | undefined;
  /** The row's key inside the review. */
  previewKey?: string | undefined;
  /**
   * The account the row is imported into.
   *
   * A FITID is only unique within an account, so the match is made
   * against the row's OWN account and never against another's.
   */
  accountId?: string | undefined;
  /** The row's decision, when the caller knows it. */
  decision?: PreviewDecision | undefined;
};

/** A transaction the lookup found, and whether it is reconciled. */
export type ImportedTransaction = {
  id: string;
  reconciled: boolean;
};

/**
 * The transactions the budget already holds, keyed by the account and then
 * by the FITID that found them.
 *
 * A FITID that appears on more than one transaction keeps the FIRST one,
 * which is the row upstream's matching pass takes as well (it selects a
 * single row with `db.first`).
 */
export type ImportedTransactions = ReadonlyMap<
  string,
  ReadonlyMap<string, ImportedTransaction>
>;

/**
 * Ask the budget which transactions already carry one of these FITIDs.
 *
 * The query is scoped to the accounts on purpose: a FITID is only unique
 * WITHIN an account, and a transaction in another account that happens to
 * share a FITID is a different transaction entirely. Matching it would
 * edit the wrong row.
 *
 * An empty list of FITIDs means the file supplied none, and there is
 * nothing to ask: no query is sent.
 */
export async function findImportedTransactions(opts: {
  /** The account the rows go into. */
  accountId: string;
  /** The FITIDs the file supplied. */
  importedIds: readonly string[];
}): Promise<ImportedTransactions> {
  const ids = [...new Set(opts.importedIds.filter(id => id.length > 0))];
  const accounts = opts.accountId ? [opts.accountId] : [];
  if (ids.length === 0 || accounts.length === 0) return new Map();

  // `splits: 'all'` is essential here. The default `inline` shape filters
  // out split PARENTS (`is_parent = 1`), and it is the parent that carries
  // the FITID when an already-imported transaction was turned into a split.
  // Without this option such a transaction is invisible to the lookup and
  // the review silently loses track of it. Children are excluded
  // explicitly: a child is never the transaction the import updates, so a
  // child that somehow carried the FITID must not be picked over its
  // parent by the "first wins" rule below.
  const { data } = await aqlQuery(
    q('transactions')
      .filter({
        account: { $oneof: accounts },
        imported_id: { $oneof: ids },
        is_child: false,
      })
      .select(['id', 'imported_id', 'account', 'reconciled'])
      .options({ splits: 'all' }),
  );

  const found = new Map<string, Map<string, ImportedTransaction>>();
  // The query's own type is `any`, so the rows are narrowed here rather
  // than trusted.
  const rows: unknown[] = Array.isArray(data) ? data : [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const { id, imported_id: importedId, account, reconciled } = row;
    if (typeof id !== 'string' || id.length === 0) continue;
    if (typeof importedId !== 'string' || importedId.length === 0) continue;
    if (typeof account !== 'string' || account.length === 0) continue;
    // Older query mocks and some shapes omit `reconciled` or return it as
    // a number; only an explicit true/1 means the transaction is locked.
    const isReconciled = reconciled === true || reconciled === 1;
    // The first transaction wins, the same way upstream's matching pass
    // takes the first row with that imported id.
    const forAccount =
      found.get(account) ?? new Map<string, ImportedTransaction>();
    if (!forAccount.has(importedId)) {
      forAccount.set(importedId, { id, reconciled: isReconciled });
    }
    found.set(account, forAccount);
  }
  return found;
}

/**
 * Narrow a value to a record, so its fields can be read one at a time.
 *
 * The query's own type is `any`, so the rows it returns are checked here
 * rather than trusted.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Pure: the transaction each row is already in the budget as, keyed by the
 * row's key.
 *
 * A FITID that appears on MORE THAN ONE row of the file is ambiguous: both
 * rows would point at the same transaction, and updating it once per row
 * would apply the second row's edits to the first row's transaction.
 *
 * Such rows are still left to the ordinary import UNLESS the user edited
 * one of them. An edit sent down the import's ordinary update path is
 * silently discarded (`existing.payee || trans.payee`), so the FIRST
 * edited row in file order is matched and applied directly, through
 * `import-review-apply`. Every other row with that FITID keeps the ordinary
 * path. Rows the user did not edit are never matched here: a clean
 * re-import of the same file must not rewrite the budget.
 *
 * The caller passes the edited row keys, and optionally the keys that are
 * ELIGIBLE to be written, because matching normally happens BEFORE the user
 * has edited anything (at parse time), while the decision which duplicate
 * row to apply belongs to the APPLY step. Passing them in keeps this
 * function pure and lets the caller recompute the match with its live edits
 * and decisions. A dropped row, or one the gate holds for a reason other
 * than the duplicate flag, is not eligible and cannot block a later edited
 * row from being chosen.
 *
 * The ambiguity is per ACCOUNT: two rows with the same FITID in two
 * different accounts are two different transactions, and neither is
 * ambiguous.
 */
export function matchRowsToTransactions(
  rows: readonly LookupRow[],
  imported: ImportedTransactions,
  opts?: {
    editedRowKeys?: ReadonlySet<string>;
    /** Rows the apply step may write. Absent means every edited row. */
    eligibleRowKeys?: ReadonlySet<string>;
  },
): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (!row.importedId) continue;
    const key = ambiguityKey(row.accountId, row.importedId);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const matched = new Map<string, string>();
  // One duplicated FITID may update only one row of the file: the first
  // edited one. Every later edited row is left to the ordinary import and
  // reported to the user afterwards.
  const claimed = new Set<string>();
  for (const row of rows) {
    const importedId = row.importedId;
    if (!importedId) continue;
    const key = ambiguityKey(row.accountId, importedId);
    const transaction = imported.get(row.accountId ?? '')?.get(importedId);
    if (!transaction) continue;
    const transactionId = transaction.id;
    if (counts.get(key) === 1) {
      matched.set(rowKey(row), transactionId);
      continue;
    }
    const rowKeyValue = rowKey(row);
    if (!opts?.editedRowKeys?.has(rowKeyValue)) continue;
    // A dropped or otherwise held row is not a candidate: it must not
    // claim the match and leave a later eligible edit unapplied.
    if (opts?.eligibleRowKeys && !opts.eligibleRowKeys.has(rowKeyValue)) {
      continue;
    }
    if (claimed.has(key)) continue;
    claimed.add(key);
    matched.set(rowKey(row), transactionId);
  }
  return matched;
}

/**
 * Pure: the rows whose FITID maps to a reconciled transaction in the row's
 * own account.
 *
 * Duplicates are included: a reconciled FITID locks every row that repeats
 * it, even though `matchRowsToTransactions` leaves duplicate rows unmatched.
 */
export function lockedRowKeys(
  rows: readonly LookupRow[],
  imported: ImportedTransactions,
): Set<string> {
  const locked = new Set<string>();
  for (const row of rows) {
    const importedId = row.importedId;
    if (!importedId) continue;
    const transaction = imported.get(row.accountId ?? '')?.get(importedId);
    if (transaction?.reconciled) {
      locked.add(rowKey(row));
    }
  }
  return locked;
}

/**
 * Pure: how many edited rows share a transaction id with another row in
 * the file and were not written to the budget.
 *
 * The apply step reports this after a successful import: those rows were
 * deliberately left on the ordinary path, where Actual keeps the existing
 * payee/category and discards the user's edits. Saying so is the difference
 * between a silent loss and a warning the user can act on.
 *
 * A group is every row with the same FITID in the same account — including
 * rows the user dropped, because a dropped row still makes the FITID
 * ambiguous in the FILE. Every edited, non-dropped member of such a group
 * counts unless the apply step wrote it: the first occurrence can itself be
 * an edited-but-held row whose edits are just as lost as a later one's.
 */
export function countUnappliedEditedDuplicates(opts: {
  rows: readonly LookupRow[];
  editedRowKeys: ReadonlySet<string>;
  appliedRowKeys: ReadonlySet<string>;
}): number {
  const counts = new Map<string, number>();
  for (const row of opts.rows) {
    if (!row.importedId) continue;
    const key = ambiguityKey(row.accountId, row.importedId);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  let count = 0;
  for (const row of opts.rows) {
    const importedId = row.importedId;
    if (!importedId) continue;
    // A row the user threw away has no edit to lose, so it must not be
    // counted as a warning about lost work.
    if (row.decision === 'drop') continue;
    if ((counts.get(ambiguityKey(row.accountId, importedId)) ?? 0) <= 1) {
      continue;
    }
    const rowKeyValue = rowKey(row);
    if (
      opts.editedRowKeys.has(rowKeyValue) &&
      !opts.appliedRowKeys.has(rowKeyValue)
    ) {
      count++;
    }
  }
  return count;
}

/**
 * Pure: the key a row's FITID is ambiguous under.
 *
 * The account is part of the key, because a FITID is only unique within
 * one account.
 */
function ambiguityKey(
  accountId: string | undefined,
  importedId: string,
): string {
  return `${accountId ?? ''}\u0000${importedId}`;
}
