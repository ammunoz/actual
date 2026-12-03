import type {
  PreviewRow,
  ReviewCategory,
  ReviewPayee,
} from '@actual-app/core/server/transactions/import/review/index';
import { effectiveTransferAccountId } from '@actual-app/core/server/transactions/import/review/index';
import type {
  NewRuleEntity,
  RuleEntity,
} from '@actual-app/core/types/models/rule';

import type { VendorPattern } from './vendor-pattern';
import { deriveVendorPattern } from './vendor-pattern';

/**
 * A condition on the file's raw vendor string.
 *
 * `deriveVendorPattern` emits `is` or `contains`; `matches` is accepted too
 * because a rule the budget already has may use it and the helpers below
 * must be able to reason about it without crashing.
 */
export type VendorRulePattern =
  | VendorPattern
  | { op: 'matches'; value: string };

/**
 * The rules the review creates.
 *
 * **This is the ONLY path that creates a rule.** The vendor map it
 * replaces learned wholesale — pick a payee once and every future
 * import of that vendor was resolved with it, with no way to
 * intervene. A rule is created here ONLY when the user asks for one,
 * and it says exactly what it does.
 *
 * The shapes below are upstream's own:
 *
 * - `imported_payee` is the file's raw vendor string. It is a STRING,
 *   so `is` compares it exactly — the rule applies to this vendor and
 *   to no other.
 * - `payee` is the budget payee's ID. It is an ID, so `is` compares it
 *   exactly.
 * - `stage: 'pre'` is the stage upstream's own `updateCategoryRules`
 *   writes, and the stage the import runs.
 */
export type ReviewRule = Omit<NewRuleEntity, 'id'>;

/**
 * A blank rule, to open in upstream's own editor.
 *
 * The two rules below say something about the focused row, so the review
 * can write them itself. This one says nothing: it is the escape hatch for
 * a rule the review cannot prefill. It starts from the same shape upstream's
 * own "Add new rule" does — one payee condition, one category action — so
 * the editor opens with something to edit rather than an empty pane.
 *
 * The values are empty strings rather than `null`: the condition's value is
 * typed as the payee's string id, and empty matches nothing until the user
 * fills it in.
 */
export function newRuleSeed(): NewRuleEntity {
  return {
    stage: null,
    conditionsOp: 'and',
    conditions: [{ field: 'payee', op: 'is', value: '', type: 'id' }],
    actions: [{ op: 'set', field: 'category', value: '', type: 'id' }],
  };
}

/**
 * Where a rule puts the payee.
 *
 * Two shapes, because the payee may or may not exist yet:
 *
 * - an existing payee, by id. The rule sets `payee`, and the id is
 *   stable.
 * - a name. The rule sets `payee_name`, and upstream creates the
 *   payee the first time the rule fires.
 */
export type PayeeTarget =
  | { kind: 'id'; id: string }
  | { kind: 'name'; name: string };

/**
 * The rule that says: this vendor string is this payee.
 *
 * The condition is on the file's RAW vendor string, not on the payee:
 * the vendor string is what the file carries, and it is what the rule
 * will see on every future import of that vendor. The pattern decides
 * whether that condition is an exact `is` or a broader `contains`.
 */
export function vendorToPayeeRule(
  pattern: VendorRulePattern,
  target: PayeeTarget,
): ReviewRule {
  return {
    stage: 'pre',
    conditionsOp: 'and',
    conditions: [
      { op: pattern.op, field: 'imported_payee', value: pattern.value },
    ],
    actions: [
      target.kind === 'id'
        ? { op: 'set', field: 'payee', value: target.id }
        : { op: 'set', field: 'payee_name', value: target.name },
    ],
  };
}

/**
 * A rule with its `imported_payee` condition replaced by a pattern.
 *
 * The picker lets the user edit the pattern a create item proposes: the
 * raw vendor string decides the condition's text and operator, but the
 * user may want a broader (or narrower) one. Only that one condition
 * changes — the action and every other condition (the account on a
 * transfer rule, say) are kept, so the rule still says the same thing
 * about what it sets. Returns the rule unchanged when it has no vendor
 * condition: a rule without one has nothing for the pattern to replace.
 */
export function withVendorPattern(
  rule: ReviewRule,
  pattern: VendorRulePattern,
  payees: readonly ReviewPayee[],
): ReviewRule {
  if (
    !rule.conditions.some(condition => condition.field === 'imported_payee')
  ) {
    return rule;
  }
  return forceTransferStage(
    {
      ...rule,
      conditions: rule.conditions.map(condition =>
        condition.field === 'imported_payee'
          ? { ...condition, op: pattern.op, value: pattern.value }
          : condition,
      ),
    },
    payees,
  );
}

/**
 * The `imported_payee` condition of a rule, as a pattern.
 *
 * The reverse of `withVendorPattern`, for the picker: it needs to show
 * what the proposed rule currently says before the user edits it. Rules
 * with no vendor condition, or with a non-string value, have no pattern.
 */
export function vendorPatternOf(
  rule: Pick<NewRuleEntity, 'conditions'>,
): VendorRulePattern | undefined {
  const condition = rule.conditions.find(
    candidate => candidate.field === 'imported_payee',
  );
  if (!condition || typeof condition.value !== 'string') return undefined;
  if (
    condition.op === 'is' ||
    condition.op === 'contains' ||
    condition.op === 'matches'
  ) {
    return { op: condition.op, value: condition.value };
  }
  return undefined;
}

/**
 * The rule that says: this payee is this category.
 *
 * The condition is on the PAYEE, not on the vendor string, so it
 * applies to every transaction with that payee — however the file
 * spelled the vendor.
 */
export function payeeToCategoryRule(
  payeeId: string,
  categoryId: string,
): ReviewRule {
  return {
    stage: 'pre',
    conditionsOp: 'and',
    conditions: [{ op: 'is', field: 'payee', value: payeeId }],
    actions: [{ op: 'set', field: 'category', value: categoryId }],
  };
}

/**
 * Whether two rules have the same conditions.
 *
 * Two rules with the same conditions are a TIE, and upstream breaks a
 * tie on the rule id — which is a random UUID. So two of them means
 * the winner is decided at random, and the review cannot tell the user
 * which one applied. That is why a rule is AMENDED rather than added.
 *
 * **The conditions are compared in order.** The rules this module writes
 * have either one condition (vendor/category) or two in a fixed order
 * (the transfer rule: account, then imported_payee). That order is
 * deliberate: a reordered duplicate would slip past this check and
 * reintroduce the exact tie the amend exists to prevent. A two-condition
 * transfer rule can never collide with a one-condition vendor rule,
 * because the lengths differ.
 *
 * The STAGE is not compared, and it is not part of the tie either: two
 * rules with the same conditions at different stages are ordered by
 * the stage, not by their ids. Upstream's own `updateCategoryRules`
 * writes its rules at stage `null`, so a rule the user made through
 * the review (`stage: 'pre'`) and one upstream made on its own can
 * share a condition.
 *
 * **The amend reaches across the stages on purpose.** Every stage runs
 * during the import — upstream ranks the rules `pre`, then the ordinary
 * ones, then `post`, and the LAST one to act wins. So a rule at
 * `post` beats a rule at `pre`, and leaving both would mean the
 * review's rule could be overridden by a rule it never saw. Amending
 * the one that is there keeps one rule saying one thing, and it keeps
 * it saying the thing the user just asked for.
 */
export function sameConditions(
  a: Pick<NewRuleEntity, 'conditions' | 'conditionsOp'>,
  b: Pick<NewRuleEntity, 'conditions' | 'conditionsOp'>,
): boolean {
  if (a.conditionsOp !== b.conditionsOp) return false;
  if (a.conditions.length !== b.conditions.length) return false;
  return a.conditions.every((condition, index) => {
    const other = b.conditions[index];
    if (!other) return false;
    if (condition.op !== other.op) return false;
    if (condition.field !== other.field) return false;
    return JSON.stringify(condition.value) === JSON.stringify(other.value);
  });
}

/**
 * Whether two action values are the same.
 *
 * A rule action's value is `unknown` — upstream's type says so — so
 * the comparison cannot assume a string.
 *
 * The fallback compares the JSON, which depends on the KEY ORDER for
 * an object value. That is the wrong answer for two objects with the
 * same keys in a different order, and it is the right answer for
 * everything this module writes — a payee id, a payee name, a category
 * id, all of them strings.
 */
function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string') return a === b;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Whether a rule already sets a field to a value.
 *
 * A rule that already does the thing is not amended with the same
 * thing again — the second action would be dead weight, and upstream
 * shows every action in the rule's list.
 */
export function alreadySets(
  rule: Pick<NewRuleEntity, 'actions'>,
  field: string,
  value: unknown,
): boolean {
  return rule.actions.some(
    action =>
      action.op === 'set' &&
      action.field === field &&
      sameValue(action.value, value),
  );
}

/**
 * Whether a rule sets a field exactly once.
 *
 * A rule that sets the same field twice says two different things,
 * and the last action wins. So "the rule already says this" is only
 * true when there is one action on the field.
 */
function setsOnce(
  rule: Pick<NewRuleEntity, 'actions'>,
  field: string,
): boolean {
  return (
    rule.actions.filter(action => action.op === 'set' && action.field === field)
      .length === 1
  );
}

/**
 * The rule to write, and whether it is a new one.
 *
 * **A rule is AMENDED when one with the same conditions already
 * exists** (F8.2). Two rules with the same conditions are a tie, and
 * upstream breaks a tie on the rule id — a random UUID — so the winner
 * would be decided at random, and the review could not tell the user
 * which rule applied.
 *
 * The amendment keeps the existing rule's id, its conditions and the
 * actions on OTHER fields, and **replaces** the action on the field
 * the new rule sets. Replacing rather than adding is what upstream's
 * own `updateCategoryRules` does — it rewrites the action — and it is
 * what stops the amended rule from contradicting itself: two actions
 * on one field would say two different things, and the rule would
 * apply whichever came last.
 *
 * **A rule that already says exactly this is not written at all.**
 * `rule-update` is wrapped in upstream's undo, so a write that changes
 * nothing still takes a step in the undo history and still syncs. The
 * outcome is `'none'`, and the review says the rule was already there.
 */
export function ruleToWrite(
  rules: readonly RuleEntity[],
  rule: ReviewRule,
  payees: readonly ReviewPayee[],
): {
  method: 'rule-add' | 'rule-update' | 'none';
  rule: ReviewRule | RuleEntity;
} {
  const existing = rules.find(candidate => sameConditions(candidate, rule));

  if (existing === undefined) {
    return { method: 'rule-add', rule };
  }

  // The rule already says exactly this: there is nothing to change.
  //
  // "Says exactly this" means the rule sets the field ONCE, to this
  // value. A rule that sets the same field twice says two different
  // things, and the last one wins — so the review must not answer
  // "already says this" when the rule also says something else.
  const unchanged = rule.actions.every(
    action =>
      action.op === 'set' &&
      alreadySets(existing, action.field, action.value) &&
      setsOnce(existing, action.field),
  );
  if (unchanged) {
    return { method: 'none', rule: existing };
  }

  // The fields the new rule sets. The existing actions on those fields
  // are the ones being replaced.
  const fields = rule.actions
    .filter(action => action.op === 'set')
    .map(action => action.field);
  const kept = existing.actions.filter(
    action => action.op !== 'set' || !fields.includes(action.field),
  );

  return {
    method: 'rule-update',
    // An existing transfer rule can sit in a later stage (upstream's own
    // category rules use `null`). Amending it must pull it back to `pre`,
    // or a later rule could override the transfer at apply.
    rule: forceTransferStage(
      {
        ...existing,
        actions: [...kept, ...rule.actions],
      },
      payees,
    ),
  };
}

/**
 * The conditions of a rule other than its `imported_payee` condition.
 *
 * These are the conditions that make a vendor rule a transfer rule (the
 * source account) or narrow it further. They are compared in order, just
 * as `sameConditions` compares them: an extra condition, or a reordered
 * one, means the rules are not the same rule.
 */
function otherConditions(
  rule: Pick<NewRuleEntity, 'conditions' | 'conditionsOp'>,
): Pick<NewRuleEntity, 'conditions' | 'conditionsOp'> {
  return {
    conditionsOp: rule.conditionsOp,
    conditions: rule.conditions.filter(
      condition => condition.field !== 'imported_payee',
    ),
  };
}

/** Whether two rules do the same thing, by action field and value. */
export function sameActions(
  a: Pick<NewRuleEntity, 'actions'>,
  b: Pick<NewRuleEntity, 'actions'>,
): boolean {
  if (a.actions.length !== b.actions.length) return false;
  return a.actions.every((action, index) => {
    const other = b.actions[index];
    if (other === undefined || action.op !== other.op) return false;
    if (!sameValue(action.value, other.value)) return false;
    if ('field' in action) {
      return 'field' in other && action.field === other.field;
    }
    return !('field' in other);
  });
}

/**
 * Whether a rule is a TRANSFER rule, not just shaped like one.
 *
 * The account + vendor conditions and a `payee` action are the shape the
 * review's transfer rule has, but a hand-authored rule can have the same
 * shape and set an ORDINARY payee. Only the budget's payee list tells the
 * two apart: a transfer payee has `transferAcct` set. A rule that sets an
 * ordinary payee must keep whatever stage its author gave it.
 */
export function isTransferRule(
  rule: Pick<NewRuleEntity, 'conditions' | 'actions'>,
  payees: readonly ReviewPayee[],
): boolean {
  const hasAccount = rule.conditions.some(
    condition => condition.field === 'account' && condition.op === 'is',
  );
  const hasVendor = rule.conditions.some(
    condition => condition.field === 'imported_payee',
  );
  if (!hasAccount || !hasVendor) return false;
  return rule.actions.some(action => {
    if (
      action.op !== 'set' ||
      !('field' in action) ||
      action.field !== 'payee'
    ) {
      return false;
    }
    return payees.some(
      payee => payee.id === action.value && payee.transferAcct != null,
    );
  });
}

/**
 * Force a transfer rule into the `pre` stage.
 *
 * Every stage runs during import, in `pre` → normal → `post` order, and the
 * LAST rule to act wins. A transfer rule left in a later stage could be
 * overridden by a rule the review never saw, so a transfer rule must always
 * be `pre`. An amend (`ruleToWrite`) keeps the existing rule's stage, and a
 * widen (`widenRule`) keeps it too — both have to be corrected. Payees are
 * needed so a scoped ordinary-payee rule isn't mistaken for a transfer.
 */
function forceTransferStage<
  T extends Pick<NewRuleEntity, 'stage' | 'conditions' | 'actions'>,
>(rule: T, payees: readonly ReviewPayee[]): T {
  if (rule.stage !== 'pre' && isTransferRule(rule, payees)) {
    return { ...rule, stage: 'pre' };
  }
  return rule;
}

/**
 * Whether an existing `is <value>` condition could be widened to a pattern.
 *
 * A `contains` pattern replaces an exact match only when the existing
 * value actually contains the pattern's stable core. Different text is a
 * different rule, and `matches` is a regex we do not try to interpret.
 */
function canWidenIsTo(value: unknown, pattern: VendorRulePattern): boolean {
  if (typeof value !== 'string') return false;
  const existing = value.toLowerCase();
  const wanted = pattern.value.toLowerCase();
  switch (pattern.op) {
    case 'is':
      return existing === wanted;
    case 'contains':
      return existing.includes(wanted);
    case 'matches':
      return false;
    default:
      return false;
  }
}

/**
 * Existing rules a proposed vendor rule could WIDEN rather than duplicate.
 *
 * The proposed rule says `contains <stable core>` (or `is <raw>`); an
 * existing rule says `is <full raw>`. When the two otherwise agree — same
 * account/other conditions, same action — the old rule is stale, not a
 * separate rule: it matches only one transaction where the new pattern
 * matches every transaction from that vendor. The caller offers to widen
 * the old rule in place, keeping its id and its place in the rule list.
 *
 * A rule with no `imported_payee` condition, more than one, or one that is
 * not `is` is not a widening candidate: it says something different, and
 * changing its condition would change what it matches in ways the review
 * cannot promise.
 */
export function coveredByPattern(
  rules: readonly RuleEntity[],
  rule: Pick<NewRuleEntity, 'conditions' | 'conditionsOp' | 'actions'>,
  pattern: VendorRulePattern,
): RuleEntity[] {
  return rules.filter(candidate => {
    const vendorConditions = candidate.conditions.filter(
      condition => condition.field === 'imported_payee',
    );
    if (vendorConditions.length !== 1) return false;
    const [vendorCondition] = vendorConditions;
    if (vendorCondition?.op !== 'is') return false;
    if (!canWidenIsTo(vendorCondition.value, pattern)) return false;
    return (
      sameConditions(otherConditions(candidate), otherConditions(rule)) &&
      sameActions(candidate, rule)
    );
  });
}

/**
 * The existing rule with its `is <raw>` condition widened to a pattern.
 *
 * Only the condition changes: the id, the other conditions and every action
 * are kept, so the widened rule is the SAME rule in upstream's eyes. It is
 * written with `rule-update`, not `rule-add`. The one exception is the
 * STAGE of a transfer rule: it is pulled to `pre` so a later rule cannot
 * override the transfer.
 *
 * The pattern is a `VendorPattern` (`is` or `contains`) — never `matches`:
 * widening to a regex would change what the rule matches in ways the
 * review cannot promise.
 */
export function widenRule(
  existing: RuleEntity,
  pattern: VendorPattern,
  payees: readonly ReviewPayee[],
): RuleEntity {
  return forceTransferStage(
    {
      ...existing,
      conditions: existing.conditions.map(condition =>
        condition.field === 'imported_payee'
          ? { ...condition, op: pattern.op, value: pattern.value }
          : condition,
      ),
    },
    payees,
  );
}

/**
 * Whether a rule already covers the row's raw vendor string.
 *
 * Compared case-insensitively, because upstream lowercases both sides of
 * a string condition: `is` must be equal and `contains` must be a
 * substring. `matches` is skipped — interpreting a user's regex here
 * would be guessing. The rest of the rule (other conditions, action) must
 * be identical, or the existing rule covers a different thing even if its
 * vendor condition happens to match.
 */
export function existingRuleCovers(
  rules: readonly RuleEntity[],
  rule: Pick<NewRuleEntity, 'conditions' | 'conditionsOp' | 'actions'>,
): boolean {
  const vendorConditions = rule.conditions.filter(
    condition => condition.field === 'imported_payee',
  );
  if (vendorConditions.length !== 1) return false;
  const [vendorCondition] = vendorConditions;
  if (!vendorCondition || typeof vendorCondition.value !== 'string') {
    return false;
  }
  const raw = vendorCondition.value.toLowerCase();

  return rules.some(candidate => {
    const candidateVendor = candidate.conditions.filter(
      condition => condition.field === 'imported_payee',
    );
    if (candidateVendor.length !== 1) return false;
    const [existing] = candidateVendor;
    if (!existing || typeof existing.value !== 'string') return false;

    const value = existing.value.toLowerCase();
    const matches =
      existing.op === 'is'
        ? value === raw
        : existing.op === 'contains'
          ? raw.includes(value)
          : false;
    if (!matches) return false;

    return (
      sameConditions(otherConditions(candidate), otherConditions(rule)) &&
      sameActions(candidate, rule)
    );
  });
}

/**
 * Every existing rule that sets this vendor's payee, whatever else it says.
 *
 * Used for the informational warning beside a new transfer rule: several
 * payee rules and a transfer rule can all fire on the same row. The caller
 * uses `coexistingPayeeRuleOutcome` to say which one actually lands — the
 * LAST-running matching rule wins, not the first one in the list.
 *
 * The action's VALUE is deliberately ignored (unlike `existingRuleCovers`):
 * any payee action conflicts with a transfer, not just the same one. The
 * `imported_payee` condition is still required, so a payee rule that
 * matches on the payee field alone is not a warning.
 */
export function payeeRulesCoveringVendor(
  rules: readonly RuleEntity[],
  rawVendor: string,
): RuleEntity[] {
  const raw = rawVendor.toLowerCase();
  return rules.filter(rule => {
    const hasVendor = rule.conditions.some(condition => {
      if (condition.field !== 'imported_payee') return false;
      if (typeof condition.value !== 'string') return false;
      const value = condition.value.toLowerCase();
      return condition.op === 'is'
        ? value === raw
        : condition.op === 'contains'
          ? raw.includes(value)
          : false;
    });
    if (!hasVendor) return false;
    return rule.actions.some(
      action =>
        action.op === 'set' &&
        'field' in action &&
        (action.field === 'payee' || action.field === 'payee_name'),
    );
  });
}

/**
 * The raw facts a rule can be tested against, without the rule engine.
 *
 * A row of the review carries the file's vendor string and the account it
 * goes into. Those are the two fields a rule can match here: the vendor the
 * file supplied (`imported_payee`) and the account the row is imported into
 * (`account`). A rule that matches on something else cannot be answered from
 * the raw row, so it is not covered by this helper.
 */
export type RawRuleRow = {
  /** The file's raw vendor string, as the engine sees `imported_payee`. */
  payeeRaw?: string | undefined;
  /** The account the row is imported into. */
  accountId: string;
};

/**
 * Whether ONE condition can be decided from the raw row, and if so whether
 * it is true.
 *
 * `undefined` means "cannot decide" — a field other than the vendor or the
 * account, an operator we do not interpret, or a nested condition group.
 * A rule with such a condition can never be reported as an `and` match:
 * an amount or payee condition could exclude the row even when the vendor
 * matches, and claiming otherwise would be a lie. In an `or` rule the
 * undecidable condition simply cannot contribute a `true`.
 */
function rawConditionTruth(
  condition: NewRuleEntity['conditions'][number],
  row: RawRuleRow,
): boolean | undefined {
  // A nested group is a rule in its own right. Deciding it would mean
  // recursing with its own `conditionsOp`, which the hint does not do.
  if (condition.conditionsOp) return undefined;

  if (condition.field === 'imported_payee') {
    if (typeof condition.value !== 'string') return undefined;
    const value = condition.value.toLowerCase();
    const raw = (row.payeeRaw ?? '').toLowerCase();
    switch (condition.op) {
      case 'is':
        return value === raw;
      case 'contains':
        return raw.includes(value);
      default:
        return undefined;
    }
  }

  if (condition.field === 'account') {
    switch (condition.op) {
      case 'is':
        return condition.value === row.accountId;
      case 'oneOf':
        // Only a plain list of ids is simple enough to decide here.
        return Array.isArray(condition.value) &&
          condition.value.every(value => typeof value === 'string')
          ? condition.value.includes(row.accountId)
          : undefined;
      default:
        return undefined;
    }
  }

  return undefined;
}

/**
 * Whether an existing rule would apply to a RAW row.
 *
 * This is deliberately narrower than the rule engine: only the file's
 * vendor string (`imported_payee`) and the account can be decided before
 * the engine runs. Every condition must be one this helper understands —
 * any other field or operator makes an `and` rule undecidable, so it is NOT
 * reported as a match (an amount condition, for example, could exclude the
 * row even when the vendor matches).
 *
 * `is`/`contains` compare case-insensitively (the engine lowercases both
 * sides of a string condition). `matches` is skipped: interpreting a user's
 * regex would be guessing. `account` supports `is` and a plain `oneOf`.
 *
 * `conditionsOp: 'or'` is evaluated as "any condition we can decide is
 * true": an undecidable condition cannot make the rule match, but it also
 * cannot make it fail — another branch may still fire.
 *
 * The review uses this for an informational hint only: a row already in the
 * budget takes the import's UPDATE path and rules do not change it. Showing
 * the hint is not a claim that a field changed — only that the rule's
 * conditions, as far as they can be read from the file, match this row.
 */
export function ruleAppliesToRaw(
  rule: Pick<NewRuleEntity, 'conditions' | 'conditionsOp'>,
  row: RawRuleRow,
): boolean {
  // A vendor of nothing but spaces is not a vendor — the review's own
  // rule offers use the same `trim()` test to decide there is no vendor.
  if ((row.payeeRaw ?? '').trim() === '') return false;
  if (rule.conditions.length === 0) return false;

  const truths = rule.conditions.map(condition =>
    rawConditionTruth(condition, row),
  );
  if (rule.conditionsOp === 'or') {
    return truths.some(truth => truth === true);
  }
  // `and`: every condition must be decidable AND true.
  return truths.every(truth => truth === true);
}

/**
 * The score `rankRules` gives a rule, in the part that decides the order
 * WITHIN a stage.
 *
 * Mirrored from `computeScore` in
 * `packages/loot-core/src/server/rules/rule-utils.ts`: a weight per
 * condition's operator — `is`/`isNot` 10, `oneOf`/`notOneOf` 9,
 * `isapprox`/`isbetween` 5, comparisons 1, everything else 0 — DOUBLED when
 * every condition is an exact-ish operator (`is`, `isNot`, `isapprox`,
 * `oneOf`, `notOneOf`). `_rankRules` in the same file sorts ascending by
 * this score, so the HIGHER score acts later and wins. Keep this table in
 * step with upstream; the pinning test in `rules.test.ts` checks it.
 */
export function rankScore(rule: {
  conditions: readonly { op: string }[];
}): number {
  const exactOps = new Set(['is', 'isNot', 'isapprox', 'oneOf', 'notOneOf']);
  const weights: Record<string, number> = {
    is: 10,
    isNot: 10,
    oneOf: 9,
    notOneOf: 9,
    isapprox: 5,
    isbetween: 5,
    gt: 1,
    gte: 1,
    lt: 1,
    lte: 1,
  };
  const score = rule.conditions.reduce(
    (total, condition) => total + (weights[condition.op] ?? 0),
    0,
  );
  return rule.conditions.every(condition => exactOps.has(condition.op))
    ? score * 2
    : score;
}

/** Which of two coexisting rules acts last, and therefore wins. */
export type RuleOrderOutcome = 'transfer' | 'payee' | 'undecided';

/** A comparable rule: only its stage and conditions decide its rank. */
type RankedRule = {
  stage: string | null;
  conditions: readonly { op: string }[];
};

function stageRank(stage: string | null): number {
  return stage === 'pre' ? 0 : stage === 'post' ? 2 : 1;
}

/**
 * Which of two coexisting rules acts LAST, and therefore wins.
 *
 * `rankRules` runs every `pre` rule, then the ordinary ones, then `post`;
 * within a stage it runs them in ascending score order. So a payee rule wins
 * when its stage comes later, or when the stages match and its score is
 * higher; it loses in the mirror case. On an exact tie upstream falls back
 * to comparing rule ids — but the transfer rule being OFFERED has no id yet
 * (it is created when the user picks it), so the tie is `undecided`.
 */
export function payeeRuleWinsOverTransfer(
  payeeRule: RankedRule,
  transferRule: RankedRule,
): RuleOrderOutcome {
  const payee = stageRank(payeeRule.stage);
  const transfer = stageRank(transferRule.stage);
  if (payee !== transfer) return payee > transfer ? 'payee' : 'transfer';
  const payeeScore = rankScore(payeeRule);
  const transferScore = rankScore(transferRule);
  if (payeeScore !== transferScore) {
    return payeeScore > transferScore ? 'payee' : 'transfer';
  }
  return 'undecided';
}

/**
 * The outcome against ALL payee rules that fire on this vendor.
 *
 * The latest-running matching payee rule is the one that could override the
 * transfer: if any beats it, the payee wins; failing that, a tie is still
 * undecided (the tie is broken by ids, one of which does not exist yet);
 * only when every matching payee rule loses does the transfer win.
 */
export function coexistingPayeeRuleOutcome(
  payeeRules: readonly RankedRule[],
  transferRule: RankedRule,
): RuleOrderOutcome {
  let outcome: RuleOrderOutcome = 'transfer';
  for (const rule of payeeRules) {
    const single = payeeRuleWinsOverTransfer(rule, transferRule);
    if (single === 'payee') return 'payee';
    if (single === 'undecided') outcome = 'undecided';
  }
  return outcome;
}

/**
 * The payee the row would be imported with.
 *
 * The precedence is the payload builder's, so the rule says the same
 * thing the import will do:
 *
 *   1. the payee the USER chose, by name
 *   2. the payee the resolver matched
 *
 * A transfer is not a payee: its "payee" is the hidden payee Actual
 * keeps for one account, and a rule that named it would be about
 * transfers rather than about a vendor.
 */
export function rowPayeeTarget(
  row: PreviewRow,
  payees: readonly ReviewPayee[],
  isRuledTransfer = false,
): PayeeTarget | undefined {
  if (isRuledTransfer || effectiveTransferAccountId(row)) return undefined;

  const chosen = row.edits.payeeCanonical;
  if (chosen !== undefined) {
    // A name of nothing but spaces is not a payee.
    if (chosen.trim() === '') return undefined;
    const existing = payees.find(
      payee =>
        payee.transferAcct == null &&
        payee.name.trim().toLowerCase() === chosen.trim().toLowerCase(),
    );
    // The name is NOT trimmed when the rule names it: the payload
    // builder sends the name the user typed as it is, and upstream
    // creates a payee called exactly that. A trimmed rule would name a
    // payee the import does not make.
    return existing
      ? { kind: 'id', id: existing.id }
      : { kind: 'name', name: chosen };
  }

  if (row.matchedPayeeId) {
    // The resolver's match can be a transfer payee, which the payee list
    // holds but which is not an ordinary payee.
    const matched = payees.find(payee => payee.id === row.matchedPayeeId);
    if (matched && matched.transferAcct == null) {
      return { kind: 'id', id: matched.id };
    }
  }

  return undefined;
}

/**
 * The rule that says: when this vendor is imported into this account, it
 * is a transfer to the target account.
 *
 * The `account` condition is the crux. Without it the rule would also fire
 * on the other account's statement for the same transfer, turning that row
 * into a transfer too and creating a SECOND pair of mirror transactions.
 * Scoped to the source account, the other side stays an ordinary row and
 * reconciles against the mirror by amount and date, as Actual's own docs
 * recommend.
 *
 * Setting the target account's HIDDEN transfer payee id is how a transfer
 * is expressed in the data model: core's `transfer.onInsert` sees the
 * `transfer_acct` on that payee and creates the mirror. There is no
 * `set-transfer` rule action, so this is the only way a rule can say it.
 *
 * Condition order is deliberately fixed (`account` then `imported_payee`):
 * `ruleToWrite`'s `sameConditions` compares in index order and assumes one
 * condition per rule, so a second condition must never be reordered.
 */
export function transferRule(
  row: PreviewRow,
  transferPayeeId: string,
  pattern: VendorRulePattern,
): ReviewRule {
  return {
    stage: 'pre',
    conditionsOp: 'and',
    conditions: [
      { op: 'is', field: 'account', value: row.accountId, type: 'id' },
      {
        op: pattern.op,
        field: 'imported_payee',
        value: pattern.value,
        type: 'string',
      },
    ],
    actions: [
      { op: 'set', field: 'payee', value: transferPayeeId, type: 'id' },
    ],
  };
}

/** The rules a row can offer, each keyed by what it would teach. */
export type RowRules = {
  vendorToPayee?: ReviewRule;
  payeeToCategory?: ReviewRule;
  toTransfer?: ReviewRule;
};

/**
 * The rules a row can offer.
 *
 * A rule is offered only when it can be written truthfully:
 *
 * - "this vendor is this payee" needs a vendor string and a payee. The
 *   payee may be one the budget does not have yet, in which case the
 *   rule names it and upstream creates it.
 * - "this payee is this category" needs a payee BY ID — that is what
 *   the condition matches on — and a category.
 * - "always transfer this vendor in this account" needs a transfer target
 *   whose hidden payee exists in the budget.
 */
export function rulesForRow(
  row: PreviewRow,
  payees: readonly ReviewPayee[],
  categories: readonly ReviewCategory[],
  opts: {
    /**
     * The rule-aware transfer target, passed in by the caller. When given,
     * it replaces the core helper's answer: a rule that set a transfer
     * payee owns the row's transfer whatever the edits say.
     */
    transferAccountId?: string | undefined;
    /**
     * Whether a RULE made this row a transfer. A row already ruled as a
     * transfer must not be offered a second, contradicting transfer rule —
     * the rule engine already owns the payee.
     */
    isRuledTransfer?: boolean | undefined;
  } = {},
): RowRules {
  const out: RowRules = {};

  // One pattern for the row, shared by the vendor and transfer rules: both
  // match the same raw vendor string, so both say the same thing about it.
  const pattern = deriveVendorPattern(row.payeeRaw);

  // A row already ruled into a transfer gets no contradictory "always
  // transfer to <detected>" rule: the rule already owns the payee, and a
  // second rule would fight it rather than teach anything new.
  const transferAccountId = opts.isRuledTransfer
    ? undefined
    : (opts.transferAccountId ?? effectiveTransferAccountId(row));
  if (transferAccountId && row.payeeRaw.trim() !== '') {
    const transferPayee = payees.find(
      payee => payee.transferAcct === transferAccountId,
    );
    if (transferPayee) {
      out.toTransfer = transferRule(row, transferPayee.id, pattern);
    }
  }

  const target = rowPayeeTarget(row, payees, opts.isRuledTransfer);
  if (target && row.payeeRaw.trim() !== '') {
    out.vendorToPayee = vendorToPayeeRule(pattern, target);
  }

  // The category the row would be imported with: the user's pick. The
  // resolver does not pick a category, and a category the budget no
  // longer has is dropped by the payload builder, so a stale id would
  // make a rule that never fires.
  const categoryId = row.edits.categoryId;
  if (target?.kind === 'id' && categoryId && categoryId !== '') {
    const live = categories.some(category => category.id === categoryId);
    if (live) {
      out.payeeToCategory = payeeToCategoryRule(target.id, categoryId);
    }
  }

  return out;
}
