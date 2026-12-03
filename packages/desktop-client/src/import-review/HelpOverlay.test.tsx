import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { formatKeys, HelpOverlay } from './HelpOverlay';
import { KEYMAP } from './keymap';

describe('the help overlay', () => {
  it('says what the review cannot do', () => {
    // These are the things a person would otherwise find out the hard
    // way: after the import, when the transactions are already in the
    // budget.
    render(<HelpOverlay />);

    expect(screen.getByText('Limitations')).toBeInTheDocument();
    expect(screen.getByText(/cannot split a file/)).toBeInTheDocument();
    expect(
      screen.getByText(/remembered for the whole budget/),
    ).toBeInTheDocument();
    expect(screen.getByText(/not all-or-nothing/)).toBeInTheDocument();
  });

  it('says the shortcuts follow US key positions', () => {
    // Shift+4 and ? are matched by key CODE, not by the character printed
    // on the cap, so a non-US layout needs to be told what the keys are.
    render(<HelpOverlay />);

    expect(
      screen.getByText(/physical key positions of a US keyboard/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Shift\+4/)).toBeInTheDocument();
  });

  it('lists every key the review understands', () => {
    render(<HelpOverlay />);

    // The overlay is rendered from the keymap, so a binding cannot be
    // added without showing up here.
    expect(screen.getByText('Next row')).toBeInTheDocument();
    expect(screen.getByText('Edit split')).toBeInTheDocument();
  });

  it('lists the keys owned by the editors', () => {
    // The split and transfer panes own their keys while they are open;
    // those bindings are not review-scope actions and so are not in the
    // KEYMAP. They still have to be discoverable, without inventing fake
    // keymap actions.
    render(<HelpOverlay />);

    expect(screen.getByText('In the editors')).toBeInTheDocument();
    expect(
      screen.getByText('Ctrl+Enter to save a split or transfer'),
    ).toBeInTheDocument();
    expect(screen.getByText('Escape to cancel')).toBeInTheDocument();
  });

  it('shows EVERY binding the keymap has', () => {
    // The hint strip says the LIVE set — the keys that drive the list —
    // and the rare ones are in the overlay instead. So the overlay is
    // where "every key is discoverable" is kept honest, and this is the
    // guard that says so.
    render(<HelpOverlay />);

    for (const binding of KEYMAP) {
      // The keys, spelled the way the overlay spells them — the same
      // function the overlay uses, so the two cannot drift apart.
      expect(screen.getByText(formatKeys(binding.keys))).toBeInTheDocument();
    }
  });
});
