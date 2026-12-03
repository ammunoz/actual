import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { Text } from '@actual-app/components/text';
import { theme } from '@actual-app/components/theme';
import { View } from '@actual-app/components/view';
import type { RuleEntity } from '@actual-app/core/types/models/rule';

import { shouldIgnoreKeyEvent } from './keymap';
import type { RuledField } from './rule-effects';
import type { ReviewRule, VendorRulePattern } from './rules';
import { vendorPatternOf, withVendorPattern } from './rules';
import { TextField } from './TextField';
import type { ReviewPayee } from './types';

export type RulePickerItem =
  | {
      /** Open this rule in upstream's own editor. */
      kind: 'edit';
      /** A stable id for the item. */
      id: string;
      /**
       * The field the rule owns.
       *
       * The field is the rule's identity on this row: per field there is
       * exactly one owner, because the last rule to act wins.
       */
      field?: RuledField;
      /** The field's name, translated at the call site. */
      fieldLabel?: string;
      /** What the rule does, in the user's words. */
      description: string;
      /** The rule to open. */
      ruleId: string;
    }
  | {
      /** Write this rule. */
      kind: 'create';
      /** A stable id for the item. */
      id: string;
      /** What the rule would do, in the user's words. */
      description: string;
      /** The rule to write. */
      rule: ReviewRule;
      /** What to say once it is written. */
      message: string;
    }
  | {
      /** Widen an existing rule in place instead of making a new one. */
      kind: 'widen';
      /** A stable id for the item. */
      id: string;
      /** What widening the rule would do, in the user's words. */
      description: string;
      /** The existing rule, with its condition widened. */
      rule: RuleEntity;
      /** The rule as it stood when the offer was made, for a stale check. */
      originalRule: RuleEntity;
    }
  | {
      /** An information line, not an action: an existing rule covers this. */
      kind: 'covered';
      /** A stable id for the item. */
      id: string;
      /** Why there is nothing to create. */
      description: string;
    }
  | {
      /** An informational line: two rules will both fire on this row. */
      kind: 'warning';
      /** A stable id for the item. */
      id: string;
      /** What the user should know, in their own words. */
      description: string;
    }
  | {
      /** Open a blank rule in upstream's own editor. */
      kind: 'new';
      /** A stable id for the item. */
      id: string;
      /** What the item says, in the user's words. */
      description: string;
    };

export type RulePickerProps = {
  /** What the user can choose. */
  items: readonly RulePickerItem[];
  /** Called with the chosen item. */
  onPick: (item: RulePickerItem) => void;
  /** The row's raw vendor string, for the "won't match this row" warning. */
  rawVendor?: string;
  /**
   * The budget's payees, so an edited transfer rule keeps its `pre` stage
   * only when its payee really is a transfer payee.
   */
  payees: readonly ReviewPayee[];
};

/** The order a pattern's operator cycles in on `o`. */
const PATTERN_OPS = ['is', 'contains', 'matches'] as const;

function nextOp(op: VendorRulePattern['op']): VendorRulePattern['op'] {
  const index = PATTERN_OPS.indexOf(op as (typeof PATTERN_OPS)[number]);
  return PATTERN_OPS[(index + 1) % PATTERN_OPS.length];
}

/**
 * A pattern's text is acceptable when it says something and, for a
 * regex, compiles. A `contains` pattern is allowed to be text that is
 * not in the row's vendor string — the user may be teaching a rule for a
 * different row — but the picker warns that this row will not match it.
 */
function patternIsValid(pattern: VendorRulePattern): boolean {
  if (pattern.value.trim() === '') return false;
  if (pattern.op === 'matches') {
    try {
      new RegExp(pattern.value);
      return true;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Whether a `contains` pattern would miss the row it was offered for.
 * Upstream lowercases both sides of a string condition, so the check is
 * case-insensitive.
 */
function patternMissesRow(
  pattern: VendorRulePattern,
  rawVendor: string | undefined,
): boolean {
  return (
    pattern.op === 'contains' &&
    rawVendor !== undefined &&
    !rawVendor.toLowerCase().includes(pattern.value.toLowerCase())
  );
}

/**
 * The picker over the rules that touched a row.
 *
 * It is a PANE, like the editor and the confirmation: there is one
 * keyboard and one surface may have it. A nested modal would need a
 * second one, and the review's own bindings are switched off by a single
 * flag.
 *
 * **The items are the rules, and the field each one owns.** Two rules
 * can touch one row — one sets the payee, the other the category — and
 * the field is what tells them apart: per field there is exactly one
 * owner, because the last rule to act wins.
 *
 * The items that CREATE a rule are below a divider: making a rule is a
 * different kind of thing from editing one, and the user should not have
 * to read carefully to tell them apart.
 */
export function RulePicker({
  items,
  onPick,
  rawVendor,
  payees,
}: RulePickerProps) {
  const { t } = useTranslation();

  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // The pattern a create item currently proposes. The items are a
  // snapshot, but editing one must not rewrite the caller's rule: the
  // edited pattern is held here and applied when the item is picked.
  const [drafts, setDrafts] = useState<Record<string, VendorRulePattern>>({});
  // `onCommit` can run on the same click that picks the item (the input
  // blurs before the button's press handler). State updates from that
  // blur are batched, so `pickedItem` must read the committed pattern
  // from a ref to see the value the user just typed.
  const draftsRef = useRef<Record<string, VendorRulePattern>>({});
  const setDraft = (id: string, pattern: VendorRulePattern) => {
    draftsRef.current = { ...draftsRef.current, [id]: pattern };
    setDrafts(draftsRef.current);
  };
  // The item whose pattern is being edited. Only one field is open at a
  // time, so the keyboard has one owner while it is up.
  const [editingId, setEditingId] = useState<string | null>(null);
  // Where to put the focus back when the inline field closes. Captured
  // when the edit opens, so the effect below needs no dependency on the
  // item list (which is rebuilt on every render).
  const refocusIndex = useRef<number | null>(null);

  useEffect(() => {
    buttonRefs.current[0]?.focus();
  }, []);

  useEffect(() => {
    // The field unmounts on commit or Escape, and the browser drops the
    // focus to the body. Put it back on the item, so Enter picks the rule
    // the user just edited rather than doing nothing.
    if (editingId === null && refocusIndex.current !== null) {
      buttonRefs.current[refocusIndex.current]?.focus();
      refocusIndex.current = null;
    }
  }, [editingId]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // The inline field owns the keyboard while it is open: j/k must not
    // move off the item, and e/o must not start a second edit. Escape is
    // handled by the field's own wrapper, which stops propagation.
    if (editingId !== null) return;

    const isForward = event.key === 'j' || event.key === 'ArrowDown';
    const isBackward = event.key === 'k' || event.key === 'ArrowUp';

    if (
      shouldIgnoreKeyEvent(event.nativeEvent, {
        allowRepeat: isForward || isBackward,
      })
    ) {
      return;
    }

    // `e` edits the highlighted item's pattern; `o` cycles its operator.
    // Both belong only to create items that have a vendor condition.
    // The button order is not the item order: covered lines have no button,
    // so look the item up in the same list the refs were built from.
    if (event.key === 'e' || event.key === 'o') {
      const active = document.activeElement;
      const index = buttonRefs.current.findIndex(button => button === active);
      const item = focusableItems[index];
      if (!item || item.kind !== 'create') return;
      const pattern = drafts[item.id] ?? vendorPatternOf(item.rule);
      if (!pattern) return;
      event.preventDefault();
      if (event.key === 'e') {
        refocusIndex.current = index;
        setEditingId(item.id);
      } else {
        setDraft(item.id, { ...pattern, op: nextOp(pattern.op) });
      }
      return;
    }

    if (!isForward && !isBackward) return;
    // Covered lines have no button and no ref. Navigate over the buttons
    // that exist, or j/k would land on an undefined ref with a covered
    // line in the list.
    if (focusableItems.length === 0) return;

    // The keys move between the items, so the page must not scroll and
    // the caret must not move.
    event.preventDefault();

    const active = document.activeElement;
    const current = buttonRefs.current.findIndex(button => button === active);
    // With nothing focused, `j` lands on the first item and `k` on the
    // last. Wrapping from -1 would land `k` one short of the end.
    const next =
      current === -1
        ? isForward
          ? 0
          : focusableItems.length - 1
        : (current + (isForward ? 1 : -1) + focusableItems.length) %
          focusableItems.length;
    buttonRefs.current[next]?.focus();
  };

  // Predicates, so the branches below keep the item's kind: the field
  // and the rule id belong to the EDIT items alone.
  const edits = items.filter(
    (item): item is Extract<RulePickerItem, { kind: 'edit' }> =>
      item.kind === 'edit',
  );
  const creates = items.filter(
    (item): item is Extract<RulePickerItem, { kind: 'create' }> =>
      item.kind === 'create',
  );
  const widens = items.filter(
    (item): item is Extract<RulePickerItem, { kind: 'widen' }> =>
      item.kind === 'widen',
  );
  const covered = items.filter(
    (item): item is Extract<RulePickerItem, { kind: 'covered' }> =>
      item.kind === 'covered',
  );
  const warnings = items.filter(
    (item): item is Extract<RulePickerItem, { kind: 'warning' }> =>
      item.kind === 'warning',
  );
  const news = items.filter(
    (item): item is Extract<RulePickerItem, { kind: 'new' }> =>
      item.kind === 'new',
  );

  // Buttons in tab order, excluding the information lines: the keyboard
  // handler has to map a focused button back to its item, and the two
  // lists would drift apart if it used `items` directly.
  const focusableItems = [...edits, ...creates, ...widens, ...news];

  /** The item with the current draft applied to its rule. */
  const pickedItem = (item: Extract<RulePickerItem, { kind: 'create' }>) => {
    const pattern = draftsRef.current[item.id] ?? vendorPatternOf(item.rule);
    if (!pattern) return item;
    return {
      ...item,
      rule: withVendorPattern(item.rule, pattern, payees),
    };
  };

  /** What the pattern's condition says, in the user's words. */
  const patternLabel = (pattern: VendorRulePattern) => {
    // A lookup, not a switch: every operator is covered here, and a
    // switch with a `default` would narrow the last branch to `never`.
    const labels: Record<VendorRulePattern['op'], string> = {
      is: t('is {{value}}', { value: pattern.value }),
      contains: t('contains {{value}}', { value: pattern.value }),
      matches: t('matches {{value}}', { value: pattern.value }),
    };
    return labels[pattern.op];
  };

  return (
    <View
      data-testid="import-review-rule-picker"
      style={{
        gap: 8,
        padding: 8,
        border: `1px solid ${theme.tableBorder}`,
        borderRadius: 6,
      }}
      onKeyDown={onKeyDown}
    >
      <Text>
        <Trans>Rules on this row</Trans>
      </Text>

      {edits.map((item, index) => (
        <Button
          key={item.id}
          ref={button => {
            buttonRefs.current[index] = button;
          }}
          variant="bare"
          // The field name and the rule's description are two flex items
          // in the button; without a gap they paint flush ("categoryFood").
          style={{ gap: 6 }}
          data-testid="import-review-rule-item"
          data-rule-id={item.ruleId}
          data-field={item.field}
          onPress={() => onPick(item)}
        >
          {item.fieldLabel ? (
            <Text
              data-testid="import-review-rule-field"
              style={{ color: theme.ruleLockText }}
            >
              {item.fieldLabel}
            </Text>
          ) : null}
          <Text data-testid="import-review-rule-description">
            {item.description}
          </Text>
        </Button>
      ))}

      {creates.length > 0 ||
      widens.length > 0 ||
      warnings.length > 0 ||
      news.length > 0 ? (
        <>
          <View
            style={{
              height: 1,
              backgroundColor: theme.tableBorder,
            }}
          />
          <Text style={{ color: theme.pageTextSubdued }}>
            <Trans>Or make a new rule</Trans>
          </Text>
          {creates.map((item, index) => {
            const pattern = drafts[item.id] ?? vendorPatternOf(item.rule);
            return (
              <View key={item.id} style={{ gap: 4 }}>
                <Button
                  ref={button => {
                    buttonRefs.current[edits.length + index] = button;
                  }}
                  variant="bare"
                  data-testid="import-review-rule-new"
                  onPress={() => onPick(pickedItem(item))}
                >
                  <Text>{item.description}</Text>
                  {pattern ? (
                    <Text
                      data-testid="import-review-rule-pattern"
                      style={{ color: theme.pageTextSubdued }}
                    >
                      {patternLabel(pattern)}
                    </Text>
                  ) : null}
                </Button>
                {pattern ? (
                  patternMissesRow(pattern, rawVendor) ? (
                    <Text
                      data-testid="import-review-rule-pattern-warning"
                      style={{ color: theme.warningText }}
                    >
                      <Trans>
                        This pattern does not match this row's vendor.
                      </Trans>
                    </Text>
                  ) : null
                ) : null}
                {editingId === item.id ? (
                  <View
                    style={{ gap: 4 }}
                    data-testid="import-review-rule-pattern-editor"
                    onKeyDown={event => {
                      // The field owns the keyboard. Escape cancels the
                      // edit; every other key stays inside it, so j/k
                      // cannot move to another item mid-edit.
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        setEditingId(null);
                        return;
                      }
                      event.stopPropagation();
                    }}
                  >
                    <TextField
                      label={t('Vendor pattern')}
                      inputAriaLabel={t('Vendor pattern')}
                      initialText={pattern.value}
                      testId="import-review-rule-pattern-input"
                      isValid={text =>
                        patternIsValid({ ...pattern, value: text })
                      }
                      errorText={
                        pattern.op === 'matches'
                          ? t('That is not a valid pattern.')
                          : t('Enter some text.')
                      }
                      onCommit={text => {
                        setDraft(item.id, { ...pattern, value: text });
                        setEditingId(null);
                      }}
                    />
                  </View>
                ) : null}
              </View>
            );
          })}
          {widens.map((item, index) => (
            <Button
              key={item.id}
              ref={button => {
                buttonRefs.current[edits.length + creates.length + index] =
                  button;
              }}
              variant="bare"
              data-testid="import-review-rule-widen"
              onPress={() => onPick(item)}
            >
              <Text>{item.description}</Text>
            </Button>
          ))}
          {covered.map(item => (
            <Text
              key={item.id}
              data-testid="import-review-rule-covered"
              style={{ color: theme.pageTextSubdued }}
            >
              {item.description}
            </Text>
          ))}
          {warnings.map(item => (
            <Text
              key={item.id}
              data-testid="import-review-rule-warning"
              style={{ color: theme.warningText }}
            >
              {item.description}
            </Text>
          ))}
          {news.map((item, index) => (
            <Button
              key={item.id}
              ref={button => {
                buttonRefs.current[
                  edits.length + creates.length + widens.length + index
                ] = button;
              }}
              variant="bare"
              data-testid="import-review-rule-create-new"
              onPress={() => onPick(item)}
            >
              <Text>{item.description}</Text>
            </Button>
          ))}
        </>
      ) : null}

      <Text style={{ color: theme.pageTextSubdued }}>
        {t(
          'j/k to move · Enter to choose · e to edit pattern · o to change operator · Escape to go back',
        )}
      </Text>
    </View>
  );
}
