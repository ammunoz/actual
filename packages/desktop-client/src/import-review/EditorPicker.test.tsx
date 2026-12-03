import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { EditorSuggestion } from './editor-mode';
import { EditorPicker } from './EditorPicker';

// Enough options to overflow the list: the regression was that these rows
// squashed on a short screen instead of the list scrolling.
const MANY_SUGGESTIONS: readonly EditorSuggestion[] = Array.from(
  { length: 48 },
  (_, i) => ({
    id: `p-${i}`,
    name: `Payee ${i}`,
    groupName: i < 24 ? 'Group A' : 'Group B',
  }),
);

describe('EditorPicker option sizing', () => {
  it('keeps every option and group header at full height so the list scrolls', () => {
    render(
      <EditorPicker
        label="Payee"
        suggestions={MANY_SUGGESTIONS}
        initialText=""
        allowNew={false}
        errorText="Unknown payee"
        onPick={vi.fn()}
      />,
    );

    const options = screen.getAllByTestId('import-review-editor-option');
    expect(options).toHaveLength(MANY_SUGGESTIONS.length);
    for (const option of options) {
      // `View` sets min-height 0, so without `flexShrink: 0` these rows
      // shrink on a short viewport and become illegible.
      expect(option).toHaveStyle({ flexShrink: '0' });
    }

    const groups = screen.getAllByTestId('import-review-editor-group');
    expect(groups).toHaveLength(2);
    for (const group of groups) {
      expect(group).toHaveStyle({ flexShrink: '0' });
    }

    // The list itself still scrolls rather than growing without bound.
    expect(screen.getByRole('listbox')).toHaveStyle({ overflowY: 'auto' });
  });
});
