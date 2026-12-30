import { describe, expect, it } from 'vitest';

import { shouldBlockCommandBar } from './command';
import { REVIEW_SCOPE } from './keymap';

describe('shouldBlockCommandBar', () => {
  it('allows Ctrl+K when nothing owns the keyboard, as on the /import setup screen', () => {
    expect(
      shouldBlockCommandBar({ modalCount: 0, activeScopes: ['app'] }),
    ).toBe(false);
  });

  it('blocks Ctrl+K while a modal is open', () => {
    expect(
      shouldBlockCommandBar({ modalCount: 1, activeScopes: ['app'] }),
    ).toBe(true);
  });

  it('blocks Ctrl+K while the import review scope is active', () => {
    expect(
      shouldBlockCommandBar({
        modalCount: 0,
        activeScopes: ['app', REVIEW_SCOPE],
      }),
    ).toBe(true);
  });

  it('blocks Ctrl+K when a modal is raised on top of the review', () => {
    expect(
      shouldBlockCommandBar({
        modalCount: 1,
        activeScopes: ['app', REVIEW_SCOPE],
      }),
    ).toBe(true);
  });
});
