import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { TestProviders } from '#mocks';

import { LeaveImportModal } from './LeaveImportModal';

function renderModal(error?: string) {
  const onKeep = vi.fn();
  const onSaveAndLeave = vi.fn();
  const onDiscardAndLeave = vi.fn();

  render(
    <LeaveImportModal
      decided={3}
      edited={1}
      onKeep={onKeep}
      onSaveAndLeave={onSaveAndLeave}
      onDiscardAndLeave={onDiscardAndLeave}
      error={error}
    />,
    { wrapper: TestProviders },
  );

  return { onKeep, onSaveAndLeave, onDiscardAndLeave };
}

describe('the leave import dialog', () => {
  it('shows the save failure inside the dialog, where the user can see it', () => {
    renderModal('This review is too big to save. Apply it, or throw it away.');

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('This review is too big to save.');
    expect(alert).toHaveTextContent('Apply it, or throw it away.');
  });

  it('does not show an alert when saving has not failed', () => {
    renderModal();

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('still calls each button handler', () => {
    const { onKeep, onSaveAndLeave, onDiscardAndLeave } = renderModal();

    fireEvent.click(screen.getByTestId('import-review-leave-keep'));
    expect(onKeep).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('import-review-leave-save'));
    expect(onSaveAndLeave).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('import-review-leave-discard'));
    expect(onDiscardAndLeave).toHaveBeenCalledTimes(1);
  });
});
