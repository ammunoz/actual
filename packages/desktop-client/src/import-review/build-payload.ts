/**
 * Builds the payload that `transactions-import` receives.
 *
 * This is the single place where the review state becomes an Actual API
 * payload, so every constraint about that API is encoded here rather than
 * scattered across the UI:
 *
 *   - `imported_id` is carried byte-for-byte. It is the dedup key.
 *   - `imported_payee` carries the RAW vendor string, so the user sees what
 *     the bank said and Actual's rule engine (which is keyed on
 *     `imported_payee`) matches against what the bank said.
 *   - `payee` carries the resolved payee ID. It overrides Actual's own
 *     name-based lookup.
 *   - `payee_name` is sent ONLY when we have no payee id, because it is the
 *     only way Actual will create a payee (`resolvePayee` looks the name up
 *     and creates it when the id is absent). When we DO have an id, sending
 *     a name too is redundant.
 *   - A dropped duplicate is sent with `skipTransaction`, not omitted, so it
 *     keeps taking part in Actual's matching pass. Omitting it would let a
 *     later row match against it and change the outcome.
 *   - A row the user edited is NOT sent with `forceAddTransaction`. That flag
 *     routes the row down Actual's ADD path, which creates a SECOND
 *     transaction rather than updating the first. It is how Actual's own
 *     import modal implements "keep both the old and the new transaction",
 *     so it is the wrong tool for "change this transaction's payee".
 *
 *     On the UPDATE path Actual computes `payee: existing.payee ||
 *     trans.payee` and `category: existing.category || trans.category`, so
 *     the EXISTING value wins and the incoming one is discarded. A user's
 *     edit to an already-imported transaction therefore cannot be honoured
 *     through `transactions-import` at all.
 *
 *     The review handles that case separately: the import preview reports
 *     which transaction each row matched, and a row the user edited is
 *     updated directly through `transaction-update`, using that id. See
 *     `buildUpdatePayload`.
 *
 * Pure: it takes the review state and the budget's payee/category lists and
 * returns payloads. No I/O, no React.
 */

import {
  effectiveAmountCents,
  evaluateRow,
  isSplitRow,
  normalizePayeeName,
  outcomeFor,
  rowKey,
  SplitValidationError,
  TransferValidationError,
  validateSplit,
} from '@actual-app/core/server/transactions/import/review/index';
import type {
  ImportPreviewState,
  PreviewRow,
  RowEvaluation,
  TrustLevel,
} from '@actual-app/core/server/transactions/import/review/index';

import {
  effectiveReviewTransferAccountId,
  isRuledTransfer,
} from './rule-effects';
import type { RuleEffects } from './rule-effects';
import { liveLegCategory } from './split-reconcile';
import type {
  ImportReviewTransaction,
  ImportReviewUpdate,
  ReviewPayeeRef,
} from './types';

export type BuildPayloadOpts = {
  /** The budget account the rows are imported into. */
  accountId: string;
  /** Live payees, used to resolve a transfer account and a typed payee name. */
  payees: readonly ReviewPayeeRef[];
  /** Live categories, used to drop a stale category id. */
  categories: readonly { id: string }[];
  /**
   * The rows that are updated in place, keyed by the row's key.
   *
   * These rows are EXCLUDED from the import payload. The import's update
   * path keeps the existing payee, category and notes, so sending them
   * again would undo the edit that was just applied through
   * `transaction-update`.
   */
  updatedRowKeys?: ReadonlySet<string>;
  /**
   * What the budget's rules do to each row, keyed by the row's key.
   *
   * A field a rule controls is sent with the RULE's value, not the user's.
   * The rule's value lands anyway on the insert path — the rule
   * overwrites whatever the payload carries — so this is belt and
   * braces. It matters when the engine does NOT apply the rule: the
   * payload then agrees with what the review showed, instead of carrying
   * a value the user never chose and could not have.
   */
  ruleEffects?: RuleEffects;
};

/**
 * The transfer payee id for an account, if the budget has one. Actual keeps
 * one hidden payee per account for transfers, with `transfer_acct` set to
 * the account id.
 */
function findTransferPayeeId(
  accountId: string,
  payees: readonly ReviewPayeeRef[],
): string | undefined {
  return payees.find(p => p.transfer_acct === accountId)?.id;
}

/**
 * Validate the transfer that will actually be sent, rule effects included.
 *
 * `validateTransferRow` in core reads only `effectiveTransferAccountId` —
 * it cannot see a rule that named a transfer payee. For an unruled row it
 * is the same check; for a ruled row the rule's account is the one that
 * lands, so validation must use that and not the (possibly stale or
 * cleared) edit the user made.
 *
 * A ruled transfer's target has a transfer payee BY CONSTRUCTION (the
 * helper only recognises a payee that carries `transfer_acct`), so the
 * "no transfer payee" error cannot arise for it. The self-transfer guard
 * still applies: a rule must not make the row transfer to its own account.
 */
function validateReviewTransferRow(
  row: PreviewRow,
  accountId: string | undefined,
  liveTransferAccountIds: ReadonlySet<string>,
): TransferValidationError | null {
  if (accountId === undefined) return null;
  if (accountId === row.accountId) {
    return new TransferValidationError(
      'TRANSFER-002',
      'TRANSFER-002: the transfer target is the account the row is in',
    );
  }
  if (liveTransferAccountIds.has(accountId)) return null;
  return new TransferValidationError(
    'TRANSFER-001',
    'TRANSFER-001: the transfer target has no transfer payee',
  );
}

/**
 * The id of an existing payee with this name, if there is one.
 *
 * Used to turn a payee name the user typed into a payee id, so that the
 * user's choice wins over whatever the resolver matched.
 *
 * Two kinds of payee are NOT candidates:
 *
 *   - a TRANSFER payee. Actual creates one per account, with an EMPTY
 *     name, and a transaction on it is a transfer to that account. A
 *     lookup that matched one would turn a row into a transfer to an
 *     arbitrary account.
 *   - an empty name. It is not a payee: a row with no payee name would
 *     match the first empty-named payee in the budget, which is a
 *     transfer payee.
 */
function findPayeeIdByName(
  name: string,
  payees: readonly ReviewPayeeRef[],
): string | undefined {
  const lower = name.trim().toLowerCase();
  if (lower === '') return undefined;
  return payees.find(
    p => p.transfer_acct == null && p.name.trim().toLowerCase() === lower,
  )?.id;
}

/**
 * Pure: build the `transactions-import` payload the review sends to
 * Actual's IMPORT PREVIEW.
 *
 * The preview asks Actual one question: which of these rows match a
 * transaction that is already in the budget? The answer comes back in
 * `updatedPreview`, and it is what lets a user's edit to an
 * already-imported transaction be applied in place.
 *
 * So the preview payload marks NOTHING with `skipTransaction`. Actual skips
 * a marked row BEFORE it reports the match, so a marked row would come back
 * with no correlation at all, and any later edit to it could never be
 * applied in place. The cost of sending every row is that the preview also
 * reports matches for rows the user has dropped; the review simply ignores
 * them.
 *
 * A row that is updated in place is excluded, because the import's update
 * path would undo that edit.
 */
export function buildPreviewPayload(
  state: ImportPreviewState,
  opts: BuildPayloadOpts,
): ImportReviewTransaction[] {
  return buildPayload(state, opts, { markSkipped: false });
}

/**
 * Pure: build the `transactions-import` payload the review sends when the
 * user applies the import.
 *
 * Every row is sent, including the ones that must not land. A row that will
 * not be imported is marked with `skipTransaction`, which makes Actual skip
 * it while still letting it take part in the matching pass. That matters:
 * omitting a row would change what the other rows match against, and the
 * import would not agree with the preview the user reviewed.
 *
 * A row is marked when the gate holds it back:
 *
 *   - the user dropped it,
 *   - the trust level holds it back, and the user did not override that, or
 *   - it is hard-blocked, in which case an override cannot release it
 *     either, because its data is broken.
 *
 * A row the ENGINE cannot accept is not sent at all, in either payload: a
 * row whose date the file did not supply makes the whole import throw,
 * because the matching pass does `subDays(trans.date, 7)` before it looks
 * at `skipTransaction`.
 */
export function buildApplyPayload(
  state: ImportPreviewState,
  opts: BuildPayloadOpts,
): ImportReviewTransaction[] {
  return buildPayload(state, opts, { markSkipped: true });
}

function buildPayload(
  state: ImportPreviewState,
  opts: BuildPayloadOpts,
  config: { markSkipped: boolean },
): ImportReviewTransaction[] {
  const liveCategoryIds = new Set(opts.categories.map(c => c.id));
  const updated = opts.updatedRowKeys ?? new Set<string>();
  const livePayeeNames = new Set(
    opts.payees.map(p => normalizePayeeName(p.name)),
  );
  // The accounts the budget has a transfer payee for. A transfer is sent
  // as that payee, so an account without one cannot be a transfer
  // target.
  const liveTransferAccountIds = new Set(
    opts.payees.map(p => p.transfer_acct).filter((id): id is string => !!id),
  );
  // A rule can make a row a transfer by naming a hidden transfer payee.
  // The gate has to see that too, or `unknown-payee` would still hold a
  // row whose payee the rule already settled.
  const gateOpts = {
    livePayeeNames,
    ...(opts.ruleEffects && {
      isRuledTransfer: isRuledTransfer(opts.ruleEffects, opts.payees),
    }),
  };

  const out: ImportReviewTransaction[] = [];

  for (const row of state.rows) {
    // A row that is updated in place is not sent to the import: the
    // import's update path would keep the existing payee, category and
    // notes and undo the edit.
    if (updated.has(rowKey(row))) continue;

    // A row the engine cannot accept is not sent AT ALL. A row whose date
    // the file did not supply makes the whole import throw, because
    // Actual's matching pass does `subDays(trans.date, 7)` before it looks
    // at `skipTransaction`. Marking the row is not enough: the throw
    // happens first.
    const evaluation = evaluateRow(row, state.trustLevel, gateOpts);
    if (!evaluation.willSend) continue;

    // A row the user DROPPED is still sent so it takes part in the
    // matching pass, but it is marked `skipTransaction` below and never
    // lands. Nothing about its transfer or split can change the budget,
    // so validation that only guards against bad data LANDING would abort
    // the whole apply for a row that was thrown away. Skip it, and do not
    // attach a transfer payee or split legs to the skipped row. A row the
    // gate merely HOLDS is not dropped: its data must still be checked,
    // because an override can release it.
    const isDropped = row.decision === 'drop';

    // For a row that will land, a transfer the budget cannot honour is
    // rejected rather than sent. (A dropped row is exempt: see above.)
    //
    // Without this check the row would fall through to the ordinary
    // payee path below and land as an ordinary transaction with the
    // account's name as its payee — not a transfer, with nothing saying
    // so.
    if (!isDropped) {
      const effectiveTransfer = effectiveReviewTransferAccountId(
        row,
        opts.ruleEffects,
        opts.payees,
      );
      const transferProblem = validateReviewTransferRow(
        row,
        effectiveTransfer,
        liveTransferAccountIds,
      );
      if (transferProblem) {
        throw transferProblem;
      }
    }

    // The payee the user ended up with. A transfer target wins over the
    // ordinary payee: a transfer row is not a payee row.
    //
    // A dropped row carries none: it never lands, so there is no transfer
    // to attach it to.
    const transferAccountId = isDropped
      ? undefined
      : effectiveReviewTransferAccountId(row, opts.ruleEffects, opts.payees);
    const transferPayeeId = transferAccountId
      ? findTransferPayeeId(transferAccountId, opts.payees)
      : undefined;

    // The name to create the payee with, when we do not have an id for it.
    const userPayee = row.edits.payeeCanonical ?? row.payeeCanonical;

    // A stale category id is dropped rather than sent: the apply step is
    // the only component that knows which ids are live.
    //
    // There is no fallback: the resolver does not pick a category, so
    // until the user picks one the row has none, and Actual's own rules
    // decide.
    //
    // A rule's category wins over the user's: the rule controls the
    // field, so the review showed the rule's value, and the payload has
    // to carry the same one.
    const ruled = opts.ruleEffects?.get(rowKey(row));
    const ruledCategoryId = ruled?.get('category');
    const categoryId =
      ruledCategoryId !== undefined
        ? typeof ruledCategoryId.value === 'string' &&
          liveCategoryIds.has(ruledCategoryId.value)
          ? ruledCategoryId.value
          : undefined
        : row.edits.categoryId !== undefined &&
            liveCategoryIds.has(row.edits.categoryId)
          ? row.edits.categoryId
          : undefined;

    // The rule's amount, the rule's date and the rule's notes win over
    // the user's, the same way the category does.
    //
    // The amount is the rule's even on a SPLIT row: the engine writes
    // the rule's amount on the parent whatever the payload says, so the
    // payload agrees with it. The split's legs then no longer add up to
    // it — and the split check below catches that, so the import fails
    // loudly rather than storing a split that does not add up.
    const ruledAmount = ruled?.get('amount');
    const ruledDate = ruled?.get('date');
    const ruledNotes = ruled?.get('notes');
    const amount =
      ruledAmount !== undefined && typeof ruledAmount.value === 'number'
        ? ruledAmount.value
        : effectiveAmountCents(row);
    const date =
      ruledDate !== undefined && typeof ruledDate.value === 'string'
        ? ruledDate.value
        : (row.edits.date ?? row.date);

    const payload: ImportReviewTransaction = {
      account: opts.accountId,
      date,
      amount,
      imported_payee: row.payeeRaw,
      cleared: true,
    };

    if (row.importedId) {
      payload.imported_id = row.importedId;
    }

    // The transient row key travels with the payload so the import preview
    // echoes it back, which is how the review learns which existing
    // transaction each row matched. The leading underscore is what makes
    // Actual's insert path ignore it.
    if (row.previewKey) {
      payload._previewKey = row.previewKey;
    }

    // The payee, in precedence order:
    //
    //   1. a transfer target
    //   2. the payee the USER chose, if they chose one. This has to beat
    //      the resolver's match: `matchedPayeeId` comes from the original
    //      raw payee string and says nothing about what the user picked
    //      afterwards.
    //   3. the payee the resolver matched
    //   4. the canonical name, so Actual creates the payee
    //
    // If a transfer was detected but the budget has no transfer payee for
    // the target account, the row falls through to the name path. Actual
    // creates one payee per account, so this should not happen; when it
    // does, the row lands under the account's name, which is visible to
    // the user rather than silently mis-assigned.
    const userPayeeId =
      row.edits.payeeCanonical !== undefined
        ? findPayeeIdByName(row.edits.payeeCanonical, opts.payees)
        : undefined;

    // A rule's payee wins over the user's: the rule controls the field,
    // so the review showed the rule's payee, and the payload has to
    // carry the same one.
    const ruledPayee = ruled?.get('payee');

    if (ruledPayee !== undefined) {
      if (typeof ruledPayee.value === 'string') {
        payload.payee = ruledPayee.value;
      }
      // A rule that CLEARED the payee leaves the row with none, so
      // neither `payee` nor `payee_name` is sent.
    } else if (transferPayeeId) {
      payload.payee = transferPayeeId;
    } else if (row.edits.payeeCanonical !== undefined) {
      if (userPayeeId) {
        payload.payee = userPayeeId;
      } else {
        // No existing payee has this name: Actual creates it.
        payload.payee_name = row.edits.payeeCanonical;
      }
    } else if (row.matchedPayeeId) {
      payload.payee = row.matchedPayeeId;
    } else if (userPayee) {
      // A transfer the user CLEARED lands here, and the payee is the
      // account's name — because the resolver auto-detected the
      // transfer by matching the vendor string against the account
      // names, so the vendor WAS called that. The row is no longer a
      // transfer, and it lands under an ordinary payee with the
      // vendor's own name.
      //
      // It cannot land back on the transfer payee: that payee's name
      // column is empty (the budget shows the account's name instead),
      // so looking the name up finds nothing and Actual creates an
      // ordinary payee.
      payload.payee_name = userPayee;
    }

    // The parent of a split has NO category: the categories live on the
    // legs, and a parent that carried one would say where the money
    // goes twice.
    //
    // Upstream's `makeChild` decides inherit-vs-override with
    // `"category" in data ? data.category : parent.category`, so a
    // parent's category is what a leg without one would inherit. A split
    // parent with no category is what makes a leg with no category land
    // uncategorized rather than in the parent's place.
    if (categoryId && !isSplitRow(row.edits)) {
      payload.category = categoryId;
    }

    if (ruledNotes !== undefined) {
      if (typeof ruledNotes.value === 'string') {
        payload.notes = ruledNotes.value;
      }
    } else if (row.edits.memo !== undefined) {
      payload.notes = row.edits.memo;
    } else if (row.memo) {
      payload.notes = row.memo;
    }

    // A split carries its categories on the legs. The parent keeps the
    // payee, date, imported_id and notes; the categories live on the legs.
    if (!isDropped && isSplitRow(row.edits) && row.edits.splits) {
      // The split is checked against the row it belongs to before it is
      // sent: the legs have to add up to the amount the row is sent
      // with, and the row cannot be a transfer as well.
      //
      // Upstream does NOT reject an unbalanced split: it stores it and
      // records a `SplitTransactionError` on the parent, which leaves the
      // money in no category at all. Failing loudly here is the only way
      // the user hears about it.
      //
      // The pane refuses to save an invalid split, so this can only fire
      // through a bug — and a bug that quietly unbalances a budget is
      // worse than an import that stops with a message.
      //
      // A row cannot be both a transfer and a split. The domain clears
      // one when the other is set, so this can only fire through a bug —
      // and it is checked here because the row is about to be sent.
      if (
        effectiveReviewTransferAccountId(row, opts.ruleEffects, opts.payees) !==
        undefined
      ) {
        throw new SplitValidationError(
          'SPLIT-006',
          'SPLIT-006: a row cannot be both a transfer and a split',
        );
      }

      // The legs are checked against the amount that is SENT, not the
      // row's own: a rule that sets the amount changes the parent, and
      // the legs have to add up to what the parent will hold.
      const problem = validateSplit(row.edits.splits, amount);
      if (problem) {
        throw new SplitValidationError(
          problem.code,
          `${problem.code}: a split does not fit its row`,
        );
      }

      payload.subtransactions = row.edits.splits.map(leg => {
        // The leg's category is sent even when it is `null`: upstream's
        // `makeChild` decides inherit-vs-override with `"category" in
        // data`, so OMITTING the key makes the leg inherit the parent's
        // category. `null` says "no category" outright.
        const sub: { amount: number; category: string | null } = {
          amount: leg.amountCents,
          category: liveLegCategory(leg.categoryId, liveCategoryIds),
        };
        return sub;
      });
    }

    // A row that must not land is marked rather than omitted, so the
    // matching pass still sees it.
    if (config.markSkipped && !evaluation.willImport) {
      payload.skipTransaction = true;
    }

    out.push(payload);
  }

  return out;
}

/**
 * Pure: whether a chosen duplicate-FITID row may bypass the gate for an
 * in-place update.
 *
 * The `duplicate` flag describes the FILE: two file rows carry the FITID of
 * one budget transaction. It must not stop the one explicit edit that the
 * apply step chose to write, or that edit would silently go down the
 * import's ordinary update path and be discarded. The bypass applies at
 * EVERY trust level — including `paranoid`, where `duplicate` is a `block`
 * — because it never IMPORTS a new row: it only updates the transaction the
 * FITID already found, using the user's own edit.
 *
 * Everything else still holds: a dropped row is never written, a row the
 * engine cannot send is refused, and any OTHER flag whose outcome is `skip`
 * or `block` keeps its veto. Split reconciliation uses this same predicate
 * so it cannot write a row the update path refused.
 */
export function duplicateBypassAllowed(
  row: PreviewRow,
  evaluation: RowEvaluation,
  trustLevel: TrustLevel,
): boolean {
  return (
    row.decision !== 'drop' &&
    evaluation.willSend &&
    evaluation.flags.every(flag => {
      if (flag.kind === 'duplicate') return true;
      const outcome = outcomeFor(flag.kind, trustLevel);
      return outcome !== 'skip' && outcome !== 'block';
    })
  );
}

export type BuildUpdateOpts = {
  /** The budget account the rows belong to. */
  accountId: string;
  /** The transaction each row matched, keyed by the row's key. */
  matchedTransactionIds: ReadonlyMap<string, string>;
  /** Live payees, used to resolve a transfer account and a typed payee name. */
  payees: readonly ReviewPayeeRef[];
  /** Live categories, used to drop a stale category id. */
  categories: readonly { id: string }[];
  /** The rows the user edited, keyed by the row's key. */
  editedRowKeys: ReadonlySet<string>;
  /**
   * Rows whose transaction is reconciled in the budget. They are left to
   * the normal import, which ignores a reconciled match.
   */
  lockedRowKeys?: ReadonlySet<string>;
  /**
   * Edited rows whose FITID repeats one earlier in the file and which were
   * chosen to update the existing transaction.
   *
   * A repeated FITID is flagged `duplicate`, which the gate SKIPs at the
   * default (cautious) trust level. Left alone, that gate would refuse the
   * very update that makes the user's edit survive: the row would go to the
   * import's ordinary path instead, where the existing payee and category
   * win and the edit is discarded. These rows are allowed through the gate
   * ONLY for the direct update. Nothing else about the row is relaxed: a
   * drop, a hard block or another skipping flag still refuses it.
   */
  allowDuplicateEditRowKeys?: ReadonlySet<string>;
  /**
   * What the budget's rules do to each row, keyed by the row's key.
   *
   * A rule that named a transfer payee makes the row a transfer on the
   * update path too; without this the gate would still hold it on
   * `unknown-payee` and the update would carry the wrong payee.
   */
  ruleEffects?: RuleEffects;
};

export type BuildUpdateResult = {
  /** The updates to send, in row order. */
  updates: PendingUpdate[];
};

/**
 * An update that is ready to send, plus anything it is waiting on.
 */
export type PendingUpdate = {
  /** The key of the row this update belongs to. */
  rowKey: string;
  /** The update to send to `transaction-update`. */
  update: ImportReviewUpdate;
  /**
   * The name of a payee that has to exist before the update can be sent.
   *
   * `transaction-update` cannot create a payee from a name: `payee_name` is
   * not a column on the transaction, only the import path resolves it. So
   * when the user names a payee that does not exist yet, the caller has to
   * create it and put its id on the update.
   */
  payeeNameToCreate?: string;
};

/**
 * Pure: build the direct updates for the rows the user edited and that
 * matched an existing transaction.
 *
 * Actual's import UPDATE path computes `payee: existing.payee ||
 * trans.payee` and `category: existing.category || trans.category`, so the
 * existing value wins and the user's edit is discarded. `forceAddTransaction`
 * does not help either: it routes the row down the ADD path and creates a
 * SECOND transaction.
 *
 * So a user's edit to an already-imported transaction is applied directly,
 * through `transaction-update`, using the transaction id the import preview
 * reported.
 *
 * Only the fields the user actually changed are sent. An edit being present
 * is intent: an amount or date edit is sent even when it equals the file's
 * value. When the row carries a bank id it is sent too, so the next import
 * still recognises the transaction.
 *
 * A row the gate holds back is not updated either: an update would write
 * the row the trust level is refusing to import, which would put it in the
 * budget by the back door.
 */
export function buildUpdatePayload(
  state: ImportPreviewState,
  opts: BuildUpdateOpts,
): BuildUpdateResult {
  const liveCategoryIds = new Set(opts.categories.map(c => c.id));
  const livePayeeNames = new Set(
    opts.payees.map(p => normalizePayeeName(p.name)),
  );
  const liveTransferAccountIds = new Set(
    opts.payees.map(p => p.transfer_acct).filter((id): id is string => !!id),
  );
  const gateOpts = {
    livePayeeNames,
    ...(opts.ruleEffects && {
      isRuledTransfer: isRuledTransfer(opts.ruleEffects, opts.payees),
    }),
  };
  const updates: PendingUpdate[] = [];

  for (const row of state.rows) {
    const key = rowKey(row);
    if (opts.lockedRowKeys?.has(key)) continue;
    if (!opts.editedRowKeys.has(key)) continue;

    const transactionId = opts.matchedTransactionIds.get(key);
    // Without the matched transaction's id we cannot update it in place,
    // and forcing an add would duplicate it. Leave it to the import.
    if (!transactionId) continue;

    // The gate holds the row back, so the row does not land. Updating it
    // would put it in the budget anyway.
    //
    // The one exception is a duplicated FITID that the apply step chose
    // for this edit. Its `duplicate` flag is a property of the FILE, not a
    // refusal of THIS write: the row updates the transaction it already
    // belongs to, instead of going through the import's update path where
    // the user's edit would be lost. Every other flag still holds.
    const evaluation = evaluateRow(row, state.trustLevel, gateOpts);
    const duplicateAllowed =
      opts.allowDuplicateEditRowKeys?.has(key) === true &&
      duplicateBypassAllowed(row, evaluation, state.trustLevel);
    if (!evaluation.willImport && !duplicateAllowed) continue;

    // An edit being present is intent: the editors only store one when the
    // user changed the field, and an amount or date set back to the file's
    // value is still the user's choice.
    //
    // Each edit is read into a local so the type narrows, rather than
    // being re-read with a cast.
    const editedAmount = row.edits.amountCents;
    const amountChanged = editedAmount !== undefined;
    const editedDate = row.edits.date;
    const dateChanged = editedDate !== undefined;
    const editedPayee = row.edits.payeeCanonical;
    const payeeChanged = editedPayee !== undefined;
    // The transfer the user chose, compared against what the resolver
    // found.
    //
    // A transfer is a change even when nothing else is: the row's payee
    // IS the transfer, and without this a row whose only edit is the
    // transfer would send no update at all, and the transfer would be
    // dropped silently.
    const editedTransfer = row.edits.transferAccountId;
    const transferChanged =
      editedTransfer !== undefined &&
      editedTransfer !== (row.matchedTransferAccountId ?? '');
    const editedCategory = row.edits.categoryId;
    const editedMemo = row.edits.memo;
    const memoChanged = editedMemo !== undefined;

    // A category the user chose that no longer exists cannot be applied.
    // If that was the only change, there is nothing to write. An empty
    // string is the user clearing the category.
    const liveCategoryId =
      editedCategory !== undefined &&
      editedCategory !== '' &&
      liveCategoryIds.has(editedCategory)
        ? editedCategory
        : undefined;

    // A split's category lives on its legs, not on the parent. The
    // reconciliation runs BEFORE this update loop and clears the parent's
    // category; writing it here would re-categorize the parent and count
    // the money twice. So a split row never sends a category through the
    // update path, and a category-only edit on a split is not a change at
    // all (there is nothing else to send).
    const isSplit = isSplitRow(row.edits);
    const categoryCleared = editedCategory === '' && !isSplit;

    const hasChange =
      amountChanged ||
      dateChanged ||
      payeeChanged ||
      transferChanged ||
      (!isSplit && liveCategoryId !== undefined) ||
      categoryCleared ||
      memoChanged;
    if (!hasChange) continue;

    const update: ImportReviewUpdate = {
      id: transactionId,
      account: opts.accountId,
    };
    if (amountChanged) {
      update.amount = effectiveAmountCents(row);
    }
    if (dateChanged) {
      update.date = editedDate;
    }
    if (row.importedId) {
      update.imported_id = row.importedId;
    }

    let payeeNameToCreate: string | undefined;

    const effectiveTransfer = effectiveReviewTransferAccountId(
      row,
      opts.ruleEffects,
      opts.payees,
    );
    const transferProblem = validateReviewTransferRow(
      row,
      effectiveTransfer,
      liveTransferAccountIds,
    );
    if (transferProblem) {
      throw transferProblem;
    }

    const transferAccountId = effectiveTransfer;
    const transferPayeeId = transferAccountId
      ? findTransferPayeeId(transferAccountId, opts.payees)
      : undefined;

    if (transferPayeeId) {
      update.payee = transferPayeeId;
    } else if (editedPayee !== undefined) {
      // The user chose a payee. If an existing payee has that name, use
      // its id; otherwise the payee has to be created first, which is the
      // caller's job.
      const payeeId = findPayeeIdByName(editedPayee, opts.payees);
      if (payeeId) {
        update.payee = payeeId;
      } else {
        payeeNameToCreate = editedPayee;
      }
    } else if (row.edits.transferAccountId === '') {
      // The user CLEARED a transfer on a row that is already in the
      // budget. The transaction's payee is the transfer payee, and
      // leaving it there would keep the row a transfer.
      //
      // The payee is CLEARED rather than replaced. The transfer that is
      // being cleared is the one the resolver AUTO-DETECTED — a
      // transfer the user set and then cleared leaves the row as it
      // was, and sends no update at all. The resolver matched the
      // ACCOUNT and not a payee, so there is no payee to go back to;
      // creating a payee named after the account would put the money
      // under a vendor that does not exist.
      //
      // Clearing the payee also drops the mirror: upstream's
      // `transfer.onUpdate` sees a transaction with no transfer payee
      // and removes the other side.
      update.payee = null;
    }

    if (categoryCleared) {
      update.category = null;
    } else if (liveCategoryId !== undefined && !isSplit) {
      update.category = liveCategoryId;
    }

    if (editedMemo !== undefined) {
      update.notes = editedMemo;
    }

    updates.push({
      rowKey: key,
      update,
      ...(payeeNameToCreate !== undefined && { payeeNameToCreate }),
    });
  }

  return { updates };
}
