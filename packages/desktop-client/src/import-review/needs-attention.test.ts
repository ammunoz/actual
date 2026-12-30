import type {
  PreviewDecision,
  PreviewRow,
  RowEvaluation,
  RowGate,
} from '@actual-app/core/server/transactions/import/review/index';

import { findNeedsAttention, needsAttention } from './needs-attention';

function row(
  previewKey: string,
  decision: PreviewDecision = 'pending',
): PreviewRow {
  return {
    accountId: 'a-checking',
    importedId: previewKey,
    date: '2026-09-07',
    amountCents: -2500,
    payeeRaw: 'Demo',
    payeeCanonical: 'Demo',
    payeeMatchSource: 'none',
    flags: [],
    previewKey,
    decision,
    edits: {},
  };
}

function evaluation(overrides: {
  held?: boolean;
  gate?: RowGate;
}): RowEvaluation {
  return {
    gate: 'allow',
    held: false,
    willImport: true,
    willSend: true,
    overridable: true,
    overridden: false,
    flags: [],
    ...overrides,
  };
}

describe('needsAttention', () => {
  it('is true for an undecided held row', () => {
    expect(
      needsAttention(row('a'), evaluation({ gate: 'skip', held: true })),
    ).toBe(true);
  });

  it('is true for an undecided flagged row', () => {
    expect(
      needsAttention(row('a'), evaluation({ gate: 'warn', held: false })),
    ).toBe(true);
  });

  it('is false for a decided row, even when held or flagged', () => {
    for (const decision of ['accept', 'accept-override', 'drop'] as const) {
      expect(
        needsAttention(
          row('a', decision),
          evaluation({ gate: 'block', held: true }),
        ),
      ).toBe(false);
      expect(
        needsAttention(row('a', decision), evaluation({ gate: 'warn' })),
      ).toBe(false);
    }
  });

  it('is false for an undecided clean row', () => {
    expect(needsAttention(row('a'), evaluation({}))).toBe(false);
  });
});

describe('findNeedsAttention', () => {
  const rows = [
    row('0'),
    row('1', 'accept'),
    row('2'),
    row('3', 'drop'),
    row('4'),
    row('5'),
  ];
  const evaluations = new Map([
    ['0', evaluation({})],
    ['1', evaluation({ gate: 'block', held: true })],
    ['2', evaluation({ gate: 'warn' })],
    ['3', evaluation({ gate: 'block', held: true })],
    ['4', evaluation({ gate: 'skip', held: true })],
    ['5', evaluation({})],
  ]);

  it('finds the nearest row below, skipping decided and clean rows', () => {
    expect(findNeedsAttention(rows, evaluations, 0, 1)).toBe(2);
    expect(findNeedsAttention(rows, evaluations, 2, 1)).toBe(4);
  });

  it('finds the nearest row above, skipping decided and clean rows', () => {
    expect(findNeedsAttention(rows, evaluations, 5, -1)).toBe(4);
    expect(findNeedsAttention(rows, evaluations, 4, -1)).toBe(2);
    expect(findNeedsAttention(rows, evaluations, 2, -1)).toBe(-1);
  });

  it('does not wrap around the ends', () => {
    expect(findNeedsAttention(rows, evaluations, 4, 1)).toBe(-1);
    expect(findNeedsAttention(rows, evaluations, 0, -1)).toBe(-1);
  });

  it('returns -1 when no row needs attention', () => {
    expect(findNeedsAttention(rows, new Map(), 2, 1)).toBe(-1);
    expect(findNeedsAttention(rows, new Map(), 2, -1)).toBe(-1);
  });
});
