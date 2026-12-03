/**
 * The identity -> account map, as a set of pure functions.
 *
 * An OFX file carries its bank's own identifiers for the account it came
 * from. Remembering which Actual account each identity was imported into
 * lets the review warn when a file is aimed at a different account, and
 * lets the standalone import page suggest the right one.
 *
 * Each identity lives in its own synced preference (see `ofx-identity-prefs`);
 * this module holds the pure entry normalization, matching and suggestion
 * rules so they are testable without a budget or a store.
 */

/** How many recent accounts to keep for each identity. */
export const OFX_IDENTITY_LAST_N_CAP = 3;

/** How many successful imports of one account make it a safe suggestion. */
export const OFX_IDENTITY_DOMINANT_MIN_HITS = 2;

export type IdentityEntry = {
  /** The account the identity was last imported into. */
  accountId: string;
  /** ISO-8601 timestamp of that import. */
  updatedAt: string;
  /** Successful imports into `accountId`. */
  hits: number;
  /** Recent imports, newest first, capped at `OFX_IDENTITY_LAST_N_CAP`. */
  lastN: Array<{ accountId: string; at: string }>;
};

export type AccountRef = { id: string; name: string };

export type AccountMismatch = {
  /** The identity that found the remembered account. */
  identity: string;
  /** The account that identity remembers. */
  mappedAccountId: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function normalizeEntry(value: unknown): IdentityEntry | undefined {
  if (!isRecord(value)) return undefined;
  const { accountId, updatedAt, hits, lastN } = value;
  if (typeof accountId !== 'string' || accountId.length === 0) return undefined;
  if (typeof updatedAt !== 'string') return undefined;

  // Clamp the count: the suggestion only cares about a small threshold, so
  // a corrupted pref must not inflate confidence arbitrarily.
  const normalizedHits =
    typeof hits === 'number' && Number.isFinite(hits) && hits >= 1
      ? Math.min(Math.floor(hits), 1000)
      : 1;

  const normalizedLastN: IdentityEntry['lastN'] = [];
  const seenAccounts = new Set<string>();
  if (Array.isArray(lastN)) {
    for (const item of lastN) {
      if (!isRecord(item)) continue;
      if (typeof item.accountId !== 'string' || item.accountId.length === 0) {
        continue;
      }
      if (typeof item.at !== 'string') continue;
      if (seenAccounts.has(item.accountId)) continue;
      seenAccounts.add(item.accountId);
      normalizedLastN.push({ accountId: item.accountId, at: item.at });
      if (normalizedLastN.length >= OFX_IDENTITY_LAST_N_CAP) break;
    }
  }
  if (normalizedLastN.length === 0) {
    normalizedLastN.push({ accountId, at: updatedAt });
  }

  return {
    accountId,
    updatedAt,
    hits: normalizedHits,
    lastN: normalizedLastN,
  };
}

/**
 * The one account this file remembers, if it differs from the target.
 *
 * Several identities in one file can point to the same other account; only
 * one distinct mismatch is reported. Files with no remembered identity, or
 * whose identities all match the target, produce no mismatch.
 */
export function findMismatch(
  map: ReadonlyMap<string, IdentityEntry>,
  identities: readonly string[],
  targetAccountId: string,
): AccountMismatch | null {
  for (const identity of identities) {
    const entry = map.get(identity);
    if (!entry || entry.accountId === targetAccountId) continue;
    return { identity, mappedAccountId: entry.accountId };
  }
  return null;
}

/**
 * The account to prefill in the setup picker, if the history is trustworthy.
 *
 * A suggestion requires at least `OFX_IDENTITY_DOMINANT_MIN_HITS` imports
 * into one account, no recent import into a different account, and that the
 * account still exists and is open. A single past import, or a recent
 * exception such as a tax account, deliberately yields no suggestion.
 */
export function suggestAccount(
  entry: IdentityEntry | undefined,
  openAccounts: readonly AccountRef[],
): string | undefined {
  if (!entry) return undefined;
  if (entry.hits < OFX_IDENTITY_DOMINANT_MIN_HITS) return undefined;
  if (entry.lastN.some(item => item.accountId !== entry.accountId)) {
    return undefined;
  }
  if (!openAccounts.some(account => account.id === entry.accountId)) {
    return undefined;
  }
  return entry.accountId;
}

/**
 * The account to prefill when a file carries several identities.
 *
 * Confident identities (those `suggestAccount` accepts) must all agree on one
 * account. An identity with no entry is unknown and ignored. An identity with
 * an entry that is not itself confident is only tolerated when it points at
 * that same account and has no recent history somewhere else — e.g. a single
 * past import into the candidate. Any entry pointing at a different account,
 * a recent exception, or a candidate that is no longer open keeps the
 * suggestion conservative. At least one identity must actually suggest an
 * account, otherwise there is nothing to prefill.
 */
export function suggestFromIdentities(
  map: ReadonlyMap<string, IdentityEntry>,
  identities: readonly string[],
  openAccounts: readonly AccountRef[],
): string | undefined {
  let suggestion: string | undefined;
  const unsure: IdentityEntry[] = [];
  for (const identity of new Set(identities)) {
    if (identity.length === 0) continue;
    const entry = map.get(identity);
    // An identity we have never seen cannot contradict the others.
    if (!entry) continue;
    const candidate = suggestAccount(entry, openAccounts);
    if (!candidate) {
      unsure.push(entry);
      continue;
    }
    if (suggestion && suggestion !== candidate) return undefined;
    suggestion = candidate;
  }

  if (!suggestion) return undefined;
  for (const entry of unsure) {
    // A different account, a recent exception elsewhere, or a candidate that
    // is no longer open all make the suggestion unsafe.
    if (entry.accountId !== suggestion) return undefined;
    if (entry.lastN.some(item => item.accountId !== suggestion)) {
      return undefined;
    }
    if (!openAccounts.some(account => account.id === suggestion)) {
      return undefined;
    }
  }
  return suggestion;
}
