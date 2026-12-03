/**
 * Access to synced preferences that are ours rather than upstream's.
 *
 * `SyncedPrefs` is a closed union of literal and template-literal keys. It
 * does NOT have a catch-all: `Partial<Record<..., string>>` collapses the
 * key union to the literal members, so `keyof SyncedPrefs` rejects any key
 * that is not already declared upstream.
 *
 * Rather than edit upstream's `packages/loot-core/src/types/prefs.ts` — the
 * one upstream file the whole "no upstream changes" plan is built on — the
 * cast is confined to THIS file. Everything else in the feature uses the
 * typed keys exported from here.
 *
 * The cast is safe at runtime: `saveSyncedPrefs` already sends any key
 * (`id: prefName as keyof SyncedPrefs`) and the `preferences` table is a
 * plain `{id, value}` key-value store that syncs across devices. Only the
 * compile-time key list is restrictive.
 */

import { useCallback } from 'react';

import type { SyncedPrefs } from '@actual-app/core/types/prefs';

import { saveSyncedPrefs } from '#prefs/prefsSlice';
import { useDispatch, useSelector } from '#redux';

import type { IdentityEntry } from './ofx-identity';
import { diffIdentityPrefs, readIdentityPrefs } from './ofx-identity-prefs';

/**
 * A synced preference key that is not declared in upstream's `SyncedPrefs`.
 *
 * Effectively `string`. The `& {}` keeps the literal members of
 * `SyncedPrefs` autocompleting, so a key that IS declared upstream still
 * shows up in the editor's suggestions.
 */
export type CustomSyncedPrefKey = string & {};

/**
 * A cleared synced-pref value.
 *
 * The CRDT serializes `null` as a tombstone (`serializeValue` in
 * `loot-core/src/server/sync/serialization.ts`) and `preferences/get` then
 * returns that key with a `null` value. Readers must treat it as absent.
 * `undefined` is NOT serializable and must never be sent here.
 */
export type CustomSyncedPrefValue = string | null;

/**
 * Write one or more custom synced prefs in a single batch, optionally
 * clearing keys by passing `null`. The rejection is caught and logged: the
 * thunk is dispatched with `void` only after a `.catch` is attached, so a
 * failed write is never an unhandled rejection.
 */
export function useSaveCustomSyncedPrefs() {
  const dispatch = useDispatch();
  return useCallback(
    (prefs: Record<string, CustomSyncedPrefValue>) => {
      void Promise.resolve(
        dispatch(saveSyncedPrefs({ prefs: prefs as Partial<SyncedPrefs> })),
      ).catch(err => {
        console.error('Failed to save custom synced preferences:', err);
      });
    },
    [dispatch],
  );
}

/**
 * Read and write one synced preference whose key is ours.
 *
 * The key is not constrained by upstream's union, but the VALUE type still
 * is: synced prefs are strings (or `null` for a cleared key).
 */
export function useCustomSyncedPref(
  prefName: CustomSyncedPrefKey,
): [string | undefined, (value: string) => void] {
  const dispatch = useDispatch();
  const setPref = useCallback(
    (value: string) => {
      void Promise.resolve(
        dispatch(
          saveSyncedPrefs({
            // Safe: `SyncedPrefs` is a closed union of keys, but the server
            // stores the preferences table as a plain `{id, value}` key-value
            // store and upstream's own `saveSyncedPrefs` action already
            // casts the key the same way. Only the compile-time key list is
            // restrictive.
            prefs: { [prefName]: value } as Partial<SyncedPrefs>,
          }),
        ),
      ).catch(err => {
        console.error('Failed to save custom synced preference:', err);
      });
    },
    [prefName, dispatch],
  );
  const pref = useSelector(
    // Safe: the synced prefs state holds whatever keys the server sent
    // back, and `preferences/get` returns them unfiltered. The cast is
    // only needed because `SyncedPrefs` narrows the key type. A cleared
    // key comes back as `null`, which is treated as absent here.
    (state): string | undefined => {
      const value = (
        state.prefs.synced as Record<string, string | null | undefined>
      )[prefName];
      return value ?? undefined;
    },
  );

  return [pref, setPref];
}

/**
 * All OFX identity entries, merged from the per-identity synced prefs.
 *
 * `preferences/get` loads the whole `preferences` table into
 * `state.prefs.synced`, so every identity pref is available client-side and
 * the keys can be enumerated by prefix. No server API change is needed.
 *
 * The setter accepts the full set of desired entries and diffs it against
 * the current synced prefs: only the keys whose entry actually changed are
 * written, and identities that disappeared have their key cleared (`null`).
 * This is what keeps two devices from clobbering each other's unrelated
 * entries.
 *
 * The 200-entry cap is soft: it is enforced by the device that writes, but
 * two devices applying concurrent writes can briefly exceed it or resurrect
 * an entry the other device cleared. Each write still only touches the keys
 * it changed, so no unrelated identity is ever clobbered by a write.
 */
export function useIdentityMap(): [
  ReadonlyMap<string, IdentityEntry>,
  (next: ReadonlyMap<string, IdentityEntry>) => void,
] {
  const synced = useSelector(
    (state): Record<string, string | null | undefined> =>
      state.prefs.synced as Record<string, string | null | undefined>,
  );
  const save = useSaveCustomSyncedPrefs();

  const current = readIdentityPrefs(synced);

  const setIdentityMap = useCallback(
    (next: ReadonlyMap<string, IdentityEntry>) => {
      const changes = diffIdentityPrefs(synced, next);
      if (Object.keys(changes).length > 0) save(changes);
    },
    [synced, save],
  );

  return [current, setIdentityMap];
}
