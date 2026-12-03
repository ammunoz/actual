import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { RulePicker } from './RulePicker';
import type { RulePickerItem } from './RulePicker';

const items: readonly RulePickerItem[] = [
  {
    kind: 'edit',
    id: 'rule-1',
    field: 'payee',
    fieldLabel: 'payee',
    description: 'SQ *BLUE BOTTLE → Kroger',
    ruleId: 'rule-1',
  },
  {
    kind: 'edit',
    id: 'rule-2',
    field: 'category',
    fieldLabel: 'category',
    description: 'Kroger → Food',
    ruleId: 'rule-2',
  },
];

const withNew: readonly RulePickerItem[] = [
  ...items,
  { kind: 'new', id: 'create-new-rule', description: 'Add new rule' },
];

function renderPicker() {
  const onPick = vi.fn();
  render(<RulePicker items={items} onPick={onPick} payees={[]} />);
  const buttons = screen.getAllByTestId('import-review-rule-item');
  const picker = screen.getByTestId('import-review-rule-picker');
  return { onPick, buttons, picker };
}

function renderPickerWithNew() {
  const onPick = vi.fn();
  render(<RulePicker items={withNew} onPick={onPick} payees={[]} />);
  const buttons = screen.getAllByTestId('import-review-rule-item');
  const newButton = screen.getByTestId('import-review-rule-create-new');
  const picker = screen.getByTestId('import-review-rule-picker');
  return { onPick, buttons, newButton, picker };
}

describe('the rule picker', () => {
  it('takes the focus on the first item when it opens', () => {
    const { buttons } = renderPicker();

    expect(document.activeElement).toBe(buttons[0]);
  });

  it('moves with j and k, and wraps at both ends', () => {
    const { buttons, picker } = renderPicker();

    fireEvent.keyDown(picker, { key: 'j' });
    expect(document.activeElement).toBe(buttons[1]);

    fireEvent.keyDown(picker, { key: 'j' });
    expect(document.activeElement).toBe(buttons[0]);

    fireEvent.keyDown(picker, { key: 'k' });
    expect(document.activeElement).toBe(buttons[1]);
  });

  it('ignores navigation keys during IME composition', () => {
    const { buttons, picker } = renderPicker();

    fireEvent.keyDown(picker, { key: 'j', isComposing: true });
    expect(document.activeElement).toBe(buttons[0]);

    fireEvent.keyDown(picker, { key: 'j', keyCode: 229 });
    expect(document.activeElement).toBe(buttons[0]);
  });

  it('still moves on a repeated navigation key', () => {
    const { buttons, picker } = renderPicker();

    fireEvent.keyDown(picker, { key: 'j', repeat: true });

    expect(document.activeElement).toBe(buttons[1]);
  });

  it('lands k on the last item when nothing is focused', () => {
    const { buttons, picker } = renderPicker();
    // The pane focuses its first item on open. A click elsewhere in the
    // dialog can take that focus away; the next `k` must not land one
    // short of the end.
    (document.activeElement as HTMLElement).blur();

    fireEvent.keyDown(picker, { key: 'k' });
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
  });

  it("names the field each rule owns on the rule's own button", () => {
    const { buttons } = renderPicker();

    expect(within(buttons[0]).getByText('payee')).toBeInTheDocument();
    expect(within(buttons[1]).getByText('category')).toBeInTheDocument();
    expect(buttons[0]).toHaveAttribute('data-field', 'payee');
    expect(buttons[1]).toHaveAttribute('data-field', 'category');
  });

  it('offers a blank rule below the rule-derived ones', () => {
    const { newButton, onPick } = renderPickerWithNew();

    expect(newButton).toHaveTextContent('Add new rule');
    expect(screen.getByText('Or make a new rule')).toBeInTheDocument();

    newButton.click();
    expect(onPick).toHaveBeenCalledWith({
      kind: 'new',
      id: 'create-new-rule',
      description: 'Add new rule',
    });
  });

  it('keeps the first rule focused when a blank rule is offered', () => {
    const { buttons, newButton } = renderPickerWithNew();

    // Opening on the blank item would put a durable action one Enter away.
    expect(document.activeElement).toBe(buttons[0]);
    expect(document.activeElement).not.toBe(newButton);
  });

  it('reaches the blank rule with j and wraps back to the first', () => {
    const { buttons, newButton, picker } = renderPickerWithNew();

    fireEvent.keyDown(picker, { key: 'j' });
    expect(document.activeElement).toBe(buttons[1]);
    fireEvent.keyDown(picker, { key: 'j' });
    expect(document.activeElement).toBe(newButton);
    fireEvent.keyDown(picker, { key: 'j' });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(picker, { key: 'k' });
    expect(document.activeElement).toBe(newButton);
  });

  const vendorCreate = (
    overrides: Partial<Extract<RulePickerItem, { kind: 'create' }>> = {},
  ): Extract<RulePickerItem, { kind: 'create' }> => ({
    kind: 'create',
    id: 'new-vendor-to-payee',
    description: 'always this payee for this vendor',
    rule: {
      stage: 'pre',
      conditionsOp: 'and',
      conditions: [
        { field: 'imported_payee', op: 'contains', value: 'BLUE BOTTLE' },
      ],
      actions: [{ op: 'set', field: 'payee_name', value: 'Kroger' }],
    },
    message: 'Rule created.',
    ...overrides,
  });

  function renderVendorPicker(
    extra: readonly RulePickerItem[] = [],
    rawVendor = 'SQ *BLUE BOTTLE 12345',
  ) {
    const onPick = vi.fn();
    render(
      <RulePicker
        items={[vendorCreate(), ...extra]}
        onPick={onPick}
        rawVendor={rawVendor}
        payees={[]}
      />,
    );
    const picker = screen.getByTestId('import-review-rule-picker');
    const create = screen.getByTestId('import-review-rule-new');
    return { onPick, picker, create };
  }

  it('shows the pattern the create item would write', () => {
    renderVendorPicker();

    expect(screen.getByTestId('import-review-rule-pattern')).toHaveTextContent(
      'contains BLUE BOTTLE',
    );
  });

  it('edits the pattern with e and commits it with Enter', () => {
    const { onPick, picker, create } = renderVendorPicker();

    fireEvent.keyDown(picker, { key: 'e' });
    const input = screen.getByTestId('import-review-rule-pattern-input');
    fireEvent.change(input, { target: { value: 'STARBUCKS' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    // Committing closes the field. Choosing the item then picks the rule
    // with the edited condition — the caller never sees the old pattern.
    expect(
      screen.queryByTestId('import-review-rule-pattern-editor'),
    ).not.toBeInTheDocument();
    expect(onPick).not.toHaveBeenCalled();

    create.click();
    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'create',
        rule: expect.objectContaining({
          conditions: [
            { field: 'imported_payee', op: 'contains', value: 'STARBUCKS' },
          ],
        }),
      }),
    );
  });

  it('picks the committed draft when the button is clicked mid-edit', () => {
    // In a browser, clicking the button blurs the input, which commits the
    // text through TextField's onUpdate in the same interaction. The pick
    // must see that text, not the pattern from when the field opened.
    const { onPick, picker, create } = renderVendorPicker();

    fireEvent.keyDown(picker, { key: 'e' });
    const input = screen.getByTestId('import-review-rule-pattern-input');
    fireEvent.change(input, { target: { value: 'STARBUCKS' } });
    fireEvent.blur(input);
    create.click();

    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({
        rule: expect.objectContaining({
          conditions: [
            { field: 'imported_payee', op: 'contains', value: 'STARBUCKS' },
          ],
        }),
      }),
    );
  });

  it('cycles the operator with o', () => {
    const { onPick, picker, create } = renderVendorPicker();

    // is → contains → matches → is, starting from the rule's `contains`.
    fireEvent.keyDown(picker, { key: 'o' });
    expect(screen.getByTestId('import-review-rule-pattern')).toHaveTextContent(
      'matches BLUE BOTTLE',
    );

    fireEvent.keyDown(picker, { key: 'o' });
    expect(screen.getByTestId('import-review-rule-pattern')).toHaveTextContent(
      'is BLUE BOTTLE',
    );

    fireEvent.keyDown(picker, { key: 'o' });
    expect(screen.getByTestId('import-review-rule-pattern')).toHaveTextContent(
      'contains BLUE BOTTLE',
    );

    create.click();
    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({
        rule: expect.objectContaining({
          conditions: [
            { field: 'imported_payee', op: 'contains', value: 'BLUE BOTTLE' },
          ],
        }),
      }),
    );
  });

  it('blocks an invalid regex while editing', () => {
    const { onPick, picker } = renderVendorPicker();

    // contains → matches
    fireEvent.keyDown(picker, { key: 'o' });
    fireEvent.keyDown(picker, { key: 'e' });
    const input = screen.getByTestId('import-review-rule-pattern-input');
    fireEvent.change(input, { target: { value: '[' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onPick).not.toHaveBeenCalled();
    expect(
      screen.getByText('That is not a valid pattern.'),
    ).toBeInTheDocument();
    expect(input).toBeInTheDocument();
  });

  it('keeps j and k inert while the pattern field is open', () => {
    const { picker } = renderVendorPicker([
      { kind: 'new', id: 'blank', description: 'Add new rule' },
    ]);

    fireEvent.keyDown(picker, { key: 'e' });
    const input = screen.getByTestId('import-review-rule-pattern-input');
    const focusedBefore = document.activeElement;

    fireEvent.keyDown(input, { key: 'j' });
    fireEvent.keyDown(input, { key: 'k' });
    expect(document.activeElement).toBe(focusedBefore);
  });

  it('Escape cancels an edit without applying it', () => {
    const { onPick, picker, create } = renderVendorPicker();

    fireEvent.keyDown(picker, { key: 'e' });
    const input = screen.getByTestId('import-review-rule-pattern-input');
    fireEvent.change(input, { target: { value: 'OTHER' } });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(
      screen.queryByTestId('import-review-rule-pattern-editor'),
    ).not.toBeInTheDocument();
    create.click();
    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({
        rule: expect.objectContaining({
          conditions: [
            { field: 'imported_payee', op: 'contains', value: 'BLUE BOTTLE' },
          ],
        }),
      }),
    );
  });

  it('warns when a contains pattern would not match the row', () => {
    renderVendorPicker([], 'TOTALLY DIFFERENT VENDOR');

    expect(
      screen.getByTestId('import-review-rule-pattern-warning'),
    ).toBeInTheDocument();
  });

  it('offers a widen item when one is provided', () => {
    const { onPick } = renderVendorPicker([
      {
        kind: 'widen',
        id: 'widen-rule-1',
        description:
          'Widen existing rule: BLUE BOTTLE → Kroger → contains BLUE BOTTLE',
        rule: {
          id: 'rule-1',
          stage: 'pre',
          conditionsOp: 'and',
          conditions: [
            { field: 'imported_payee', op: 'contains', value: 'BLUE BOTTLE' },
          ],
          actions: [{ op: 'set', field: 'payee_name', value: 'Kroger' }],
        },
        originalRule: {
          id: 'rule-1',
          stage: 'pre',
          conditionsOp: 'and',
          conditions: [
            {
              op: 'is',
              field: 'imported_payee',
              value: 'SQ *BLUE BOTTLE 12345',
            },
          ],
          actions: [{ op: 'set', field: 'payee_name', value: 'Kroger' }],
        },
      },
    ]);
    const widen = screen.getByTestId('import-review-rule-widen');

    expect(widen).toBeInTheDocument();
    widen.click();
    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'widen', id: 'widen-rule-1' }),
    );
  });

  it('shows a covered line instead of an action', () => {
    const { onPick } = renderVendorPicker([
      {
        kind: 'covered',
        id: 'covered-new-vendor-to-payee',
        description: 'Already covered by an existing rule',
      },
    ]);

    expect(screen.getByTestId('import-review-rule-covered')).toHaveTextContent(
      'Already covered by an existing rule',
    );
    expect(onPick).not.toHaveBeenCalled();
  });

  it('still edits a create item below a covered line', () => {
    const { onPick, picker } = renderVendorPicker([
      {
        kind: 'covered',
        id: 'covered-other',
        description: 'Already covered by an existing rule',
      },
    ]);

    // The information line has no button and must not shift the mapping
    // from the focused create button back to its item.
    fireEvent.keyDown(picker, { key: 'o' });
    expect(screen.getByTestId('import-review-rule-pattern')).toHaveTextContent(
      'matches BLUE BOTTLE',
    );
    screen.getByTestId('import-review-rule-new').click();
    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({
        rule: expect.objectContaining({
          conditions: [
            { field: 'imported_payee', op: 'matches', value: 'BLUE BOTTLE' },
          ],
        }),
      }),
    );
  });

  it('wraps j and k over buttons only, with a covered line between them', () => {
    // A covered line is not focusable. Navigating over it with the old
    // `items.length` would wrap onto an undefined button ref.
    const { picker } = renderVendorPicker([
      {
        kind: 'covered',
        id: 'covered-other',
        description: 'Already covered by an existing rule',
      },
      { kind: 'new', id: 'blank', description: 'Add new rule' },
    ]);
    const create = screen.getByTestId('import-review-rule-new');
    const blank = screen.getByTestId('import-review-rule-create-new');

    expect(document.activeElement).toBe(create);
    fireEvent.keyDown(picker, { key: 'j' });
    expect(document.activeElement).toBe(blank);
    fireEvent.keyDown(picker, { key: 'j' });
    expect(document.activeElement).toBe(create);
    fireEvent.keyDown(picker, { key: 'k' });
    expect(document.activeElement).toBe(blank);
  });

  it('refocuses the item after committing an edit', () => {
    const { picker, create } = renderVendorPicker();

    fireEvent.keyDown(picker, { key: 'e' });
    const input = screen.getByTestId('import-review-rule-pattern-input');
    fireEvent.change(input, { target: { value: 'STARBUCKS' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(document.activeElement).toBe(create);
  });

  it('refocuses the item after cancelling an edit', () => {
    const { picker, create } = renderVendorPicker();

    fireEvent.keyDown(picker, { key: 'e' });
    const input = screen.getByTestId('import-review-rule-pattern-input');
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(document.activeElement).toBe(create);
  });

  it('names the inline input and announces a refused pattern', () => {
    const { picker } = renderVendorPicker();

    fireEvent.keyDown(picker, { key: 'e' });
    const input = screen.getByTestId('import-review-rule-pattern-input');
    expect(input).toHaveAttribute('aria-label', 'Vendor pattern');

    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('alert')).toHaveTextContent('Enter some text.');
  });

  it('walks an edit, a rule-derived offer and the blank rule together', () => {
    const mixed: readonly RulePickerItem[] = [
      {
        kind: 'edit',
        id: 'rule-1',
        field: 'payee',
        fieldLabel: 'payee',
        description: 'SQ *BLUE BOTTLE → Kroger',
        ruleId: 'rule-1',
      },
      {
        kind: 'create',
        id: 'new-vendor-to-payee',
        description: 'always this payee for this vendor',
        rule: {
          stage: 'pre',
          conditionsOp: 'and',
          conditions: [
            { field: 'imported_payee', op: 'is', value: 'POS PURCHASE 4251' },
          ],
          actions: [{ op: 'set', field: 'payee_name', value: 'Kroger' }],
        },
        message: 'Rule created.',
      },
      { kind: 'new', id: 'create-new-rule', description: 'Add new rule' },
    ];
    render(<RulePicker items={mixed} onPick={vi.fn()} payees={[]} />);
    const edit = screen.getAllByTestId('import-review-rule-item')[0];
    const create = screen.getByTestId('import-review-rule-new');
    const blank = screen.getByTestId('import-review-rule-create-new');
    const picker = screen.getByTestId('import-review-rule-picker');

    // The three kinds share one flat index array; an off-by-one would
    // send `j` back to an already-visited item instead of the next one.
    fireEvent.keyDown(picker, { key: 'j' });
    expect(document.activeElement).toBe(create);
    fireEvent.keyDown(picker, { key: 'j' });
    expect(document.activeElement).toBe(blank);
    fireEvent.keyDown(picker, { key: 'j' });
    expect(document.activeElement).toBe(edit);
  });
});
