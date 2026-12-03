import type {
  PreviewEdits,
  PreviewRow,
  ReviewCategory,
} from '@actual-app/core/server/transactions/import/review/index';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { SplitPane } from './SplitPane';

const CATEGORIES: readonly ReviewCategory[] = [
  { id: 'c-food', name: 'Groceries', groupName: 'Food' },
  { id: 'c-fun', name: 'Fun', groupName: 'Fun' },
  // The same name in another group: the case the group name exists for.
  { id: 'c-food-2', name: 'Groceries', groupName: 'Everyday' },
];

function mkRow(overrides: Partial<PreviewRow> = {}): PreviewRow {
  return {
    accountId: 'a-1',
    importedId: 'fit-1',
    date: '2026-09-07',
    amountCents: -2500,
    payeeRaw: 'Demo Coffee Shop',
    payeeCanonical: 'Demo Coffee Shop',
    payeeMatchSource: 'none',
    previewKey: 'row-0',
    flags: [],
    decision: 'pending',
    edits: {},
    ...overrides,
  };
}

describe('the split pane', () => {
  it('maps the Save split button to its key', () => {
    // Symmetry with the transfer pane: Ctrl+Enter saves the split, and
    // the button must carry the same key cap as its counterpart.
    render(
      <SplitPane row={mkRow()} categories={CATEGORIES} onCommit={vi.fn()} />,
    );

    const save = screen.getByTestId('import-review-split-save');
    expect(save).toHaveTextContent('Save split');
    expect(within(save).getByTestId('key-cap')).toHaveTextContent('Ctrl+Enter');
  });

  it('points a leg at its own category', async () => {
    // A leg whose category is "Groceries" in the group "Everyday". The
    // name is not unique, so the picker points at the leg's own
    // category — and confirming straight away keeps it, instead of
    // committing the other "Groceries" into the split.
    const onCommit = vi.fn<(edits: PreviewEdits) => void>();
    render(
      <SplitPane
        row={mkRow({
          edits: {
            splits: [
              { amountCents: -1500, categoryId: 'c-food-2' },
              { amountCents: -1000, categoryId: 'c-fun' },
            ],
          },
        })}
        categories={CATEGORIES}
        onCommit={onCommit}
      />,
    );

    const legs = screen.getAllByTestId('import-review-split-leg');
    const firstLeg = within(legs[0]);
    // The pane has a picker per leg, and only the focused one may claim
    // the focus — so the list is closed until the field is focused.
    await userEvent.click(
      firstLeg.getByTestId('import-review-split-leg-category-0'),
    );

    const firstLegOptions = firstLeg.queryAllByTestId(
      'import-review-editor-option',
    );
    expect(
      [...firstLegOptions].map(option => option.getAttribute('aria-label')),
    ).toEqual(['Groceries, Food', 'Groceries, Everyday']);
    expect(
      [...firstLegOptions].map(option =>
        option.getAttribute('data-highlighted'),
      ),
    ).toEqual(['false', 'true']);

    // Confirming straight away keeps the leg's own category.
    await userEvent.keyboard('{Enter}');

    // And saving the split keeps it there.
    await userEvent.click(screen.getByRole('button', { name: 'Save split' }));

    expect(onCommit).toHaveBeenCalledTimes(1);
    const committed = onCommit.mock.calls[0][0];
    expect(committed.splits?.[0]?.categoryId).toBe('c-food-2');
  });

  it('commits a typed amount when a button takes the focus', async () => {
    // The reported bug: type -6.50 into leg 1, click "Add leg" without
    // pressing Enter, and the new leg used the OLD draft's residual (0).
    // Blurring the field on the button click must commit -650 first.
    const onCommit = vi.fn<(edits: PreviewEdits) => void>();
    render(
      <SplitPane row={mkRow()} categories={CATEGORIES} onCommit={onCommit} />,
    );

    const firstAmount = screen.getByTestId('import-review-split-leg-amount-0');
    await userEvent.clear(firstAmount);
    await userEvent.type(firstAmount, '-6.50');
    // No Enter: clicking the button is what blurs the field.
    await userEvent.click(screen.getByTestId('import-review-split-add'));

    // The third leg now takes the real remainder: -2500 - (-650 + -1250)
    // = -600, i.e. 6.00 — not 0.00 as it was when the draft was stale.
    const thirdAmount = screen.getByTestId('import-review-split-leg-amount-2');
    expect(thirdAmount).toHaveValue('-6.00');

    // The draft now holds the typed amount: the three legs sum to the
    // row amount exactly, which the footer reports as balanced.
    expect(
      screen.getByTestId('import-review-split-residual'),
    ).toHaveTextContent('The legs add up to the row amount');
  });

  it('opens a matched split with its real allocation', () => {
    // A row that matched a split in the budget carries the legs as display
    // context (not edits). Pressing s must show those legs, not a fresh
    // half/half pair.
    render(
      <SplitPane
        row={mkRow({
          existingSplitLegs: [
            { amountCents: -1500, categoryId: 'c-food' },
            { amountCents: -600, categoryId: 'c-fun' },
            { amountCents: -400, categoryId: 'c-food-2' },
          ],
        })}
        categories={CATEGORIES}
        onCommit={vi.fn()}
      />,
    );

    const amounts = [0, 1, 2].map(index =>
      screen.getByTestId(`import-review-split-leg-amount-${index}`),
    );
    expect(amounts.map(field => (field as HTMLInputElement).value)).toEqual([
      '-15.00',
      '-6.00',
      '-4.00',
    ]);
    expect(screen.queryByText(/New split/)).toBeNull();
  });

  it('labels a freshly seeded split as a starting point', () => {
    render(
      <SplitPane row={mkRow()} categories={CATEGORIES} onCommit={vi.fn()} />,
    );
    expect(screen.getByText(/New split/)).toBeVisible();
  });

  it('funds a new leg from a balanced split so none opens at zero', async () => {
    render(
      <SplitPane row={mkRow()} categories={CATEGORIES} onCommit={vi.fn()} />,
    );
    // The split opens as two balanced halves (-12.50 / -12.50).
    await userEvent.click(screen.getByTestId('import-review-split-add'));

    const amounts = [0, 1, 2].map(index =>
      screen.getByTestId(`import-review-split-leg-amount-${index}`),
    );
    expect(amounts.map(field => (field as HTMLInputElement).value)).toEqual([
      '-8.34',
      '-8.33',
      '-8.33',
    ]);
  });

  it("focuses the new leg's category picker after adding a leg", async () => {
    // The new leg is deliberately uncategorized, so the user has to fill
    // its category before the split can be saved. Take them straight to
    // that field, with its list open, instead of leaving them to find it.
    render(
      <SplitPane row={mkRow()} categories={CATEGORIES} onCommit={vi.fn()} />,
    );
    await userEvent.click(screen.getByTestId('import-review-split-add'));

    const newCategory = screen.getByTestId(
      'import-review-split-leg-category-2',
    );
    expect(newCategory).toHaveFocus();
    expect(newCategory).toHaveAttribute('aria-expanded', 'true');
  });

  it("focuses the new leg's category from a keyboard-only Add leg", async () => {
    // The review is keyboard-driven: Tab to the button and press Enter,
    // not just a pointer click. The new leg still has to take the focus.
    render(
      <SplitPane row={mkRow()} categories={CATEGORIES} onCommit={vi.fn()} />,
    );
    const add = screen.getByTestId('import-review-split-add');
    // Walk the form the way Tab does, instead of calling `focus()` on the
    // node: the latter is a DOM change outside Testing Library's act.
    for (let i = 0; i < 10 && document.activeElement !== add; i++) {
      await userEvent.tab();
    }
    expect(add).toHaveFocus();
    await userEvent.keyboard('{Enter}');

    const newCategory = screen.getByTestId(
      'import-review-split-leg-category-2',
    );
    expect(newCategory).toHaveFocus();
    expect(newCategory).toHaveAttribute('aria-expanded', 'true');
  });

  it('names the uncategorized leg when saving is refused', async () => {
    const onCommit = vi.fn<(edits: PreviewEdits) => void>();
    render(
      <SplitPane
        row={mkRow({
          edits: {
            splits: [
              { amountCents: -1500, categoryId: 'c-food' },
              { amountCents: -1000 },
            ],
          },
        })}
        categories={CATEGORIES}
        onCommit={onCommit}
      />,
    );

    await userEvent.click(screen.getByTestId('import-review-split-save'));

    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByTestId('import-review-split-problem')).toHaveTextContent(
      'Leg 2 has no category',
    );
    let legs = screen.getAllByTestId('import-review-split-leg');
    expect(legs[1]).toHaveAttribute('data-uncategorized', 'true');
    expect(legs[0]).not.toHaveAttribute('data-uncategorized');

    // Filling in the named leg clears its marker AND the problem: leaving
    // the generic SPLIT-005 sentence up until the next save would say
    // something that is no longer true.
    await userEvent.click(
      within(legs[1]).getByTestId('import-review-split-leg-category-1'),
    );
    await userEvent.click(within(legs[1]).getByRole('option', { name: 'Fun' }));

    legs = screen.getAllByTestId('import-review-split-leg');
    expect(legs[1]).not.toHaveAttribute('data-uncategorized');
    expect(screen.queryByTestId('import-review-split-problem')).toBeNull();
  });

  it('refuses a split the rule made a transfer, and says a rule did it', async () => {
    const onCommit = vi.fn<(edits: PreviewEdits) => void>();
    render(
      <SplitPane
        row={mkRow()}
        categories={CATEGORIES}
        transferAccountId="a-savings"
        transferSetByRule
        onCommit={onCommit}
      />,
    );

    await userEvent.click(screen.getByTestId('import-review-split-save'));

    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByTestId('import-review-split-problem')).toHaveTextContent(
      'A rule makes this row a transfer, so it cannot be split',
    );
  });

  it('refuses a split for a transfer the user set', async () => {
    const onCommit = vi.fn<(edits: PreviewEdits) => void>();
    render(
      <SplitPane
        row={mkRow()}
        categories={CATEGORIES}
        transferAccountId="a-savings"
        onCommit={onCommit}
      />,
    );

    await userEvent.click(screen.getByTestId('import-review-split-save'));

    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByTestId('import-review-split-problem')).toHaveTextContent(
      'A row cannot be both a transfer and a split',
    );
  });

  it('advances the named leg when only one of two is fixed', async () => {
    render(
      <SplitPane
        row={mkRow({
          edits: {
            splits: [{ amountCents: -1500 }, { amountCents: -1000 }],
          },
        })}
        categories={CATEGORIES}
        onCommit={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByTestId('import-review-split-save'));

    let legs = screen.getAllByTestId('import-review-split-leg');
    expect(screen.getByTestId('import-review-split-problem')).toHaveTextContent(
      'Leg 1 has no category',
    );
    expect(legs[0]).toHaveAttribute('data-uncategorized', 'true');
    expect(legs[1]).not.toHaveAttribute('data-uncategorized');

    await userEvent.click(
      within(legs[0]).getByTestId('import-review-split-leg-category-0'),
    );
    await userEvent.click(within(legs[0]).getByRole('option', { name: 'Fun' }));

    legs = screen.getAllByTestId('import-review-split-leg');
    expect(screen.getByTestId('import-review-split-problem')).toHaveTextContent(
      'Leg 2 has no category',
    );
    expect(legs[0]).not.toHaveAttribute('data-uncategorized');
    expect(legs[1]).toHaveAttribute('data-uncategorized', 'true');
  });
});
