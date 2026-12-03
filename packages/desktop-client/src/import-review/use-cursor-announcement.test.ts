import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ANNOUNCEMENT_SETTLE_MS,
  useCursorAnnouncement,
} from './use-cursor-announcement';

describe('useCursorAnnouncement', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  type Props = {
    focusedIndex: number;
    hasRows: boolean;
    getText: () => string;
  };

  const setup = (props: Props) =>
    renderHook(
      ({ focusedIndex, hasRows, getText }: Props) =>
        useCursorAnnouncement(focusedIndex, hasRows, getText),
      { initialProps: props },
    );

  it('settles a burst of cursor moves into one announcement of the last row', async () => {
    const getText = vi.fn(() => 'Row 3 of 20');
    const { result, rerender } = setup({
      focusedIndex: 0,
      hasRows: true,
      getText,
    });

    rerender({ focusedIndex: 1, hasRows: true, getText });
    rerender({ focusedIndex: 2, hasRows: true, getText });
    rerender({ focusedIndex: 3, hasRows: true, getText });

    // No row was announced before the cursor settled.
    expect(result.current).toBe('');
    await act(() => vi.advanceTimersByTime(ANNOUNCEMENT_SETTLE_MS - 1));
    expect(result.current).toBe('');
    await act(() => vi.advanceTimersByTime(1));

    // The timer fired ONCE, using the latest facts, not once per move.
    expect(result.current).toBe('Row 3 of 20');
    expect(getText).toHaveBeenCalledTimes(1);
  });

  it('announces when rows first become available', async () => {
    const getText = vi.fn(() => 'Row 1 of 20');
    const { result, rerender } = setup({
      focusedIndex: 0,
      hasRows: false,
      getText,
    });

    await act(() => vi.advanceTimersByTime(ANNOUNCEMENT_SETTLE_MS));
    expect(result.current).toBe('');

    rerender({ focusedIndex: 0, hasRows: true, getText });
    await act(() => vi.advanceTimersByTime(ANNOUNCEMENT_SETTLE_MS));
    expect(result.current).toBe('Row 1 of 20');
  });

  it('does not re-announce when only the row facts change', async () => {
    const { result, rerender } = setup({
      focusedIndex: 0,
      hasRows: true,
      getText: () => 'Row 1 of 20: old payee',
    });
    await act(() => vi.advanceTimersByTime(ANNOUNCEMENT_SETTLE_MS));
    expect(result.current).toBe('Row 1 of 20: old payee');

    rerender({
      focusedIndex: 0,
      hasRows: true,
      getText: () => 'Row 1 of 20: edited payee',
    });
    await act(() => vi.advanceTimersByTime(ANNOUNCEMENT_SETTLE_MS));
    expect(result.current).toBe('Row 1 of 20: old payee');
  });

  it('cancels the pending announcement on unmount', async () => {
    const getText = vi.fn(() => 'Row 1 of 20');
    const { unmount } = setup({ focusedIndex: 0, hasRows: true, getText });

    unmount();
    await act(() => vi.advanceTimersByTime(ANNOUNCEMENT_SETTLE_MS));
    expect(getText).not.toHaveBeenCalled();
  });
});
