import {
  isReviewableSetupFile,
  shouldApplySuggestion,
} from './setup-suggestion';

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

describe('isReviewableSetupFile', () => {
  it('accepts OFX and QFX', () => {
    expect(isReviewableSetupFile('/tmp/transactions.ofx')).toBe(true);
    expect(isReviewableSetupFile('/tmp/transactions.qfx')).toBe(true);
  });

  it('rejects every format the setup dialog no longer offers', () => {
    for (const name of ['t.qif', 't.csv', 't.tsv', 't.xml']) {
      expect(isReviewableSetupFile(`/tmp/${name}`)).toBe(false);
    }
  });
});
