import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import { cursorAnnouncement } from './cursor-announcement';

// A minimal stand-in that interpolates the placeholders, so the
// expectations read like the words the screen reader says.
const t = ((key: string, options?: Record<string, unknown>) =>
  key.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
    String(options?.[name] ?? ''),
  )) as unknown as TFunction;

const row = {
  index: 3,
  total: 20,
  payee: 'Demo Coffee Shop',
  amount: '-25.00',
  status: 'Flagged',
};

describe('cursorAnnouncement', () => {
  it('says where the row is and what it holds', () => {
    expect(cursorAnnouncement(row, t)).toBe(
      'Row 3 of 20: Demo Coffee Shop, -25.00, Flagged',
    );
  });

  it('is one-based and counts every row', () => {
    expect(cursorAnnouncement({ ...row, index: 1, total: 1 }, t)).toBe(
      'Row 1 of 1: Demo Coffee Shop, -25.00, Flagged',
    );
  });

  it('trims the fields so a dangling comma is not announced', () => {
    expect(
      cursorAnnouncement(
        { ...row, payee: '  Demo Coffee Shop  ', amount: ' -25.00 ' },
        t,
      ),
    ).toBe('Row 3 of 20: Demo Coffee Shop, -25.00, Flagged');
  });

  it('says an em dash for a field with nothing in it', () => {
    expect(
      cursorAnnouncement({ ...row, payee: '', amount: '  ', status: '' }, t),
    ).toBe('Row 3 of 20: —, —, —');
  });
});
