import type { RuleEntity } from '@actual-app/core/types/models/rule';
import type { TFunction } from 'i18next';

/**
 * The names the review knows, for describing a rule in words.
 */
export type RuleNames = {
  /** The payee's name, by id. */
  payeeNames: ReadonlyMap<string, string>;
  /** The category's name, by id. */
  categoryNames: ReadonlyMap<string, string>;
};

/**
 * What a rule matches, and what it does with it.
 */
export type RuleDescription = {
  /** What the rule matches: the thing it looks for. */
  from: string;
  /** What the rule does with it. */
  to: string;
};

/**
 * A value a rule carries, as the user reads it.
 *
 * A rule's values are `unknown` — upstream's type says so — so the
 * description cannot assume a string. A value that is not a string is
 * shown as it is, because a rule the review cannot describe is better
 * described badly than not at all.
 */
function valueText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

/**
 * What a rule matches, as the user reads it.
 *
 * The CONDITION is what the rule looks for, and the fields the review
 * knows are resolved to the NAMES the user knows: a rule that matches a
 * payee by id means "this payee", not "payee-8f3a…".
 *
 * The vendor string is NOT resolved: it is the file's own string, and the
 * user needs to see it exactly as the file spells it — it is what the
 * rule will see on every future import of that vendor.
 */
function describeCondition(
  condition: RuleEntity['conditions'][number],
  names: RuleNames,
  t: TFunction,
): string {
  const value = valueText(condition.value);
  let text = value;
  switch (condition.field) {
    case 'payee':
      text = names.payeeNames.get(value) ?? value;
      break;
    case 'category':
      text = names.categoryNames.get(value) ?? value;
      break;
    default:
      break;
  }

  // The operator is part of what the rule says: "contains X" matches many
  // vendors, and "matches X" uses a pattern. Saying just "X" would claim an
  // exact match the rule never made. The whole phrase is passed to `t` as
  // a literal so the extractor can find it; only the name/value is an
  // interpolation.
  switch (condition.op) {
    case 'is':
      return text;
    case 'contains':
      return t('contains {{value}}', { value: text });
    case 'matches':
      return t('matches {{value}}', { value: text });
    default:
      return text;
  }
}

/**
 * What a rule does, as the user reads it.
 *
 * The ACTION sets a field, and the fields the review knows are resolved
 * to the names the user knows. A rule that sets the payee by NAME says
 * the name, because that is what it will create.
 */
function describeAction(
  action: Extract<RuleEntity['actions'][number], { op: 'set' }>,
  names: RuleNames,
): string {
  const value = valueText(action.value);
  switch (action.field) {
    case 'payee':
      return names.payeeNames.get(value) ?? value;
    case 'category':
      return names.categoryNames.get(value) ?? value;
    default:
      return value;
  }
}

/**
 * Pure: what a rule says, in the user's words.
 *
 * **A rule with more than one condition or more than one action is not
 * described.** The "from → to" form says one thing matching one thing,
 * and a rule that matches three things and sets two cannot be said that
 * way without lying. Neither can a "prepend notes" action: that is not a
 * "set", and would read as a replacement. The caller shows the rule's
 * field instead, which is the truth the review knows for certain.
 *
 * The condition may be `is`, `contains` or `matches`; its words say how
 * broadly the rule matches. The rules the review writes use `set` actions
 * (the transfer rule has two conditions), so transfer rules are not
 * described here.
 *
 * `t` is passed in, as in the other pure label helpers, so the literal
 * strings below are visible to the translation extractor.
 */
export function describeRule(
  rule: RuleEntity,
  names: RuleNames,
  t: TFunction,
): RuleDescription | undefined {
  if (rule.conditions.length !== 1 || rule.actions.length !== 1) {
    return undefined;
  }
  const [condition] = rule.conditions;
  const [action] = rule.actions;
  if (!condition || !action) return undefined;

  // Only a "set" action reads as a replacement. Any other action would
  // describe a rule the review does not understand; the caller falls back
  // to the field it knows the rule owns.
  if (action.op !== 'set') return undefined;

  return {
    from: describeCondition(condition, names, t),
    to: describeAction(action, names),
  };
}
