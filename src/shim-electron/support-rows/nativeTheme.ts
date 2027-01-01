// The support rows of `nativeTheme`.

import { ELSEWHERE, LISTEN, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The person\'s colour scheme'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('nativeTheme')('different', 'shouldUseDarkColors shouldUseDarkColorsForSystemIntegratedUI', '`shouldUseDarkColors` follows the person\'s colour scheme while `themeSource` is `system`. Set to `light` or `dark`, the media rules of the sheets ' +
    'the page can read, `matchMedia` and the root\'s `color-scheme` follow it too; a sheet of another origin served without CORS, a frame and ' +
    '`<picture>` sources go on following the person. In the page of a hidden window, `nativeTheme` is the tab\'s.', 'follows the person\'s colour scheme, or the one set'),
  ...of('nativeTheme')('different', 'themeSource', '`shouldUseDarkColors` follows the person\'s colour scheme while `themeSource` is `system`. Set to `light` or `dark`, the media rules of the sheets ' +
    'the page can read, `matchMedia` and the root\'s `color-scheme` follow it too; a sheet of another origin served without CORS, a frame and ' +
    '`<picture>` sources go on following the person. In the page of a hidden window, `nativeTheme` is the tab\'s.', 'follows the person\'s colour scheme, or the one set', { level: 'partial', limit: 'Forcing light or dark does not reach frames, `<picture>` sources or style sheets of another site served without CORS.', fix: 'core' }),
  ...of('nativeTheme')('different', 'shouldUseHighContrastColors shouldUseInvertedColorScheme inForcedColorsMode prefersReducedTransparency',
    'Each reads its own media query of the tab\'s page, from the page of a hidden window too: `prefers-contrast`, `inverted-colors`, ' +
    '`forced-colors` and `prefers-reduced-transparency`.', 'reads the matching media query'),
  ...of('nativeTheme')('inert', 'shouldDifferentiateWithoutColor', 'Reads `undefined`, as on Linux: macOS has it.', 'undefined, as on Linux', { ...ELSEWHERE }),
  ...of('nativeTheme')('works', LISTEN, '`updated` fires when one of the answers changes; Electron has no other event.', '', { events: ['updated'] })
]
