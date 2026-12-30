import { logger } from '#platform/server/log';
import { reconcileTransactions } from '#server/accounts/sync';
import { createApp } from '#server/app';
import { aqlQuery } from '#server/aql';
import * as db from '#server/db';
import { TransactionError } from '#server/errors';
import { mutator, withMutatorContext } from '#server/mutators';
import { batchUpdateTransactions } from '#server/transactions';
import { undoable } from '#server/undo';
import { q } from '#shared/query';
import type {
  AccountEntity,
  ImportTransactionEntity,
  TransactionEntity,
} from '#types/models';

import type { PreviewSplitLeg } from './preview/split-primitives';
import {
  buildSplitReconciliation,
  legsOf,
  validateMatchedSplit,
} from './split-reconcile';
import type { SplitTransactionUpdate } from './split-reconcile';

export type ImportReviewTransactionUpdate = Omit<
  Partial<TransactionEntity>,
  'category' | 'payee'
> & {
  id: TransactionEntity['id'];
  category?: string | null;
  payee?: string | null;
};

export type ImportReviewApplyArgs = {
  accountId: AccountEntity['id'];
  /** Direct edits of transactions already in the budget. */
  updates: Array<{
    update: ImportReviewTransactionUpdate;
    payeeNameToCreate?: string;
  }>;
  /** Splits that replace the legs of a transaction already in the budget. */
  splits: Array<{
    parentId: TransactionEntity['id'];
    legs: PreviewSplitLeg[];
    targetCents: number;
    isTransfer: boolean;
    date?: string;
    importedId?: string;
  }>;
  /** Everything else, for the normal import. */
  transactions: ImportTransactionEntity[];
  /** Synced preferences to save with a successful import; null clears one. */
  prefs: Record<string, string | null>;
};

export type ImportReviewApplyResult = {
  added: string[];
  updated: string[];
  errors: { message: string; code?: string }[];
  didChange: boolean;
};

export type ImportReviewHandlers = {
  'import-review-apply': typeof applyImportReview;
};

export const app = createApp<ImportReviewHandlers>();
app.method('import-review-apply', mutator(undoable(applyImportReview)));

async function applyImportReview({
  accountId,
  updates,
  splits,
  transactions,
  prefs,
}: ImportReviewApplyArgs): Promise<ImportReviewApplyResult> {
  // Set before each write, not after: a write that fails can be half done.
  let didChange = false;
  const added: string[] = [];
  const updated: string[] = [];
  const errors: { message: string; code?: string }[] = [];

  try {
    const targetIds = [
      ...new Set([
        ...splits.map(split => split.parentId),
        ...updates.map(({ update }) => update.id),
      ]),
    ];

    const liveTargets = new Map<TransactionEntity['id'], TransactionEntity>();
    if (targetIds.length > 0) {
      const { data } = await aqlQuery(
        q('transactions')
          .filter({ id: { $oneof: targetIds } })
          .select('*')
          // Without grouping, split parents are absent from the result.
          .options({ splits: 'grouped' }),
      );
      const rows = (Array.isArray(data) ? data : []) as TransactionEntity[];
      for (const row of rows) {
        liveTargets.set(row.id, row);
      }
    }

    for (const split of splits) {
      const problem = validateMatchedSplit({
        legs: split.legs,
        targetCents: split.targetCents,
        isTransfer: split.isTransfer,
      });
      if (problem) {
        return {
          added: [],
          updated: [],
          errors: [{ code: problem.code, message: problem.message }],
          didChange: false,
        };
      }
    }

    const survivingSplits = splits.filter(split => {
      const target = liveTargets.get(split.parentId);
      return target !== undefined && !target.reconciled;
    });
    const survivingUpdates = updates.filter(({ update }) => {
      const target = liveTargets.get(update.id);
      return target !== undefined && !target.reconciled;
    });

    // These legs are rewritten with the split, date included.
    const splitParentIds = new Set(survivingSplits.map(s => s.parentId));
    const effectiveUpdates: ImportReviewApplyArgs['updates'] = [];
    for (const entry of survivingUpdates) {
      effectiveUpdates.push(entry);
      const { date } = entry.update;
      if (date === undefined || splitParentIds.has(entry.update.id)) continue;
      const target = liveTargets.get(entry.update.id);
      if (!target) continue;
      for (const leg of legsOf(target)) {
        effectiveUpdates.push({ update: { id: leg.id, date } });
      }
    }

    const payeeIdsByName = new Map<string, string>();
    for (const { payeeNameToCreate } of survivingUpdates) {
      if (
        payeeNameToCreate === undefined ||
        payeeIdsByName.has(payeeNameToCreate)
      ) {
        continue;
      }
      // A retry after a failed import finds the payee the first try created.
      const existing = await db.getPayeeByName(payeeNameToCreate);
      if (existing) {
        payeeIdsByName.set(payeeNameToCreate, existing.id);
        continue;
      }
      didChange = true;
      const id = await db.insertPayee({ name: payeeNameToCreate });
      payeeIdsByName.set(payeeNameToCreate, id);
    }

    const updatesToWrite: ImportReviewTransactionUpdate[] =
      effectiveUpdates.map(({ update, payeeNameToCreate }) => {
        if (payeeNameToCreate === undefined) return update;
        const payee = payeeIdsByName.get(payeeNameToCreate);
        return payee === undefined ? update : { ...update, payee };
      });

    if (survivingSplits.length > 0) {
      const liveCategories = await db.getCategories();
      const liveCategoryIds = new Set(
        liveCategories.map(category => category.id),
      );
      const splitAdded: TransactionEntity[] = [];
      const splitUpdated: SplitTransactionUpdate[] = [];
      const splitDeleted: { id: string }[] = [];
      for (const split of survivingSplits) {
        const parent = liveTargets.get(split.parentId);
        if (!parent) continue;
        const reconciliation = buildSplitReconciliation({
          parent,
          children: legsOf(parent),
          legs: split.legs,
          liveCategoryIds,
          date: split.date,
          importedId: split.importedId,
        });
        splitAdded.push(...reconciliation.added);
        splitUpdated.push(...reconciliation.updated);
        splitDeleted.push(...reconciliation.deleted);
      }
      if (
        splitAdded.length > 0 ||
        splitUpdated.length > 0 ||
        splitDeleted.length > 0
      ) {
        didChange = true;
        await batchUpdateTransactions({
          added: splitAdded,
          // The database accepts null to clear a parent's category, but the
          // entity type does not say so.
          updated: splitUpdated as Partial<TransactionEntity>[],
          deleted: splitDeleted,
        });
      }
    }

    if (updatesToWrite.length > 0) {
      didChange = true;
      // Nullable category and payee are valid columns; the entity type is
      // narrower than the update shape.
      await batchUpdateTransactions({
        updated: updatesToWrite as Partial<TransactionEntity>[],
      });
    }

    if (transactions.length > 0) {
      try {
        const reconciled = await reconcileTransactions(
          accountId,
          transactions,
          {
            isPreview: false,
            payeeNameNormalization: 'title-case',
          },
        );
        added.push(...reconciled.added);
        updated.push(...reconciled.updated);
        if (reconciled.added.length > 0 || reconciled.updated.length > 0) {
          didChange = true;
        }
      } catch (err) {
        if (err instanceof TransactionError) {
          errors.push({ message: err.message });
        } else {
          throw err;
        }
      }
    }

    if (didChange && errors.length === 0) {
      for (const [id, value] of Object.entries(prefs)) {
        await savePref(id, value);
      }
    }
  } catch (err) {
    logger.error('import-review-apply failed', err);
    return {
      added,
      updated,
      errors: [
        ...errors,
        { message: err instanceof Error ? err.message : String(err) },
      ],
      didChange,
    };
  }

  return { added, updated, errors, didChange };
}

async function savePref(id: string, value: string | null) {
  const existing = await db.first<{ id: string }>(
    'SELECT id FROM preferences WHERE id = ?',
    [id],
  );
  if (!existing) {
    // Undo cannot remove a preference, and trying makes the whole undo fail.
    // Creating it empty first, outside the undo, gives undo a value to restore.
    await withMutatorContext({ undoListening: false }, () =>
      db.update('preferences', { id, value: '' }),
    );
  }
  await db.update('preferences', { id, value });
}
