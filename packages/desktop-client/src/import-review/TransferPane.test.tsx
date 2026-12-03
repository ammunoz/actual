import type {
  PreviewRow,
  ReviewAccount,
  ReviewPayee,
} from '@actual-app/core/server/transactions/import/review/index';
import { render, screen, within } from '@testing-library/react';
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
});
