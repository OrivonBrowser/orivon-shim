// The support rows of `nativeTheme`.

import { LISTEN, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The person\'s colour scheme'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('nativeTheme')('different', 'shouldUseDarkColors shouldUseDarkColorsForSystemIntegratedUI themeSource',
    '`shouldUseDarkColors` follows the person\'s colour scheme (`prefers-color-scheme`) while `themeSource` is `system`. `themeSource` is kept and ' +
    'decides it otherwise; it does not change what the page\'s own media queries match. In the page of a hidden window, `nativeTheme` is the ' +
    'tab\'s, and reads the tab\'s media queries.',
    'follows the person\'s colour scheme'),
  ...of('nativeTheme')('different', 'shouldUseHighContrastColors shouldUseInvertedColorScheme inForcedColorsMode prefersReducedTransparency',
    'Each reads its own media query of the tab\'s page, from the page of a hidden window too: `prefers-contrast`, `inverted-colors`, ' +
    '`forced-colors` and `prefers-reduced-transparency`.', 'reads the matching media query'),
  ...of('nativeTheme')('inert', 'shouldDifferentiateWithoutColor', 'Reads `false`.', 'always false', { returns: false }),
  ...of('nativeTheme')('partial', LISTEN, '`updated` fires when one of the answers changes. No other event exists.', 'updated fires when an answer ' +
    'changes', { events: ['updated'] })
]
