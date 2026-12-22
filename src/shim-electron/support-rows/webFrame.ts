// The support rows of `webFrame`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The page\'s zoom, styles and scripts'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('webFrame', 'renderer')('different', 'setZoomFactor getZoomFactor setZoomLevel getZoomLevel', 'Set and read a CSS zoom of the page, apart ' +
    'from the zoom the person set for the tab. A level is the factor 1.2 raised to it, as in Electron. In the page of a hidden window, `webFrame` ' +
    'is the tab\'s, and zooms the tab\'s page.', 'a CSS zoom of the page'),
  ...of('webFrame', 'renderer')('different', 'executeJavaScript executeJavaScriptInIsolatedWorld insertCSS removeInsertedCSS',
    '`executeJavaScript` runs the code with the page\'s own `eval`, and `executeJavaScriptInIsolatedWorld` runs its scripts the same way whatever the ' +
    'world id: there is one world. `insertCSS` adds a style the page\'s own `<meta>` policy does not drop, and answers the key that removes it. ' +
    'A page whose own `<meta>` policy leaves `\'unsafe-eval\'` out refuses `eval`, so `executeJavaScript` rejects there. In the page of a hidden ' +
    'window, `webFrame` is the tab\'s: the code runs in the tab\'s page, and the style is added there.',
    'runs in the page\'s one world'),
  ...of('webFrame', 'renderer')('inert', 'setVisualZoomLevelLimits', 'Does nothing: pinch zoom is the browser\'s.', 'does nothing'),
  ...of('webFrame', 'renderer')('throws', 'setSpellCheckProvider getResourceUsage clearCache', 'Throw an error that names the function.', 'throws by name')
]
