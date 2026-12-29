/**
 * Reconciles a SPLIT that is already in the budget.
 *
 * A split row is sent to Actual's import as a parent plus its legs, and
 * the import's INSERT path creates them. The UPDATE path does not: it
 * writes columns on the parent it matched, and never touches the legs. So
 * re-importing a file whose row the user split leaves the OLD legs in
 * place, and the user's new split is dropped.
 *
 * Upstream's own API solves this with a diff-based update, but the desktop
 * client cannot call the API handlers. Upstream's own desktop UI solves it
 * by editing the split client-side and sending the difference, and that is
 * what this does — with upstream's OWN helpers, so the bookkeeping (a
 * child's account, date and cleared flag come from its parent) stays
 * upstream's business.
 *
 * The legs are matched to the existing legs IN ORDER: the first leg is the
 * first leg, the second is the second, and so on. A leg that is there
 * already is updated rather than replaced, so anything the user put on it
 * — a note, a cleared flag — survives. A leg that is new is created, and a
 * leg that is gone is deleted.
 */

import {
  SplitValidationError,
  validateSplit,
} from '@actual-app/core/server/transactions/import/review/index';
import type { PreviewSplitLeg } from '@actual-app/core/server/transactions/import/review/index';
import { makeChild } from '@actual-app/core/shared/transactions';
import type { TransactionEntity } from '@actual-app/core/types/models';

/**
 * A transaction that has to change.
 *
 * `category` is nullable here even though the entity type does not say
 * so: a leg with no category has to CLEAR the category, and the column is
 * nullable. Upstream's own code sends `category: null` for the same
 * reason (`useTransactionBatchActions`).
 */
export type SplitTransactionUpdate = Omit<
  Partial<TransactionEntity>,
  'category'
> & {
  category?: string | null;
};

/**
 * What has to change for a split to become the legs the review wants.
 *
 * The shape is the one `transactions-batch-update` takes.
 */
export type SplitReconciliation = {
  /** The legs that have to be created. */
  added: TransactionEntity[];
  /** The transactions that have to change: the legs and the parent. */
  updated: SplitTransactionUpdate[];
  /** The legs that have to go. */
  deleted: { id: string }[];
};

/**
 * The legs of a split, in the order they are shown.
 *
 * `sort_order` is what puts them in order, and it counts DOWN: a leg
 * added later is given a LOWER `sort_order` and sorts BEFORE the ones that
 * were there before. The budget reads them back the same way
 * (`ORDER BY sort_order DESC`), so the first leg of a split is the one
 * with the HIGHEST `sort_order`.
 */
function bySortOrder(
  a: Pick<TransactionEntity, 'sort_order'>,
  b: Pick<TransactionEntity, 'sort_order'>,
): number {
  return (b.sort_order ?? 0) - (a.sort_order ?? 0);
}

/**
 * Pure: refuse a matched split whose legs do not add up before it is
 * written to the budget.
 *
 * A matched split is reconciled directly with `transactions-batch-update`,
 * bypassing the import payload's split check — and the reconciliation
 * REWRITES the parent's amount to the legs' sum. Without this guard an
 * unbalanced split would silently change the amount of a transaction that
 * was already in the budget. `targetCents` is the amount the row will hold:
 * the rule's amount when a rule controls it, else the row's effective
 * amount. The transfer check keeps the split/transfer exclusion that the
 * payload enforces for new rows.
 */
export function validateMatchedSplit(opts: {
  legs: readonly PreviewSplitLeg[];
  targetCents: number;
  isTransfer: boolean;
}): SplitValidationError | null {
  if (opts.isTransfer) {
    return new SplitValidationError(
      'SPLIT-006',
      'SPLIT-006: a row cannot be both a transfer and a split',
    );
  }
  return validateSplit(opts.legs, opts.targetCents);
}

/**
 * A split leg's category as it may be written: the chosen id when the
 * budget still has it, otherwise `null`.
 *
 * `null` rather than "no key": upstream's `makeChild` decides
 * inherit-vs-override with `"category" in data`, so a leg must always
 * carry the key or it would inherit the parent's category. Shared by the
 * insert path (`buildApplyPayload`) and the reconciliation below so the
 * two cannot drift apart.
 */
export function liveLegCategory(
  categoryId: string | undefined,
  liveCategoryIds: ReadonlySet<string>,
): string | null {
  return categoryId !== undefined && liveCategoryIds.has(categoryId)
    ? categoryId
    : null;
}

/**
 * Pure: what has to change for a split to become these legs.
 *
 * `parent` is the transaction the row matched, and `children` are the legs
 * it has now — none at all when the transaction is not a split yet.
 */
export function buildSplitReconciliation(opts: {
  /** The transaction the row matched. */
  parent: TransactionEntity;
  /** The legs it has now. */
  children: readonly TransactionEntity[];
  /** The legs the review wants. */
  legs: readonly PreviewSplitLeg[];
  /** Live categories, used to drop a category id that no longer exists. */
  liveCategoryIds: ReadonlySet<string>;
  /** The row's edited date, when the user changed it. */
  date?: string;
  /** The bank's id for the row, recorded on the parent so re-imports dedup. */
  importedId?: string;
}): SplitReconciliation {
  const { parent, legs, date, importedId } = opts;
  const children = [...opts.children].sort(bySortOrder);

  const added: TransactionEntity[] = [];
  const updated: SplitTransactionUpdate[] = [];
  const deleted: { id: string }[] = [];

  legs.forEach((leg, index) => {
    const existing = children[index];
    // A leg without a category says so outright. Upstream's `makeChild`
    // decides inherit-vs-override with `"category" in data`, so leaving
    // the key out would make the leg inherit the parent's category — and
    // a split parent's category is nothing.
    //
    // The legs are RE-NUMBERED, so the order on screen is the order the
    // review shows. A leg that keeps its old number could sort in the
    // wrong place once another leg is gone: the first leg of a split is
    // the one with the highest number, and the numbers count down.
    // A category deleted since it was chosen is dropped, exactly as on
    // the insert path: the dead id would point the leg at nothing.
    const data = {
      amount: leg.amountCents,
      category: liveLegCategory(leg.categoryId, opts.liveCategoryIds),
      sort_order: -(index + 1),
      ...(date ? { date } : {}),
    };

    if (!existing) {
      // makeChild copies the parent's date, so the edited date has to be on
      // the parent passed in: a `date` in `data` is overridden.
      added.push(makeChild(date ? { ...parent, date } : parent, data));
      return;
    }
    updated.push({ id: existing.id, ...data });
  });

  // The legs that are gone: the review has fewer legs than the budget.
  children.slice(legs.length).forEach(child => {
    deleted.push({ id: child.id });
  });

  // The parent itself. A split's parent has no category of its own — the
  // legs carry them — and its amount is the sum of the legs. The error
  // field is cleared: a parent whose legs did not add up is marked with
  // one, and the review has just made them add up.
  const amount = legs.reduce((total, leg) => total + leg.amountCents, 0);
  updated.push({
    id: parent.id,
    amount,
    is_parent: true,
    is_child: false,
    category: null,
    error: null,
    ...(date ? { date } : {}),
    ...(importedId ? { imported_id: importedId } : {}),
  });

  return { added, updated, deleted };
}

/**
 * Pure: the legs of a transaction, in the order they are shown.
 *
 * The budget is asked for the transaction with its legs GROUPED under it
 * (`splits: 'grouped'`), so the legs are on the transaction itself.
 */
export function legsOf(parent: TransactionEntity): TransactionEntity[] {
  return [...(parent.subtransactions ?? [])].sort(bySortOrder);
}
