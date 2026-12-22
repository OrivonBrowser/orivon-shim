// The support rows of the `<webview>` element, which is no export of `electron`: `support.json` holds them as `webview`.

import { each, type SupportRow } from '../support-row.ts'

/** The `about` of the element's module in `support.json`. */
export const ABOUT = 'The `<webview>` of a page whose `webPreferences` say `webviewTag: true`, in the tab, a later window or a view. A guest of ' +
  'another site is the browser\'s own `<webview>`, under the `web.embed` grant; a page of the app\'s own is a frame, and a `data:` address a ' +
  'document apart.'

const tag = each('', 'renderer')
const ASKED = 'Asked of the guest\'s page once it said `dom-ready`, and throws Electron\'s error before. For another site\'s page the browser\'s own ' +
  '`<webview>` answers; for a page of the app\'s own it does what the row of the `webContents` member of that name says.'
const FOR_THEM = 'The browser gives another site\'s guest its own preferences, whatever the element says. '

/** The rows of its members, and of the listeners every element has. */
export const MEMBERS: readonly SupportRow[] = [
  ...tag('different', 'src', 'Shows the address in a guest laid over the element, which follows its box, its clip, `display`, opacity and ' +
    '`pointer-events`, and is cut out where the page draws something over it, as 25 points of the element tell. An address on this computer ' +
    '(`localhost`, `127.0.0.1`) that the build lists no page for is refused by name. A page of the app\'s own shown here can reach the window that shows it, since both are the app\'s site.', 'a guest laid over the element; a local server is refused'),
  ...tag('different', 'partition', `Names the session main sees as the guest's. ${FOR_THEM}Their data is kept in one store for every guest of the app; a page ` +
    'of the app\'s own keeps its `localStorage` and the like with the rest of the app.', 'the session main sees; the stored data is not apart'),
  ...tag('different', 'preload', 'Runs before the scripts of a page of the app\'s own, with `ipcRenderer`: the build\'s bundle of the script, or else the file ' +
    'as `session.registerPreloadScript` reads one. A page of another site and a `data:` page run none.', 'runs in a page of the app\'s own, in no other'),
  ...tag('different', 'nodeintegration', 'With `webpreferences="contextIsolation=no"`, and in a window with both, a page of the app\'s own has what a ' +
    'window\'s page has of Node here. Any other guest has no `process`, no `Buffer` and no `orivon`.', 'gives Node to a page of the app\'s own alone'),
  ...tag('different', 'allowpopups', 'With it the windows the guest asks for are put to its `setWindowOpenHandler`, as those of a window; without it none opens and ' +
    'none is asked about.', 'the guest\'s handler is asked, else a tab opens'),
  ...tag('different', 'webpreferences', `Read into the preferences \`will-attach-webview\` gets, held to those of the page. ${FOR_THEM}A page of the app's own ` +
    'reads of them what a window\'s page does.', 'main sees them; another site\'s guest keeps the browser\'s'),
  ...tag('different', 'nodeintegrationinsubframes plugins disablewebsecurity enableblinkfeatures disableblinkfeatures',
    'Read into the preferences `will-attach-webview` gets, and changes nothing of the page.', 'main sees it; the page is as without it'),
  ...tag('different', 'useragent', 'Answered by the guest\'s `getUserAgent`; requests leave with the browser\'s own user agent.', 'kept; requests carry the browser\'s'),
  ...tag('different', 'httpreferrer', 'Given to the first load as `httpReferrer`; the browser sends the referrer its own policy gives.', 'the browser sends its own referrer'),
  ...tag('works', 'getWebContentsId getURL getTitle isLoading isLoadingMainFrame isWaitingForResponse', '', ''),
  ...tag('different', 'loadURL reload reloadIgnoringCache stop canGoBack canGoForward canGoToOffset clearHistory goBack goForward goToIndex goToOffset ' +
    'isCrashed getUserAgent setUserAgent insertCSS removeInsertedCSS executeJavaScript setAudioMuted isAudioMuted isCurrentlyAudible undo redo cut copy ' +
    'centerSelection paste pasteAndMatchStyle delete selectAll unselect scrollToTop scrollToBottom adjustSelection replace replaceMisspelling insertText ' +
    'findInPage stopFindInPage print sendInputEvent setZoomFactor setZoomLevel getZoomFactor getZoomLevel setVisualZoomLevelLimits downloadURL', ASKED,
  'asked of the guest\'s page, as its webContents row says'),
  ...tag('different', 'capturePage printToPDF', 'Answered by the browser\'s own `<webview>` for another site\'s page. For a page of the app\'s own they reject: a page ' +
    'cannot make a picture or a PDF of itself.', 'rejects for a page of the app\'s own'),
  ...tag('different', 'send sendToFrame', 'Heard by the `ipcRenderer` of a page of the app\'s own; `sendToFrame` sends to its main frame. A page of another site ' +
    'has no `ipcRenderer`.', 'heard by a page of the app\'s own'),
  ...tag('inert', 'openDevTools closeDevTools inspectElement inspectServiceWorker inspectSharedWorker showDefinitionForSelection',
    'Do nothing: the DevTools are the browser\'s, and the person\'s to open.', 'does nothing: the DevTools are the browser\'s'),
  ...tag('inert', 'isDevToolsOpened isDevToolsFocused', 'Answer `false`: a page cannot see the browser\'s DevTools.', 'always false', { returns: false }),
  ...tag('different', 'addEventListener removeEventListener', 'The events of Electron\'s element fire at it, with their members. `ipc-message` is what the guest\'s ' +
    '`ipcRenderer.sendToHost` sent. `context-menu` fires for another site\'s page alone, and the `devtools-*` events never do.',
  'the events of the guest; devtools events never fire', {
    events: ['load-commit', 'did-attach', 'did-finish-load', 'did-fail-load', 'did-frame-finish-load', 'did-start-loading', 'did-stop-loading', 'dom-ready',
      'page-title-updated', 'page-favicon-updated', 'enter-html-full-screen', 'leave-html-full-screen', 'console-message', 'found-in-page', 'will-navigate',
      'will-frame-navigate', 'did-start-navigation', 'did-redirect-navigation', 'did-navigate', 'did-frame-navigate', 'did-navigate-in-page', 'close', 'ipc-message',
      'render-process-gone', 'destroyed', 'media-started-playing', 'media-paused', 'did-change-theme-color', 'update-target-url', 'context-menu']
  })
]
