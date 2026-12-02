import { shouldApplySuggestion } from './setup-suggestion';

describe('shouldApplySuggestion', () => {
  it('applies a result from the current file when no account was picked', () => {
    expect(
      shouldApplySuggestion({ pick: 1, currentPick: 1, accountPicked: false }),
    ).toBe(true);
  });

  it('ignores a result from an older file', () => {
    expect(
      shouldApplySuggestion({ pick: 1, currentPick: 2, accountPicked: false }),
    ).toBe(false);
  });

  it('ignores a result when the user picked an account in the meantime', () => {
    expect(
      shouldApplySuggestion({ pick: 1, currentPick: 1, accountPicked: true }),
    ).toBe(false);
  });

  it('ignores a stale result when an account was also picked', () => {
    expect(
      shouldApplySuggestion({ pick: 1, currentPick: 3, accountPicked: true }),
    ).toBe(false);
  });
});
