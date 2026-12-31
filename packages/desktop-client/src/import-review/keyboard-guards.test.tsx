import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { EditorSuggestion } from './editor-mode';
import { EditorPicker } from './EditorPicker';
import { TextField } from './TextField';

const SUGGESTIONS: readonly EditorSuggestion[] = [
  { id: 'p-1', name: 'Blue Bottle' },
  { id: 'p-2', name: 'Kroger' },
];

describe('IME and repeat guards at the call sites', () => {
  describe('TextField', () => {
    function renderField() {
      const onCommit = vi.fn();
      render(
        <TextField
          label="Amount"
          initialText="$5.00"
          isValid={() => true}
          onCommit={onCommit}
        />,
      );
      return {
        onCommit,
        input: screen.getByTestId('import-review-editor-input'),
      };
    }

    it('commits on a normal Enter', () => {
      const { onCommit, input } = renderField();

      // The field ignores a commit of the text it already holds, so type
      // a new value before confirming.
      fireEvent.change(input, { target: { value: '$6.00' } });
      fireEvent.keyDown(input, { key: 'Enter' });

      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith('$6.00');
    });

    it('does not commit on the Enter that confirms an IME composition', () => {
      const { onCommit, input } = renderField();

      fireEvent.keyDown(input, { key: 'Enter', isComposing: true });

      expect(onCommit).not.toHaveBeenCalled();
    });

    it('does not commit when the vendor composition keyCode is 229', () => {
      const { onCommit, input } = renderField();

      fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });

      expect(onCommit).not.toHaveBeenCalled();
    });
  });

  describe('EditorPicker', () => {
    function renderPicker() {
      const onPick = vi.fn();
      render(
        <EditorPicker
          label="Payee"
          suggestions={SUGGESTIONS}
          initialText=""
          initialSuggestionId="p-1"
          allowNew={false}
          errorText="Unknown payee"
          onPick={onPick}
        />,
      );
      return {
        onPick,
        input: screen.getByTestId('import-review-editor-input'),
      };
    }

    it('does not pick on the Enter that confirms an IME composition', () => {
      const { onPick, input } = renderPicker();

      fireEvent.keyDown(input, { key: 'Enter', isComposing: true });

      expect(onPick).not.toHaveBeenCalled();
    });

    it('does not pick when the vendor composition keyCode is 229', () => {
      const { onPick, input } = renderPicker();

      fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });

      expect(onPick).not.toHaveBeenCalled();
    });

    it('picks once for a repeated Enter, not once per repeat', () => {
      const { onPick, input } = renderPicker();

      // The first press is a real one; the second is the OS auto-repeat
      // from the key being held down.
      fireEvent.keyDown(input, { key: 'Enter' });
      fireEvent.keyDown(input, { key: 'Enter', repeat: true });

      expect(onPick).toHaveBeenCalledTimes(1);
      expect(onPick).toHaveBeenCalledWith(SUGGESTIONS[0], 'Blue Bottle');
    });

    it('still moves the highlight on a repeated arrow key', () => {
      const { input } = renderPicker();

      // The field takes the focus on mount, so the first arrow moves off
      // the first item. A held arrow must keep moving through the list.
      fireEvent.keyDown(input, { key: 'ArrowDown', repeat: true });

      // The field starts on the first item, so a repeated arrow moves to
      // the second (index 1). Without repeat the guard would swallow it.
      expect(input.getAttribute('aria-activedescendant')).toMatch(/-option-1$/);
    });
  });
});
