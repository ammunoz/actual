import { createElement } from 'react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';

import { act, renderHook, waitFor } from '@testing-library/react';

import { identityPrefKey, serializeIdentityEntry } from './ofx-identity-prefs';

vi.mock(
  '@actual-app/core/platform/client/connection',
  () => import('#mocks/connection'),
);

type Setup = Awaited<ReturnType<typeof setup>>;

async function setup(initial: Record<string, string | null>) {
  // Match `prefsSlice.test.ts`: reset modules and import the slice AFTER
  // installing the server, so its `send` binding is the mocked one.
  vi.resetModules();
  const { initServer } =
    await import('@actual-app/core/platform/client/connection');
  const { createTestQueryClient, configureTestAppStore } =
    await import('#mocks');
  const { setPrefs } = await import('#prefs/prefsSlice');
  const { useIdentityMap } = await import('./use-custom-synced-pref');

  const saved: Record<string, string | null> = { ...initial };
  initServer({
    'load-prefs': async () => ({}),
    'load-global-prefs': async () => ({}),
    'preferences/get': (async () => ({ ...saved })) as never,
    'preferences/save': (async (args: { id: string; value: string | null }) => {
      const { id, value } = args;
      // The real server keeps the row with `null` (the CRDT tombstone);
      // `preferences/get` returns it as `{ [id]: null }`. Mirror that here.
      saved[id] = value;
    }) as never,
  });
  const store = configureTestAppStore({ queryClient: createTestQueryClient() });
  store.dispatch(
    setPrefs({ local: {}, global: {}, synced: { ...saved } as never }),
  );
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(Provider, { store, children });
  const view = renderHook(() => useIdentityMap(), { wrapper });
  return { store, view, saved };
}

function entry(accountId = 'a-1') {
  return {
    accountId,
    updatedAt: '2026-01-01T00:00:00.000Z',
    hits: 2,
    lastN: [{ accountId, at: '2026-01-01T00:00:00.000Z' }],
  };
}

describe('useIdentityMap', () => {
  it('merges prefixed prefs and treats a null (cleared) value as absent', async () => {
    const { view } = await setup({
      [identityPrefKey('BANK|ACC')]: serializeIdentityEntry(
        'BANK|ACC',
        entry(),
      ),
      [identityPrefKey('cleared')]: null,
      unrelated: 'keep',
    });
    expect([...view.result.current[0].keys()]).toEqual(['BANK|ACC']);
    expect(view.result.current[0].get('BANK|ACC')?.accountId).toBe('a-1');
  });

  it('writes only the changed key and clears a removed key with null', async () => {
    const a = entry();
    const b = entry('a-2');
    const { view, saved }: Setup = await setup({
      [identityPrefKey('A')]: serializeIdentityEntry('A', a),
      [identityPrefKey('B')]: serializeIdentityEntry('B', b),
    });

    const changed = { ...b, updatedAt: '2026-02-01T00:00:00.000Z' };
    await act(async () => {
      view.result.current[1](
        new Map([
          ['A', a],
          ['B', changed],
        ]),
      );
    });
    await waitFor(() =>
      expect(saved[identityPrefKey('B')]).toBe(
        serializeIdentityEntry('B', changed),
      ),
    );
    await waitFor(() =>
      expect(view.result.current[0].get('B')).toEqual(changed),
    );
    // A was unchanged: it must never be written.
    expect(saved[identityPrefKey('A')]).toBe(serializeIdentityEntry('A', a));

    // Removing an identity clears its key with `null`, which the server
    // keeps as a tombstone row; the hook must read it back as absent.
    await act(async () => {
      view.result.current[1](new Map([['A', a]]));
    });
    await waitFor(() => expect(saved[identityPrefKey('B')]).toBeNull());
    await waitFor(() => expect(view.result.current[0].has('B')).toBe(false));
    expect([...view.result.current[0].keys()]).toEqual(['A']);
  });
});
