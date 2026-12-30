import { Trans } from 'react-i18next';

/**
 * What the review cannot do.
 *
 * These are the things a person would otherwise find out the hard way —
 * after the import, when the transactions are already in the budget and
 * nothing can be done about it. So they are said plainly, up front.
 *
 * The strings live here, and not next to the code that knows them,
 * because they are TRANSLATED TEXT while the code is data: a dynamic
 * `t(code)` is invisible to the extractor, so the strings would never
 * reach the translations. Here they are literal, so the extractor finds
 * them.
 */
export const HELP_LIMITATIONS = [
  <Trans key="accounts">
    A file is imported into the account you opened the review for. The review
    reads the account details in an OFX file to warn about a mismatch and to
    suggest an account, but it still cannot split a file that contains two bank
    statements — those all land in the chosen account.
  </Trans>,
  <Trans key="vendor-map">
    The payee names you remember are remembered for the whole budget, not for
    one account. The same vendor name in two accounts keeps only the last
    choice. This silent learning is deprecated; create a rule to choose on
    purpose.
  </Trans>,
  <Trans key="rules">
    A rule you create here applies to future transactions, from now on. The
    suggested rules match this row&apos;s vendor or payee; one you write in the
    rule editor can match anything. Neither changes the transactions you already
    have.
  </Trans>,
  <Trans key="transfers">
    A transfer rule is scoped to the account you create it from; the other
    account&apos;s statement reconciles against the mirror by amount and date.
    If you import several transfers of the same amount on nearby days, the
    review warns when it cannot tell which one a row belongs to — check those
    rows before importing, because a missed match leaves a duplicate.
  </Trans>,
  <Trans key="splits">
    A split that was imported before is matched to the old one by the
    bank&apos;s id. Its legs are matched by position, so a leg you added by hand
    may be overwritten or deleted.
  </Trans>,
  <Trans key="atomic">
    The import is not all-or-nothing. If it fails partway, what was already
    saved stays in your budget. Pressing Ctrl+Z once takes back everything the
    import saved.
  </Trans>,
  <Trans key="keyboard-layout">
    Shortcuts use the physical key positions of a US keyboard. Shift+4 is the
    amount key and ? (Shift+slash) opens this help; on another layout those keys
    may print different characters.
  </Trans>,
];
