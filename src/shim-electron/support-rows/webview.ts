// The support rows of the `<webview>` element, which is no export of `electron`: `support.json` holds them as `webview`.

import { ELSEWHERE, each, type SupportRow } from '../support-row.ts'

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
    '(`localhost`, `127.0.0.1`) that the build lists no page for is refused by name. A page of the app\'s own shown here can reach the window that shows it, since both are the app\'s site.', 'a guest laid over the element; a local server is refused', { level: 'partial', limit: 'An address on this computer that the build lists no page for is refused, and the page is covered where the app draws over the element.', fix: 'core' }),
  ...tag('different', 'partition', `Names the session main sees as the guest's. ${FOR_THEM}Their data is kept in one store for every guest of the app; a page ` +
    'of the app\'s own keeps its `localStorage` and the like with the rest of the app.', 'the session main sees; the stored data is not apart', { level: 'partial', limit: 'All guests of the app share one data store.', fix: 'core' }),
  ...tag('different', 'preload', 'Runs before the scripts of a page of the app\'s own, with `ipcRenderer`: the build\'s bundle of the script, or else the file ' +
    'as `session.registerPreloadScript` reads one. A page of another site and a `data:` page run none.', 'runs in a page of the app\'s own, in no other', { level: 'partial', limit: 'To protect other sites, their pages run no preload of the app and have no Node.', fix: 'rule' }),
  ...tag('different', 'nodeintegration', 'With `webpreferences="contextIsolation=no"`, and in a window with both, a page of the app\'s own has what a ' +
    'window\'s page has of Node here. Any other guest has no `process`, no `Buffer` and no `orivon`.', 'gives Node to a page of the app\'s own alone', { level: 'partial', limit: 'To protect other sites, their pages run no preload of the app and have no Node.', fix: 'rule' }),
  ...tag('different', 'allowpopups', 'With it the windows the guest asks for are put to its `setWindowOpenHandler`, as those of a window; without it none opens and ' +
    'none is asked about.', 'the guest\'s handler is asked, else a tab opens'),
  ...tag('different', 'webpreferences', `Read into the preferences \`will-attach-webview\` gets, held to those of the page. ${FOR_THEM}A page of the app's own ` +
    'reads of them what a window\'s page does.', 'main sees them; another site\'s guest keeps the browser\'s', { level: 'partial', limit: 'Another site\'s guest keeps the browser\'s preferences, user agent and referrer.', fix: 'core' }),
  ...tag('different', 'nodeintegrationinsubframes plugins disablewebsecurity enableblinkfeatures disableblinkfeatures', 'Read into the preferences `will-attach-webview` gets, and changes nothing of the page.', 'main sees it; the page is as without it', { level: 'partial', limit: 'The attribute changes nothing, to protect other sites and the person.', fix: 'rule' }),
  ...tag('different', 'useragent', 'Answered by the guest\'s `getUserAgent`; requests leave with the browser\'s own user agent.', 'kept; requests carry the browser\'s', { level: 'partial', limit: 'Another site\'s guest keeps the browser\'s preferences, user agent and referrer.', fix: 'core' }),
  ...tag('different', 'httpreferrer', 'Given to the first load as `httpReferrer`; the browser sends the referrer its own policy gives.', 'the browser sends its own referrer', { level: 'partial', limit: 'Another site\'s guest keeps the browser\'s preferences, user agent and referrer.', fix: 'core' }),
  ...tag('works', 'getWebContentsId getURL getTitle isLoading isLoadingMainFrame isWaitingForResponse', '', ''),
  ...tag('different', 'loadURL reload reloadIgnoringCache canGoBack canGoForward canGoToOffset goBack goForward goToIndex goToOffset isCrashed insertCSS removeInsertedCSS isAudioMuted undo redo cut copy centerSelection delete selectAll unselect scrollToTop scrollToBottom adjustSelection replace setZoomFactor setZoomLevel getZoomFactor getZoomLevel downloadURL', ASKED, 'asked of the guest\'s page, as its webContents row says'),
  ...tag('different', 'stop', ASKED, 'asked of the guest\'s page, as its webContents row says', { level: 'partial', limit: 'In a page of the app\'s own, a load cannot be stopped.', fix: 'can' }),
  ...tag('different', 'clearHistory', ASKED, 'asked of the guest\'s page, as its webContents row says', { level: 'partial', limit: 'In a page of the app\'s own, the history cannot be cleared.', fix: 'core' }),
  ...tag('different', 'getUserAgent setUserAgent', ASKED, 'asked of the guest\'s page, as its webContents row says', { level: 'partial', limit: 'In a page of the app\'s own, requests keep the browser\'s own user agent.', fix: 'core' }),
  ...tag('different', 'executeJavaScript', ASKED, 'asked of the guest\'s page, as its webContents row says', { level: 'partial', limit: 'In a page of the app\'s own, it rejects where the page\'s policy forbids `eval`.', fix: 'core' }),
  ...tag('different', 'setAudioMuted', ASKED, 'asked of the guest\'s page, as its webContents row says', { level: 'partial', limit: 'In a page of the app\'s own, Web Audio connected before the first mute keeps sounding.', fix: 'can' }),
  ...tag('different', 'isCurrentlyAudible', ASKED, 'asked of the guest\'s page, as its webContents row says', { level: 'partial', limit: 'In a page of the app\'s own, sound made with Web Audio alone reads as `false`.', fix: 'core' }),
  ...tag('different', 'paste pasteAndMatchStyle', ASKED, 'asked of the guest\'s page, as its webContents row says', { level: 'partial', limit: 'In a page of the app\'s own, pasting works only where the person lets the site read their clipboard.', fix: 'rule' }),
  ...tag('different', 'replaceMisspelling', ASKED, 'asked of the guest\'s page, as its webContents row says', { level: 'partial', limit: 'In a page of the app\'s own, it replaces the selection, not a word the spell checker marked.', fix: 'core' }),
  ...tag('different', 'insertText', ASKED, 'asked of the guest\'s page, as its webContents row says', { level: 'partial', limit: 'In a page of the app\'s own, there is no `beforeinput` event.', fix: 'can' }),
  ...tag('different', 'findInPage stopFindInPage', ASKED, 'asked of the guest\'s page, as its webContents row says', { level: 'partial', limit: 'In a page of the app\'s own, text inside form fields is not searched.', fix: 'can' }),
  ...tag('different', 'print', ASKED, 'asked of the guest\'s page, as its webContents row says', { level: 'partial', limit: 'In a page of the app\'s own, the printer, copies, page ranges and silent printing cannot be set.', fix: 'core' }),
  ...tag('different', 'sendInputEvent', ASKED, 'asked of the guest\'s page, as its webContents row says', { level: 'partial', limit: 'In a page of the app\'s own, the events are untrusted, so what needs a real click or key press is refused.', fix: 'core' }),
  ...tag('different', 'setVisualZoomLevelLimits', ASKED, 'asked of the guest\'s page, as its webContents row says', { level: 'partial', limit: 'Does nothing: pinch zoom is the browser\'s.', fix: 'core' }),
  ...tag('different', 'capturePage printToPDF', 'Answered by the browser\'s own `<webview>` for another site\'s page. For a page of the app\'s own they reject: a page ' +
    'cannot make a picture or a PDF of itself.', 'rejects for a page of the app\'s own', { level: 'partial', limit: 'They reject for a page of the app\'s own.', fix: 'core' }),
  ...tag('different', 'send sendToFrame', 'Heard by the `ipcRenderer` of a page of the app\'s own; `sendToFrame` sends to its main frame. A page of another site ' +
    'has no `ipcRenderer`.', 'heard by a page of the app\'s own', { level: 'partial', limit: 'A page of another site has no `ipcRenderer`, so that the app cannot reach into it.', fix: 'rule' }),
  ...tag('inert', 'openDevTools closeDevTools inspectElement inspectServiceWorker inspectSharedWorker', 'Do nothing: the DevTools are the browser\'s, and the person\'s to open.', 'does nothing: the DevTools are the browser\'s', { limit: 'Does nothing or always answers `false`: DevTools are the browser\'s.', fix: 'core' }),
  ...tag('inert', 'showDefinitionForSelection', 'Do nothing: the DevTools are the browser\'s, and the person\'s to open.' + ' Electron does no more on Linux, the platform reported here.', 'does nothing: the DevTools are the browser\'s', { ...ELSEWHERE }),
  ...tag('inert', 'isDevToolsOpened isDevToolsFocused', 'Answer `false`: a page cannot see the browser\'s DevTools.', 'always false', { returns: false, limit: 'Does nothing or always answers `false`: DevTools are the browser\'s.', fix: 'core' }),
  ...tag('different', 'addEventListener removeEventListener', 'The events of Electron\'s element fire at it, with their members. `ipc-message` is what the guest\'s ' +
    '`ipcRenderer.sendToHost` sent. `context-menu` fires for another site\'s page alone, and the `devtools-*` events never do.', 'the events of the guest; devtools events never fire', { events: ['load-commit', 'did-attach', 'did-finish-load', 'did-fail-load', 'did-frame-finish-load', 'did-start-loading', 'did-stop-loading', 'dom-ready',
      'page-title-updated', 'page-favicon-updated', 'enter-html-full-screen', 'leave-html-full-screen', 'console-message', 'found-in-page', 'will-navigate',
      'will-frame-navigate', 'did-start-navigation', 'did-redirect-navigation', 'did-navigate', 'did-frame-navigate', 'did-navigate-in-page', 'close', 'ipc-message',
      'render-process-gone', 'destroyed', 'media-started-playing', 'media-paused', 'did-change-theme-color', 'update-target-url', 'context-menu'], level: 'partial', limit: '`context-menu` fires only for another site\'s page, and the `devtools-*` events never.', fix: 'core' })
]
