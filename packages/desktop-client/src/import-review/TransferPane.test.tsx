import type {
  PreviewRow,
  ReviewAccount,
  ReviewPayee,
} from '@actual-app/core/server/transactions/import/review/index';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { TransferPane } from './TransferPane';

const ACCOUNTS: readonly ReviewAccount[] = [
  { id: 'a-1', name: 'Checking' },
  { id: 'a-2', name: 'Savings' },
];

const PAYEES: readonly ReviewPayee[] = [
  { id: 'p-1', name: 'Savings', transferAcct: 'a-2' },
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

describe('the transfer pane', () => {
  it('maps the Save transfer button to its key', () => {
    // The reported bug: Ctrl+Enter saved the transfer, but the button
    // gave no hint of the key. The cap must sit IN the button, like the
    // review's other keyed buttons.
    render(
      <TransferPane
        row={mkRow()}
        accounts={ACCOUNTS}
        payees={PAYEES}
        sourceAccountId="a-1"
        onCommit={vi.fn()}
      />,
    );

    const save = screen.getByTestId('import-review-transfer-save');
    expect(save).toHaveTextContent('Save transfer');
    expect(within(save).getByTestId('key-cap')).toHaveTextContent('Ctrl+Enter');
  });

  it('opens a rule-set transfer locked on the rule target', () => {
    // The row carries no transfer edit: a rule set the hidden transfer
    // payee. The caller passes the target, and the pane must show it
    // rather than opening with an empty field.
    render(
      <TransferPane
        row={mkRow()}
        accounts={ACCOUNTS}
        payees={PAYEES}
        sourceAccountId="a-1"
        ruledTransferAccountId="a-2"
        ruledByRuleDescription="Demo Coffee Shop → Savings"
        onCommit={vi.fn()}
      />,
    );

    expect(
      screen.getByTestId('import-review-transfer-locked'),
    ).toHaveTextContent('Set by a rule');
    expect(
      screen.getByTestId('import-review-transfer-rule-description'),
    ).toHaveTextContent('Demo Coffee Shop → Savings');
    expect(
      screen.getByTestId('import-review-transfer-target-locked'),
    ).toHaveTextContent('Savings');
    // No editable account choice.
    expect(screen.queryByTestId('import-review-transfer-target')).toBeNull();
  });

  it('focuses the locked target on open, with an accessible description', () => {
    render(
      <TransferPane
        row={mkRow()}
        accounts={ACCOUNTS}
        payees={PAYEES}
        sourceAccountId="a-1"
        ruledTransferAccountId="a-2"
        ruledByRuleDescription="Demo Coffee Shop → Savings"
        onCommit={vi.fn()}
      />,
    );

    const target = screen.getByTestId('import-review-transfer-target-locked');
    expect(target).toHaveFocus();
    expect(target).toHaveAttribute(
      'aria-label',
      'Transfer target set by a rule',
    );
    expect(target).toHaveAttribute(
      'aria-describedby',
      screen.getByTestId('import-review-transfer-locked').id,
    );
  });

  it('disables Save and Remove for a rule-set transfer', async () => {
    const onCommit = vi.fn();
    render(
      <TransferPane
        row={mkRow()}
        accounts={ACCOUNTS}
        payees={PAYEES}
        sourceAccountId="a-1"
        ruledTransferAccountId="a-2"
        onCommit={onCommit}
      />,
    );

    expect(screen.getByTestId('import-review-transfer-save')).toBeDisabled();
    expect(screen.getByTestId('import-review-transfer-remove')).toBeDisabled();
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(onCommit).not.toHaveBeenCalled();
  });
});
