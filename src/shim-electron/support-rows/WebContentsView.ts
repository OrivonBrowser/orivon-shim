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
    '`webContents.loadURL` for what does not work in it): `baseURLForDataURL` gives it a `<base>` and the origin its requests are sent as. ' +
    'One such page is instead a context of `orivon.web.openContext`, a document that stands at that origin: an empty document (no script, no `on...` attribute, no text or element in `body`, only `meta charset` and an empty `title` in `head`, no attribute but `charset` there and `lang` of `html`), ' +
    'with a `baseURLForDataURL` that is the root of an https origin other than the Web3site\'s own, where `orivon.json` lists that origin under `web.contexts` and the person granted it, and the view\'s session has no proxy. ' +
    '`executeJavaScript` runs there one call after another, so a script that waits for what a later call does (a promise that call resolves) waits until the 60 seconds end, and rejects with the message of what the script threw; a value must be JSON-compatible (`undefined` answers `null`, a `Date` or a `Map` rejects), a call ends after 60 seconds and closes the context, ' +
    'an idle context is closed after five minutes, and two may be open at once. One that ends by itself (a timeout, idleness, a withdrawn grant) fires `render-process-gone`, and `isCrashed()` answers `true`. Where two are open already, or the grant is not held, the page is a frame as above and the console says so. `webContents.close()` and a new load close it. It is never drawn, has no `insertCSS`, no preload and no Node, and keeps none of the `lang` of the document. ' +
    'Nothing of the view\'s session reaches it: no cookies, user agent or `webRequest` hooks, which the console says once where the session has either; a proxy the session takes later closes it; its requests are the Web3site\'s own `https.connect`, answered readably to its origin. ' +
    'A page with anything in it stays a frame with an origin of its own. An ' +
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
    `${VIEW_SHOWN} The \`webContents\` option throws.`, 'a frame, or a webview for another site; data: pages apart', { level: 'partial', limit: 'The view is a frame in the tab: pages of other sites have no preload or script from main, and `contextIsolation` is ignored. A view that stands at another origin is never drawn and has none of the session\'s cookies.', fix: 'core' })
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...each('WebContentsView')('works', 'webContents', '', '')
]
