import { TextOneLine } from '@actual-app/components/text-one-line';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { columnStyle, REVIEW_COLUMNS, ReviewColumns } from './review-columns';
import type { ReviewCell } from './review-columns';

/** A cell whose content names it, so the order can be asserted. */
function cell(name: string): ReviewCell {
  return { testId: `cell-${name}`, children: name };
}

describe('the review column template', () => {
  it('gives the notes a fixed 150px column that does not shrink', () => {
    expect(REVIEW_COLUMNS.notes).toBe(150);

    const style = columnStyle(REVIEW_COLUMNS.notes);
    expect(style.width).toBe(150);
    expect(style.flexShrink).toBe(0);
  });

  it('renders six cells in order: date, payee, category, notes, amount, status', () => {
    const { container } = render(
      <ReviewColumns
        date={cell('date')}
        payee={cell('payee')}
        category={cell('category')}
        notes={cell('notes')}
        amount={cell('amount')}
        status={cell('status')}
      />,
    );

    const order = Array.from(container.querySelectorAll('[data-testid]')).map(
      element => element.getAttribute('data-testid'),
    );
    expect(order).toEqual([
      'cell-date',
      'cell-payee',
      'cell-category',
      'cell-notes',
      'cell-amount',
      'cell-status',
    ]);

    for (const name of [
      'date',
      'payee',
      'category',
      'notes',
      'amount',
      'status',
    ]) {
      expect(screen.getByTestId(`cell-${name}`)).toHaveTextContent(name);
    }
  });

  it('keeps a long note on one line with an ellipsis and a full-value tooltip', () => {
    // ImportPage puts the note in a `TextOneLine` with a `title` of the
    // whole value: the fixed-width column then truncates the visible text
    // while the tooltip still carries what was cut off.
    const longNote = 'A deliberately very long note about this transaction';
    render(
      <ReviewColumns
        date={cell('date')}
        payee={cell('payee')}
        category={cell('category')}
        notes={{
          testId: 'cell-notes',
          children: <TextOneLine title={longNote}>{longNote}</TextOneLine>,
        }}
        amount={cell('amount')}
        status={cell('status')}
      />,
    );

    const note = screen.getByTestId('cell-notes');
    expect(note).toHaveTextContent(longNote);

    const text = screen.getByText(longNote);
    expect(text).toHaveAttribute('title', longNote);
    expect(text).toHaveStyle({
      whiteSpace: 'nowrap',
      textOverflow: 'ellipsis',
      overflow: 'hidden',
    });
  });
});
