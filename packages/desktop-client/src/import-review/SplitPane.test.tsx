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
});
