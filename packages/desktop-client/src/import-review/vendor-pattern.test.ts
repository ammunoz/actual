import { deriveVendorPattern } from './vendor-pattern';

describe('deriveVendorPattern', () => {
  it('uses contains with a stable prefix for a hash-suffixed marketplace vendor', () => {
    // "7F3K2QX9A" is a hash (letters + digits, 6+ chars) — the merchant
    // name before it is the stable part.
    expect(deriveVendorPattern('AMZN Marketplace 7F3K2QX9A')).toEqual({
      op: 'contains',
      value: 'AMZN Marketplace',
    });
  });

  it('uses contains with a stable prefix for a transfer with a ref id', () => {
    // "12345" is a 4+ digit run and "9F3A" is a REF id — stop before both.
    expect(deriveVendorPattern('TRANSFER TO SAV 12345 REF 9F3A')).toEqual({
      op: 'contains',
      value: 'TRANSFER TO SAV',
    });
  });

  it('uses contains with a stable prefix for a store number and state tail', () => {
    // "#1234" is a store number; "WA" is a state code. The canonical form
    // keeps the city ("SEATTLE"), but also keeps the variable store number,
    // so the canonical hint is rejected and the raw prefix wins.
    expect(deriveVendorPattern('STARBUCKS #1234 SEATTLE WA')).toEqual({
      op: 'contains',
      value: 'STARBUCKS',
    });
  });

  it('keeps an all-letter star fragment: it is a merchant, not an id', () => {
    // "*SPOTIFY" is all letters after the star — a merchant designation —
    // so it stays; the date is the only variable token.
    expect(deriveVendorPattern('PAYPAL *SPOTIFY 2026-11-03')).toEqual({
      op: 'contains',
      value: 'PAYPAL *SPOTIFY',
    });
    // Nothing variable at all here: "*COFFEE" must NOT be read as an id.
    expect(deriveVendorPattern('SQ *COFFEE SHOP')).toEqual({
      op: 'is',
      value: 'SQ *COFFEE SHOP',
    });
  });

  it('handles stars attached directly to merchant text', () => {
    // "TST*" ends in a star with no fragment after it: stable; "1234" is
    // the variable tail.
    expect(deriveVendorPattern('TST* FOO 1234')).toEqual({
      op: 'contains',
      value: 'TST* FOO',
    });
    // "AB12CD" is an id (letters + digits), so keep only the text before
    // the attached star — still a literal substring of the raw string.
    expect(deriveVendorPattern('AMAZON.COM*AB12CD')).toEqual({
      op: 'contains',
      value: 'AMAZON.COM',
    });
    expect(deriveVendorPattern('AMZN MKTP US*AB12CD 2026-11-03')).toEqual({
      op: 'contains',
      value: 'AMZN MKTP US',
    });
  });

  it('keeps a short prefix before an attached id as an exact match', () => {
    // "AB12CD" is an id, but everything before the star is just "A" — too
    // short to be a safe `contains`. The second star and trailing "FOO"
    // are not consulted: we stop at the FIRST variable fragment.
    expect(deriveVendorPattern('A*AB12CD')).toEqual({
      op: 'is',
      value: 'A*AB12CD',
    });
    expect(deriveVendorPattern('A*AB12CD*FOO')).toEqual({
      op: 'is',
      value: 'A*AB12CD*FOO',
    });
  });

  it('keeps digit-leading merchant names intact', () => {
    // A merchant may legitimately start with a digit. The first token is
    // exempt from the mixed-alnum id rules; the trailing digit run is the
    // variable part.
    expect(deriveVendorPattern('7ELEVEN 12345')).toEqual({
      op: 'contains',
      value: '7ELEVEN',
    });
    expect(deriveVendorPattern('3MSTORE 4455')).toEqual({
      op: 'contains',
      value: '3MSTORE',
    });
  });

  it('does not trim punctuation when nothing was variable', () => {
    // "ACME#" is the whole vendor string; with no metadata to stop at,
    // the exact name is the truthful condition.
    expect(deriveVendorPattern('ACME#')).toEqual({ op: 'is', value: 'ACME#' });
  });

  it('keeps an all-letter star fragment even when it is long and uppercase', () => {
    // Trade-off: "*ABCDEF" is all letters, so it is merchant text, not an
    // id — the same rule that keeps "*SPOTIFY" in PAYPAL *SPOTIFY. Nothing
    // here is variable, so the whole string is the condition.
    expect(deriveVendorPattern('PAYPAL *ABCDEF')).toEqual({
      op: 'is',
      value: 'PAYPAL *ABCDEF',
    });
  });

  it('uses is for a plain vendor with no variable metadata', () => {
    expect(deriveVendorPattern('Netflix')).toEqual({
      op: 'is',
      value: 'Netflix',
    });
  });

  it('degenerates to an exact match on empty/whitespace input', () => {
    expect(deriveVendorPattern('')).toEqual({ op: 'is', value: '' });
    expect(deriveVendorPattern('   ')).toEqual({ op: 'is', value: '   ' });
  });

  it('uses is when the stable prefix is too short', () => {
    expect(deriveVendorPattern('12345 678')).toEqual({
      op: 'is',
      value: '12345 678',
    });
  });

  it('stops before a star-prefixed trip id', () => {
    // "*TRIP" is all letters after the star, so it is stable; "8XKQ2" is
    // a hash-like id. The prefix "UBER *TRIP" is 10 chars and specific.
    expect(deriveVendorPattern('UBER *TRIP 8XKQ2')).toEqual({
      op: 'contains',
      value: 'UBER *TRIP',
    });
  });

  it('stops before slash and dot dates', () => {
    expect(deriveVendorPattern('SHELL OIL 11/03/26 1234')).toEqual({
      op: 'contains',
      value: 'SHELL OIL',
    });
    expect(deriveVendorPattern('BAKERY 03.11.2026')).toEqual({
      op: 'contains',
      value: 'BAKERY',
    });
  });

  it('uses the canonical form when it is a clean substring of raw', () => {
    // The resolver strips the POS prefix and trailing store number; both
    // are noise, so "Amazon" is the condition, not "POS Amazon".
    expect(deriveVendorPattern('POS Amazon 1234')).toEqual({
      op: 'contains',
      value: 'Amazon',
    });
  });

  it('does not trim meaningful internal punctuation', () => {
    // "7-ELEVEN" contains a hyphen inside the merchant name; only trailing
    // separators are trimmed, and the digit run is the variable tail.
    expect(deriveVendorPattern('7-ELEVEN 12345')).toEqual({
      op: 'contains',
      value: '7-ELEVEN',
    });
  });

  it('handles Unicode merchants: letter classes are Unicode-aware', () => {
    // Metadata formats are ASCII-oriented, but `\p{L}` keeps accented
    // Latin letters, so "CAFÉ DU MONDE" survives the digit run.
    expect(deriveVendorPattern('CAFÉ DU MONDE 12345')).toEqual({
      op: 'contains',
      value: 'CAFÉ DU MONDE',
    });
    // A non-Latin vendor with no variable metadata has nothing to strip —
    // classification falls back to an exact `is` match.
    expect(deriveVendorPattern('МАГНИТ')).toEqual({
      op: 'is',
      value: 'МАГНИТ',
    });
    // With a variable tail, the same Unicode-aware prefix logic applies.
    expect(deriveVendorPattern('МАГНИТ 12345')).toEqual({
      op: 'contains',
      value: 'МАГНИТ',
    });
  });

  it('is idempotent for contains results', () => {
    // The derived prefix is already stable, so feeding it back in must not
    // trim any more text off. The op may relax to `is` at that point (a
    // value with no variable metadata has nothing to match loosely), but
    // the vendor text itself must never change.
    const inputs = [
      'AMZN Marketplace 7F3K2QX9A',
      'TRANSFER TO SAV 12345 REF 9F3A',
      'STARBUCKS #1234 SEATTLE WA',
      'PAYPAL *SPOTIFY 2026-11-03',
      'AMAZON.COM*AB12CD',
      'AMZN MKTP US*AB12CD 2026-11-03',
      'POS Amazon 1234',
    ];
    for (const raw of inputs) {
      const first = deriveVendorPattern(raw);
      expect(first.op).toBe('contains');
      expect(deriveVendorPattern(first.value).value).toBe(first.value);
    }
  });

  it('always returns a value that is a case-insensitive substring of raw', () => {
    // Safety net in addition to the explicit expectations above: the
    // condition is matched against the lowercased raw imported_payee, so
    // a `contains` value that is not a literal substring can never fire.
    const inputs = [
      'AMZN Marketplace 7F3K2QX9A',
      'TRANSFER TO SAV 12345 REF 9F3A',
      'STARBUCKS #1234 SEATTLE WA',
      'PAYPAL *SPOTIFY 2026-11-03',
      'SQ *COFFEE SHOP',
      'TST* FOO 1234',
      'AMAZON.COM*AB12CD',
      'AMZN MKTP US*AB12CD 2026-11-03',
      'UBER *TRIP 8XKQ2',
      'Netflix',
      '12345 678',
      'POS Amazon 1234',
      'FREE INTERAC E-TRANSFER FOO INC',
      '  SP   Target  90210  ',
      '7F3K2QX9A Amazon',
      '7ELEVEN 12345',
      '3MSTORE 4455',
      'A*AB12CD',
      'A*AB12CD*FOO',
      'ACME#',
      'PAYPAL *ABCDEF',
      'CAFÉ DU MONDE 12345',
      'МАГНИТ 12345',
    ];
    for (const raw of inputs) {
      const pattern = deriveVendorPattern(raw);
      expect(raw.toLowerCase()).toContain(pattern.value.toLowerCase());
      expect(pattern.value.length).toBeGreaterThan(0);
    }
  });
});
