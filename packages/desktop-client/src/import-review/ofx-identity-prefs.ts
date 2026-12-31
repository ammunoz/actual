/**
 * Per-identity synced-pref keys for the OFX identity → account map.
 *
 * The map used to live in ONE synced preference as a JSON string. Synced
 * prefs are last-writer-wins per key, so two devices importing different
 * accounts clobbered each other's entire map. Storing one pref per identity
 * means a write only ever touches the identities present in the file being
 * imported, and unrelated identities survive on other devices.
 *
 * The pure helpers here are shared by the read hook and the write path so
 * key encoding, TTL, account pruning and the cap are testable without a
 * budget or a Redux store.
 */

import { normalizeEntry } from './ofx-identity';
import type { IdentityEntry } from './ofx-identity';

/** Prefix of every synced-pref key holding one identity entry. */
export const OFX_IDENTITY_PREF_PREFIX = 'import-review.ofx-identity.';

/** Entries older than this are dropped on write. */
export const OFX_IDENTITY_TTL_MS = 365 * 24 * 60 * 60 * 1000;

/** Hard ceiling on the number of remembered identities. */
export const OFX_IDENTITY_CAP = 200;

/**
 * A synced-pref key for one identity.
 *
 * Identities are opaque strings (`BANKID|ACCTID`, or `ORG|FID|ACCTID`) that
 * may contain `|`, backslashes and arbitrary institution text. Pref keys
 * travel through the preferences table and the sync messages as plain
 * strings, so they must not contain separators the store treats specially
 * and must stay short. A deterministic hash of the UTF-8 identity is used:
 * the identity itself is never needed to read the pref (the OFX parser gives
 * us the same identity again on the next import), and a collision-free-enough
 * 64-bit FNV-1a keeps the key bounded and reversible-free.
 */
export function identityPrefKey(identity: string): string {
  // 64-bit FNV-1a over the UTF-8 bytes of the identity. Hex output uses only
  // `[0-9a-f]` and is a fixed 16 characters, so the key length is bounded
  // regardless of how long a bank's institution text is.
  let hash = 0xcbf29ce484222325n;
  const bytes = new TextEncoder().encode(identity);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return `${OFX_IDENTITY_PREF_PREFIX}${hash.toString(16).padStart(16, '0')}`;
}

/** The key prefix is checked before hashing so enumeration cannot be fooled. */
export function isIdentityPrefKey(key: string): boolean {
  return key.startsWith(OFX_IDENTITY_PREF_PREFIX);
}

/**
 * Merge the identity entries stored under prefixed synced-pref keys.
 *
 * `raw` is the whole synced-prefs record; entries whose value is missing or
 * malformed are ignored. The returned map is keyed by the ORIGINAL identity
 * (the hash is only in the pref key, not in the stored entry), so callers can
 * look it up with the identities from an OFX file.
 */
export function readIdentityPrefs(
  raw: Readonly<Record<string, string | null | undefined>>,
): Map<string, IdentityEntry> {
  const map = new Map<string, IdentityEntry>();
  for (const [key, value] of Object.entries(raw)) {
    // `null` is the CRDT tombstone for a cleared pref; `''`/undefined are
    // also treated as absent.
    if (!isIdentityPrefKey(key) || !value) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      continue;
    }
    const record = parsed as Record<string, unknown>;
    if (typeof record.identity !== 'string' || record.identity.length === 0) {
      continue;
    }
    const entry = normalizeEntry(record.entry);
    if (!entry) continue;
    map.set(record.identity, entry);
  }
  return map;
}

/** Serialize one identity entry for its synced pref. */
export function serializeIdentityEntry(
  identity: string,
  entry: IdentityEntry,
): string {
  return JSON.stringify({ identity, entry });
}

/**
 * The pref writes needed to turn `synced` into `next`.
 *
 * Only keys whose serialized value actually changed are returned; unchanged
 * identities are not touched at all. Identities present in `synced` but
 * missing from `next` are cleared (their key maps to `null`), which the
 * preferences CRDT records as a tombstone.
 *
 * A hash collision is detected by comparing the identity stored in the
 * existing value with the identity being written. With a 64-bit hash this is
 * vanishingly unlikely, but a collision would silently overwrite an
 * unrelated account mapping, so it is logged rather than ignored.
 */
export function diffIdentityPrefs(
  synced: Readonly<Record<string, string | null | undefined>>,
  next: ReadonlyMap<string, IdentityEntry>,
): Record<string, string | null> {
  const changes: Record<string, string | null> = {};
  for (const [identity, entry] of next) {
    const key = identityPrefKey(identity);
    const existingIdentity = synced[key]
      ? safeParseIdentity(synced[key]!)
      : undefined;
    if (existingIdentity && existingIdentity !== identity) {
      console.error(
        'OFX identity pref hash collision:',
        `the newer identity "${identity}" is overwriting the stored identity "${existingIdentity}" under pref key "${key}"; the older mapping will be lost`,
      );
    }
    const serialized = serializeIdentityEntry(identity, entry);
    if (synced[key] !== serialized) changes[key] = serialized;
  }
  for (const [key, value] of Object.entries(synced)) {
    if (!isIdentityPrefKey(key) || !value) continue;
    const parsed = safeParseIdentity(value);
    if (parsed && !next.has(parsed)) changes[key] = null;
  }
  return changes;
}

function safeParseIdentity(raw: string): string | undefined {
  try {
    const parsed = JSON.parse(raw) as { identity?: unknown };
    return typeof parsed?.identity === 'string' ? parsed.identity : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A pruned copy of `map`: drop entries older than the TTL, entries whose
 * account no longer exists (closed accounts still exist and are kept), and
 * enforce the cap by keeping the most recently updated entries.
 *
 * `liveAccountIds` may be `undefined` when the account list has not loaded
 * yet — in that case only the TTL and cap are applied, because every account
 * in an unloaded budget would otherwise look "deleted". An empty-but-loaded
 * budget is likewise skipped by the caller.
 *
 * Returns the pruned map and the identities that must have their pref key
 * cleared. Entries are ordered by `updatedAt`; a tie keeps the original
 * insertion order so the result is deterministic.
 */
export function pruneIdentityMap(
  map: ReadonlyMap<string, IdentityEntry>,
  liveAccountIds: ReadonlySet<string> | undefined,
  nowMs: number,
): { kept: Map<string, IdentityEntry>; removed: string[] } {
  const kept = new Map<string, IdentityEntry>();
  const removed: string[] = [];
  for (const [identity, entry] of map) {
    const age = nowMs - new Date(entry.updatedAt).getTime();
    if (
      !Number.isFinite(age) ||
      age > OFX_IDENTITY_TTL_MS ||
      (liveAccountIds && !liveAccountIds.has(entry.accountId))
    ) {
      removed.push(identity);
      continue;
    }
    kept.set(identity, entry);
  }

  if (kept.size > OFX_IDENTITY_CAP) {
    const ordered = [...kept.entries()].sort((a, b) => {
      const diff =
        new Date(b[1].updatedAt).getTime() - new Date(a[1].updatedAt).getTime();
      return diff;
    });
    for (const [identity] of ordered.slice(OFX_IDENTITY_CAP)) {
      kept.delete(identity);
      removed.push(identity);
    }
  }
  return { kept, removed };
}

/**
 * Compute the entry changes for a successful import: one new/updated entry
 * per identity, with no other identity touched.
 */
export function recordIdentityEntries(
  map: ReadonlyMap<string, IdentityEntry>,
  identities: readonly string[],
  accountId: string,
  nowIso: string,
  cap: number,
): {
  updates: Array<[identity: string, entry: IdentityEntry]>;
  removed: string[];
} {
  const updates: Array<[string, IdentityEntry]> = [];
  const removed: string[] = [];
  for (const identity of new Set(identities)) {
    if (identity.length === 0) continue;
    const existing = map.get(identity);
    const hits =
      existing && existing.accountId === accountId ? existing.hits + 1 : 1;
    const previous = existing?.lastN ?? [];
    updates.push([
      identity,
      {
        accountId,
        updatedAt: nowIso,
        hits,
        lastN: [
          { accountId, at: nowIso },
          ...previous.filter(item => item.accountId !== accountId),
        ].slice(0, 3),
      },
    ]);
  }

  // Cap is enforced over the merged view after the update, evicting the
  // least-recently-updated entries. Newly written entries are never evicted
  // by an older one.
  const merged = new Map(map);
  for (const [identity, entry] of updates) merged.set(identity, entry);
  if (merged.size > cap) {
    const ordered = [...merged.entries()].sort((a, b) => {
      const diff =
        new Date(b[1].updatedAt).getTime() - new Date(a[1].updatedAt).getTime();
      return diff;
    });
    for (const [identity] of ordered.slice(cap)) {
      if (!updates.some(([id]) => id === identity)) removed.push(identity);
      merged.delete(identity);
    }
  }
  return { updates, removed };
}
