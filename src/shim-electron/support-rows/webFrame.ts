// The support rows of `webFrame`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The page\'s zoom, styles and scripts'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('webFrame', 'renderer')('different', 'setZoomFactor getZoomFactor setZoomLevel getZoomLevel', 'Set and read a CSS zoom of the page, apart ' +
    'from the zoom the person set for the tab. A level is the factor 1.2 raised to it, as in Electron. A page in a frame is laid out smaller and ' +
    'drawn larger, so its size and media queries follow; the tab\'s own page takes a CSS `zoom`.', 'a CSS zoom on the tab\'s own page'),
  ...of('webFrame', 'renderer')('different', 'executeJavaScript executeJavaScriptInIsolatedWorld insertCSS removeInsertedCSS',
    '`executeJavaScript` runs the code with the page\'s own `eval`, and `executeJavaScriptInIsolatedWorld` runs its scripts the same way whatever the ' +
    'world id: there is one world. `insertCSS` adds a style the page\'s own `<meta>` policy does not drop, and answers the key that removes it. ' +
    'A page whose own `<meta>` policy leaves `\'unsafe-eval\'` out refuses `eval`, so `executeJavaScript` rejects there.',
    'runs in the page\'s one world'),
  ...of('webFrame', 'renderer')('inert', 'setVisualZoomLevelLimits', 'Does nothing: pinch zoom is the browser\'s.', 'does nothing'),
  ...of('webFrame', 'renderer')('different', 'setSpellCheckProvider', 'The provider is never asked: the browser checks spelling in its own languages.',
    'the browser checks spelling'),
  ...of('webFrame', 'renderer')('different', 'getResourceUsage', 'Sums what the page\'s resource timings list, by kind, not Chromium\'s memory cache.',
    'summed from the resource timings'),
  ...of('webFrame', 'renderer')('different', 'clearCache', 'Does nothing: a page holds no cache of its own to drop.', 'does nothing'),
  ...of('webFrame', 'renderer')('works', 'insertText', '', ''),
  ...of('webFrame', 'renderer')('different', 'findFrameByName getFrameForSelector firstChild nextSibling parent top', 'Answer the `webFrame` of a frame ' +
    'of the app\'s page that the page may read; a frame of another origin is not found.', 'frames of the app\'s own origin'),
  ...of('webFrame', 'renderer')('different', 'opener', 'Reads `null`: a window the page opens is the browser\'s.', 'always null'),
  ...of('webFrame', 'renderer')('different', 'routingId frameToken findFrameByRoutingId findFrameByToken', 'The ids are those `webFrameMain` reads ' +
    'for the same frame, so one sent over IPC finds the frame on either side, child frames of the app\'s own origin included. The numbers and the ' +
    'token\'s text are the shim\'s own.', 'the shim\'s own numbers, the same on both sides'),
  ...of('webFrame', 'renderer')('different', 'getWordSuggestions isWordMisspelled', 'Answer no suggestion and `false`, as Electron does with no ' +
    'dictionary loaded: the browser tells a page nothing of its spell checker.', 'no word is reported misspelled'),
  ...of('webFrame', 'renderer')('inert', 'setIsolatedWorldInfo', 'Does nothing: there is one world.', 'does nothing')
]
