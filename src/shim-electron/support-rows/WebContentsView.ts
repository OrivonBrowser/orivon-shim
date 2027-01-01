// The support rows of `WebContentsView`.

import { each, of, type SupportRow } from '../support-row.ts'
import { VIEW_SHOWN } from './shared.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'A page in a frame of the tab'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'WebContentsView', 'A page in a frame of the tab, not a page of its own, with the members of `View`. Its first load opens it: a page `orivon.json` lists, ' +
    'which has its own runtime and modules as a later window\'s page has; `about:blank`; or a `data:` address of HTML, which ' +
    'main scripts with `executeJavaScript`. A `data:` page has an origin of its own, as in Electron, and reaches nothing of the tab (see ' +
    '`webContents.loadURL` for what does not work in it): `baseURLForDataURL` gives it a `<base>` and the origin its requests are sent as. An ' +
    '`about:blank` page has the Web3site\'s origin, its `window.top` and `window.parent` are the tab\'s, and its requests are sent ' +
    'as origin `null`, those to the Web3site\'s own origin too. Neither page has Node: their requests leave ' +
    'through the shim\'s `http` or `https` in the view\'s session, with its cookies and `webRequest` hooks (to another site, `SameSite=None` cookies alone, and ' +
    'after a redirect to another origin none unless `credentials` is `include`), and the host needs the network ' +
    'permission: an answer of another origin is read only where CORS allows that origin, which is asked first with `OPTIONS` for a request a form could not send, unless the view was made with `webSecurity: false`. A ' +
    'request carries `Origin` as the page\'s origin in Electron (to another origin, and to its own with a method other than GET or HEAD), the ' +
    '`User-Agent` of the session (the browser\'s own until `setUserAgent`), `Accept: */*`, `Accept-Encoding: identity` and the headers the page ' +
    'set, and no `Referer`, `Sec-Fetch-*`, `Accept-Language` or client hints unless a hook adds them. ' +
    'A handler of the app\'s is asked with that `Origin` too, and with `credentials` `omit` where the page\'s default goes to another origin. Of `webPreferences` only `session`, ' +
    '`partition`, `webSecurity`, `offscreen`, `javascript` (`false` runs none of the page\'s scripts) and, for what a preload may `require`, `nodeIntegration` and `sandbox` are read: `contextIsolation` and `backgroundThrottling` are not. A page of another site ' +
    'is a `<webview>`, shown where `orivon.json` lists its origin under `web.embed`, with no Node, no preload and no script from main; else it ' +
    'is refused with an error that names the line to add. A handler of the app\'s for `http` or `https` is not asked for that page, which comes from ' +
    'the network (the view warns). ' +
    `${VIEW_SHOWN} The \`webContents\` option throws.`, 'a frame, or a webview for another site; data: pages apart', { level: 'partial', limit: 'The view is a frame in the tab: pages of other sites have no preload or script from main, and `contextIsolation` is ignored.', fix: 'browser' })
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...each('WebContentsView')('works', 'webContents', '', '')
]
