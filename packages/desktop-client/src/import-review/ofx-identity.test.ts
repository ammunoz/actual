import {
  findMismatch,
  suggestAccount,
  suggestFromIdentities,
} from './ofx-identity';
import type { AccountRef, IdentityEntry } from './ofx-identity';
import {
  diffIdentityPrefs,
  identityPrefKey,
  OFX_IDENTITY_CAP,
  OFX_IDENTITY_PREF_PREFIX,
  OFX_IDENTITY_TTL_MS,
  pruneIdentityMap,
  readIdentityPrefs,
  recordIdentityEntries,
  serializeIdentityEntry,
} from './ofx-identity-prefs';

const OPEN: readonly AccountRef[] = [
  { id: 'checking', name: 'Checking' },
  { id: 'taxes', name: 'Taxes' },
];

describe('findMismatch', () => {
  const map = new Map<string, IdentityEntry>([
    [
      'A',
      {
        accountId: 'checking',
        updatedAt: 'now',
        hits: 3,
        lastN: [],
      },
    ],
  ]);

  it('reports a mismatch when the target differs', () => {
    expect(findMismatch(map, ['A'], 'taxes')).toEqual({
      identity: 'A',
      mappedAccountId: 'checking',
    });
  });

  it('reports nothing when accounts match', () => {
    expect(findMismatch(map, ['A'], 'checking')).toBeNull();
  });

  it('reports nothing for unknown or empty identities', () => {
    expect(findMismatch(map, [], 'taxes')).toBeNull();
    expect(findMismatch(map, ['unknown'], 'taxes')).toBeNull();
  });

  it('returns only the first distinct mismatch', () => {
    const two = new Map(map);
    two.set('B', {
      accountId: 'checking',
      updatedAt: 'now',
      hits: 3,
      lastN: [],
    });
    expect(findMismatch(two, ['A', 'B'], 'taxes')).toEqual({
      identity: 'A',
      mappedAccountId: 'checking',
    });
  });
});

describe('suggestAccount', () => {
  function entry(overrides: Partial<IdentityEntry> = {}): IdentityEntry {
    return {
      accountId: 'checking',
      updatedAt: 't3',
      hits: 3,
      lastN: [{ accountId: 'checking', at: 't3' }],
      ...overrides,
    };
  }

  it('suggests a dominant, still-open account', () => {
    expect(suggestAccount(entry(), OPEN)).toBe('checking');
  });

  it('does not suggest after a single import', () => {
    expect(suggestAccount(entry({ hits: 1 }), OPEN)).toBeUndefined();
  });

  it('does not suggest when a recent import used another account', () => {
    expect(
      suggestAccount(
        entry({ lastN: [{ accountId: 'taxes', at: 't3' }] }),
        OPEN,
      ),
    ).toBeUndefined();
  });

  it('does not suggest a closed or deleted account', () => {
    expect(
      suggestAccount(entry(), [{ id: 'taxes', name: 'Taxes' }]),
    ).toBeUndefined();
    expect(suggestAccount(undefined, OPEN)).toBeUndefined();
  });
});

describe('suggestFromIdentities', () => {
  function entry(overrides: Partial<IdentityEntry> = {}): IdentityEntry {
    return {
      accountId: 'checking',
      updatedAt: 't3',
      hits: 3,
      lastN: [{ accountId: 'checking', at: 't3' }],
      ...overrides,
    };
  }

  it('suggests the account for a single identity', () => {
    const map = new Map([['A', entry()]]);
    expect(suggestFromIdentities(map, ['A'], OPEN)).toBe('checking');
  });

  it('suggests when two identities agree', () => {
    const map = new Map([
      ['A', entry()],
      ['B', entry()],
    ]);
    expect(suggestFromIdentities(map, ['A', 'B'], OPEN)).toBe('checking');
  });

  it('suggests nothing when two identities disagree', () => {
    const map = new Map([
      ['A', entry()],
      ['B', entry({ accountId: 'taxes' })],
    ]);
    expect(suggestFromIdentities(map, ['A', 'B'], OPEN)).toBeUndefined();
  });

  it('suggests when one identity suggests and the other is unknown', () => {
    const map = new Map([['A', entry()]]);
    expect(suggestFromIdentities(map, ['A', 'unknown'], OPEN)).toBe('checking');
    expect(suggestFromIdentities(map, ['unknown', 'A'], OPEN)).toBe('checking');
  });

  it('keeps the suggestion when an unsure identity points at the same account', () => {
    const lowHits = new Map([
      ['A', entry()],
      ['B', entry({ hits: 1 })],
    ]);
    expect(suggestFromIdentities(lowHits, ['A', 'B'], OPEN)).toBe('checking');
    expect(suggestFromIdentities(lowHits, ['B', 'A'], OPEN)).toBe('checking');
  });

  it('suggests nothing when an unsure identity has recent history elsewhere', () => {
    const recentException = new Map([
      ['A', entry()],
      ['B', entry({ lastN: [{ accountId: 'taxes', at: 't3' }] })],
    ]);
    expect(
      suggestFromIdentities(recentException, ['A', 'B'], OPEN),
    ).toBeUndefined();
    expect(
      suggestFromIdentities(recentException, ['B', 'A'], OPEN),
    ).toBeUndefined();
  });

  it('suggests nothing when an entry points at a different account', () => {
    const different = new Map([
      ['A', entry()],
      ['B', entry({ accountId: 'missing' })],
    ]);
    expect(suggestFromIdentities(different, ['A', 'B'], OPEN)).toBeUndefined();
    expect(suggestFromIdentities(different, ['B', 'A'], OPEN)).toBeUndefined();
  });

  it('suggests nothing for empty or all-unknown identities', () => {
    const map = new Map([['A', entry()]]);
    expect(suggestFromIdentities(map, [], OPEN)).toBeUndefined();
    expect(suggestFromIdentities(map, ['', 'unknown'], OPEN)).toBeUndefined();
    expect(suggestFromIdentities(map, [''], OPEN)).toBeUndefined();
  });

  it('ignores duplicate identities', () => {
    const map = new Map([['A', entry()]]);
    expect(suggestFromIdentities(map, ['A', 'A'], OPEN)).toBe('checking');
  });
});

describe('per-identity synced prefs', () => {
  function entry(
    accountId = 'checking',
    updatedAt = '2026-01-01T00:00:00.000Z',
  ): IdentityEntry {
    return {
      accountId,
      updatedAt,
      hits: 2,
      lastN: [{ accountId, at: updatedAt }],
    };
  }

  it('encodes identities into safe, bounded, deterministic pref keys', () => {
    const key = identityPrefKey('BANKID|ACCTID\\with|pipes');
    expect(key.startsWith(OFX_IDENTITY_PREF_PREFIX)).toBe(true);
    // Only hex characters after the prefix: no `|`, `\`, spaces or separators.
    const hash = key.slice(OFX_IDENTITY_PREF_PREFIX.length);
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
    expect(identityPrefKey('BANKID|ACCTID\\with|pipes')).toBe(key);
    expect(identityPrefKey('other')).not.toBe(key);
    // Identities longer than any realistic bank string stay bounded.
    expect(
      identityPrefKey('x'.repeat(5000)).slice(OFX_IDENTITY_PREF_PREFIX.length),
    ).toMatch(/^[0-9a-f]{16}$/);
  });

  it('merges per-identity prefs and ignores malformed values', () => {
    const identity = 'BANK|ACC';
    const raw = {
      [identityPrefKey(identity)]: serializeIdentityEntry(identity, entry()),
      [identityPrefKey('other')]: 'not json',
      'unrelated-pref': serializeIdentityEntry('third', entry()),
    };
    const map = readIdentityPrefs(raw);
    expect([...map.keys()]).toEqual([identity]);
    expect(map.get(identity)?.accountId).toBe('checking');
  });

  it('drops entries older than the TTL', () => {
    const fresh = new Date('2026-06-01T00:00:00.000Z').getTime();
    const map = new Map([
      ['fresh', entry('checking', '2026-01-10T00:00:00.000Z')],
      ['stale', entry('checking', '2025-01-01T00:00:00.000Z')],
    ]);
    const { kept, removed } = pruneIdentityMap(
      map,
      new Set(['checking']),
      fresh,
    );
    expect([...kept.keys()]).toEqual(['fresh']);
    expect(removed).toEqual(['stale']);
    expect(
      fresh - new Date('2025-01-01T00:00:00.000Z').getTime(),
    ).toBeGreaterThan(OFX_IDENTITY_TTL_MS);
  });

  it('drops entries for deleted accounts but keeps closed ones', () => {
    // Closed accounts are still in the live list; deleted ones are absent.
    const map = new Map([
      ['closed', entry('closed-account')],
      ['deleted', entry('gone-account')],
    ]);
    const { kept } = pruneIdentityMap(
      map,
      new Set(['checking', 'closed-account']),
      new Date('2026-01-02T00:00:00.000Z').getTime(),
    );
    expect([...kept.keys()]).toEqual(['closed']);
  });

  it('enforces the cap by least-recently-updated', () => {
    const now = new Date('2026-01-10T00:00:00.000Z').getTime();
    const map = new Map<string, IdentityEntry>();
    for (let i = 0; i < OFX_IDENTITY_CAP + 5; i++) {
      map.set(
        `id-${i}`,
        entry('checking', new Date(now - i * 1000).toISOString()),
      );
    }
    const { kept, removed } = pruneIdentityMap(map, new Set(['checking']), now);
    expect(kept.size).toBe(OFX_IDENTITY_CAP);
    expect(removed).toHaveLength(5);
    expect(removed).toEqual(['id-200', 'id-201', 'id-202', 'id-203', 'id-204']);
  });

  it('records only the identities in the file', () => {
    const original = new Map([
      ['A', entry('checking')],
      ['B', entry('savings')],
    ]);
    const { updates, removed } = recordIdentityEntries(
      original,
      ['A', 'A', ''],
      'checking',
      '2026-02-01T00:00:00.000Z',
      OFX_IDENTITY_CAP,
    );
    expect(updates.map(([identity]) => identity)).toEqual(['A']);
    expect(updates[0][1].hits).toBe(3);
    expect(removed).toEqual([]);
  });

  it('diffs pref writes so unchanged keys are untouched', () => {
    const a = entry();
    const b = entry('savings');
    const synced = {
      [identityPrefKey('A')]: serializeIdentityEntry('A', a),
      [identityPrefKey('B')]: serializeIdentityEntry('B', b),
      other: 'keep-me',
    };
    const next = new Map([
      ['A', a],
      ['B', entry('savings', '2026-02-01T00:00:00.000Z')],
    ]);
    const changes = diffIdentityPrefs(synced, next);
    expect(Object.keys(changes)).toEqual([identityPrefKey('B')]);
    // Identities removed from the map have their key cleared.
    const cleared = diffIdentityPrefs(synced, new Map([['A', a]]));
    // A cleared key is serialized as `null` (the CRDT tombstone), never
    // `undefined`, which the server cannot serialize.
    expect(cleared[identityPrefKey('B')]).toBeNull();
    expect('other' in cleared).toBe(false);
  });

  it('reads a cleared (null) pref as absent', () => {
    const identity = 'BANK|ACC';
    const map = readIdentityPrefs({
      [identityPrefKey(identity)]: null,
      [identityPrefKey('kept')]: serializeIdentityEntry('kept', entry()),
    });
    expect(map.has(identity)).toBe(false);
    expect(map.has('kept')).toBe(true);
  });

  it('skips the deleted-account prune when the account list is not loaded', () => {
    const now = new Date('2026-01-10T00:00:00.000Z').getTime();
    const map = new Map([
      ['a', entry('checking')],
      ['b', entry('gone-account')],
    ]);
    const { kept } = pruneIdentityMap(map, undefined, now);
    expect([...kept.keys()].sort()).toEqual(['a', 'b']);
  });

  it('logs a hash collision rather than silently overwriting an identity', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const key = identityPrefKey('A');
      diffIdentityPrefs(
        { [key]: serializeIdentityEntry('B', entry()) },
        new Map([['A', entry()]]),
      );
      expect(spy).toHaveBeenCalledWith(
        expect.stringContaining('OFX identity pref hash collision'),
        expect.stringContaining(
          'the newer identity "A" is overwriting the stored identity "B"',
        ),
      );
    } finally {
      spy.mockRestore();
    }
  });
});
