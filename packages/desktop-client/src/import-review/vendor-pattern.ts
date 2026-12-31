import { canonicalize } from '@actual-app/core/server/transactions/import/review/index';

/**
 * A pattern for a rule condition on `imported_payee`.
 *
 * `value` is the condition's right-hand side; `op` is `contains` when the
 * vendor string carries variable metadata and `is` when it does not.
 */
export type VendorPattern = { op: 'is' | 'contains'; value: string };

/**
 * Variable metadata in bank vendor strings. Each rule is named so the
 * intent is visible at the call site. A "token" is a run of non-whitespace
 * characters; tokens containing `*` are additionally split on `*` (see
 * `variableStart`) because banks attach ids directly to merchant text.
 *
 * The metadata FORMATS below are ASCII-oriented (that is what banks emit);
 * letter detection is Unicode-aware so accented merchant names survive.
 * A vendor with no variable tokens — including non-Latin names — falls
 * back to an exact `is` match.
 *
 * Trade-off: an all-letter star fragment is ALWAYS merchant text, even if
 * it is long and uppercase (`*ABCDEF`). Treating long uppercase words as
 * ids would misclassify real merchants such as `PAYPAL *SPOTIFY`. Only a
 * fragment containing a digit looks like an id.
 */

/** Hex/alnum hash: 6+ chars, containing both a letter and a digit. */
const HASH_TOKEN =
  /^(?=[\p{L}\p{N}]*\p{L})(?=[\p{L}\p{N}]*\p{N})[\p{L}\p{N}]{6,}$/u;
/** Pure digit run, 4+ digits (store ids, account suffixes, card numbers). */
const DIGIT_RUN = /^\p{Nd}{4,}$/u;
/** Short mixed id starting with a digit, e.g. "8XKQ2" (hash-like). */
const SHORT_MIXED_ID = /^(?=[\p{L}\p{N}]*\p{L})\p{Nd}[\p{L}\p{N}]{3,}$/u;
/** A store number of the form #123 (any digit count). */
const STORE_NUMBER = /^#\d+$/;
/** Dates: YYYY-MM-DD, MM/DD/YY(YY), DD.MM.YYYY. */
const DATE_TOKEN =
  /^\d{4}-\d{2}-\d{2}$|^\d{1,2}\/\d{1,2}\/\d{2}(?:\d{2})?$|^\d{1,2}\.\d{1,2}\.\d{4}$/;
/** An id-label token: REF / ID / TXN / CONF. Stop before it (and its id). */
const ID_LABEL = /^(?:REF|ID|TXN|CONF)$/i;

/** An id fragment after `*`: alphanumeric AND containing a digit. */
const ALNUM_FRAGMENT = /^[\p{L}\p{N}]+$/u;
const HAS_DIGIT = /\p{Nd}/u;

/**
 * Trailing separators we do not want in a `contains` value. Applied ONLY
 * when a variable token was actually encountered: a stable-only string is
 * matched exactly, so its punctuation (`ACME#`) is part of the merchant.
 * Internal punctuation (`7ELEVEN`, `AMAZON.COM`) is always left alone.
 */
const TRAILING_PUNCTUATION = /[\s,;*#\-/]+$/;

/** Length in Unicode code points, so accented merchants are not undercounted. */
function codePointLength(value: string): number {
  return [...value].length;
}

/** Whether a star-fragment is an id rather than an all-letter merchant word. */
function isIdFragment(fragment: string): boolean {
  return ALNUM_FRAGMENT.test(fragment) && HAS_DIGIT.test(fragment);
}

/**
 * Where variable metadata starts inside one whitespace-delimited token,
 * or `undefined` if the whole token is stable merchant text.
 *
 * A leading `*AB12CD` is variable; `*SPOTIFY` is a merchant (the fragment
 * after `*` is all letters). The same distinction applies to ids attached
 * to a merchant: `US*AB12CD` keeps `US`, `AMAZON.COM*AB12CD` keeps
 * `AMAZON.COM`. We return the character index so the kept part is always
 * a literal substring of the raw string.
 *
 * `isFirst` exempts the first whitespace token from the two "mixed alnum"
 * rules: merchants legitimately start with a digit (`7ELEVEN`, `3MSTORE`).
 * The unambiguous metadata formats (digit runs, `#123`, dates, id labels)
 * still apply to the first token.
 */
function variableStart(token: string, isFirst: boolean): number | undefined {
  if (
    (!isFirst && HASH_TOKEN.test(token)) ||
    DIGIT_RUN.test(token) ||
    (!isFirst && SHORT_MIXED_ID.test(token)) ||
    STORE_NUMBER.test(token) ||
    DATE_TOKEN.test(token) ||
    ID_LABEL.test(token)
  ) {
    return 0;
  }

  const fragments = token.split('*');
  for (let i = 1; i < fragments.length; i++) {
    if (isIdFragment(fragments[i])) {
      // Length of everything before this `*` (including earlier stars).
      return fragments.slice(0, i).join('*').length;
    }
  }
  return undefined;
}

/**
 * Derive a rule condition from a raw bank vendor string.
 *
 * Why a prefix + `contains`? The condition matches the file's RAW
 * `imported_payee`, and Actual's rules engine has no "starts with" operator.
 * Bank strings wrap a stable merchant name in variable metadata — a hash,
 * a store number, a date, a `REF` id — so an exact `is` only ever matches
 * one transaction and never the next one from the same merchant. `contains`
 * on the longest stable leading run of tokens gives a rule that matches
 * every future import of that vendor, with no false positives from the
 * variable tail.
 *
 * We operate on the RAW string, not on `canonicalize(raw)`: the condition
 * is compared against raw. The canonical form is only a hint — it tells us
 * which leading/trailing decorations the resolver already considers noise
 * (POS/INTERAC prefixes, state codes, store numbers, corporate suffixes).
 * It never reorders or rewrites characters, so a raw prefix remains a
 * substring of the raw value.
 *
 * Idempotence: for a `contains` result, running this again on `value`
 * returns the same `value` (the stable prefix is already free of variable
 * tokens, so nothing is trimmed). The operator relaxes to `is` at that
 * point — a value with no variable metadata has no reason to be a
 * `contains` — but the vendor text itself is stable.
 */
export function deriveVendorPattern(raw: string): VendorPattern {
  const fallback = (): VendorPattern => ({ op: 'is', value: raw });

  // `is` compares against the raw value, which the engine lowercases — so
  // an empty/whitespace-only raw string can never be a useful condition.
  if (typeof raw !== 'string' || raw.trim() === '') return fallback();

  const tokens = raw.trim().split(/\s+/);
  const stable: string[] = [];
  let sawVariable = false;

  for (let i = 0; i < tokens.length; i++) {
    const start = variableStart(tokens[i], i === 0);
    if (start === 0) {
      sawVariable = true;
      break;
    }
    if (start !== undefined) {
      sawVariable = true;
      // Id attached to merchant text: keep the part before the star.
      const kept = tokens[i].slice(0, start);
      if (kept !== '') stable.push(kept);
      break;
    }
    stable.push(tokens[i]);
  }

  // Only trim when metadata was actually found. A vendor with no variable
  // tokens is matched exactly (`ACME#` really is the vendor's name).
  let value = stable.join(' ');
  if (sawVariable) value = value.replace(TRAILING_PUNCTUATION, '');

  // A prefix shorter than 4 code points is too generic to match on (it
  // would fire on unrelated vendors). If nothing was variable, the exact
  // raw string is the most truthful condition.
  if (codePointLength(value) < 4 || value === raw.trim()) return fallback();

  // Hard guarantee: `contains` compares a lowercased condition against a
  // lowercased field value. If tokenization ever produces a value that is
  // not literally a substring of raw, fall back to an exact match rather
  // than emit a rule that can never fire.
  if (!raw.toLowerCase().includes(value.toLowerCase())) return fallback();

  // The canonical form is the resolver's own idea of the stable core: it
  // drops leading POS/INTERAC prefixes and trailing state/corporation
  // decorations. When it is a contiguous substring of raw AND every one
  // of its tokens is stable, it is a cleaner (and still valid) condition
  // than the raw prefix. This is where `canonicalize` actually helps;
  // otherwise the raw prefix above wins.
  const canonical = canonicalize(raw);
  const canonicalTokens = canonical.split(/\s+/).filter(Boolean);
  if (
    canonical !== raw &&
    codePointLength(canonical) >= 4 &&
    canonicalTokens.length > 0 &&
    canonicalTokens.every(
      (token, index) => variableStart(token, index === 0) === undefined,
    ) &&
    raw.toLowerCase().includes(canonical.toLowerCase())
  ) {
    value = canonical;
  }

  // Re-assert the substring guarantee after the canonical hint.
  if (!raw.toLowerCase().includes(value.toLowerCase())) return fallback();

  return { op: 'contains', value };
}
