// The support rows of `webContents`.

import { LISTEN, each, of, type SupportRow } from '../support-row.ts'

const CONTENTS_CODE = '`executeJavaScript` runs the code in the page with the page\'s own `eval`, once it has stopped loading, and answers the value as ' +
  'that page made it, with no copy. In a window\'s page there is one world, so the code sees what the preload and the page defined. A view\'s ' +
  '`about:blank` or written page is a realm of its own, with no preload and no Node, so the code sees only what that page defined. `insertCSS` ' +
  'adds a `style` element to the page, and `removeInsertedCSS` removes it by the key `insertCSS` answered.'
const HISTORY_LIST = 'The tab\'s history is the browser\'s. A page reads the entries of its own site in it, through the Navigation API, and not the ones ' +
  'before and after the site.'
const CONTENTS_FOCUS = '`focus` focuses the page as far as a browser lets a page take focus. `reload` reloads the tab, which starts the app ' +
  'over, main included.'
const DEBUGGER = 'The DevTools protocol is the browser\'s, and a page has no client of it. `attach`, `detach` and `isAttached` keep whether the app ' +
  'holds the debugger; `attach` throws while it is attached, and `detach` fires with `target closed` when a view\'s page is closed. ' +
  '`sendCommand` carries out `Emulation.setDeviceMetricsOverride` on a view\'s page, laying it out at that `width` and `height` and nothing more: ' +
  '`deviceScaleFactor`, `mobile`, `screenWidth`, `screenHeight`, `positionX`, `positionY` and `screenOrientation` are not applied, so the page ' +
  'reads the tab\'s screen and pixel ratio. It also carries out `Emulation.clearDeviceMetricsOverride`; any other command, or either on a ' +
  'window\'s page, rejects with an error that names it.'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The page of a window or a view, as main reaches it'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('webContents')('different', 'getAllWebContents fromId getFocusedWebContents', 'Answer among the pages of the app\'s windows and views ' +
    'that are not closed. The tab\'s exists from the start, whether or not main constructs a window.', 'answers among the pages of the app\'s windows'),
  ...each('webContents')('works', 'id ipc getTitle isLoading isLoadingMainFrame', '', ''),
  ...each('webContents')('partial', 'mainFrame', 'Has `url`, `routingId` and `processId`; it is also `event.senderFrame`. Its other members read ' +
    '`undefined`.', 'has url, routingId and processId only'),
  ...each('webContents')('works', 'session', 'The window\'s session: the one `webPreferences.session` is, else the partition ' +
    '`webPreferences.partition` names, else the default session.', ''),
  ...each('webContents')('different', 'getURL',
    'Answers the address `loadURL` or `loadFile` was given, as it was given, with the page\'s live hash once the page runs. In a page with no ' +
    'main it answers the page\'s own address until a window loads another.',
    'the address the window was loaded with'),
  ...each('webContents')('different', 'loadURL loadFile',
    'A window\'s page is already there, so a load fetches nothing for it. The first load keeps the address, lets the page run and fires the load ' +
    'events. A later one moves the page to another path, query or hash under the same scheme and host, with `history.pushState` and a `popstate` ' +
    'event, and rejects with an error that names it for any other address. A view\'s first load opens its frame (see `WebContentsView`): a page ' +
    '`orivon.json` lists, `about:blank`, or a `data:` address of HTML written into the frame; `loadFile` of a view takes a listed page, and any other ' +
    'address is refused. Of the options only `baseURLForDataURL` is read, for a `data:` address: it is the written page\'s `<base>` and the origin ' +
    'its requests are sent as, never the page\'s own origin or address, which are the Web3site\'s. A page of `about:blank` or a `data:` address takes ' +
    'no later address.',
    'a window\'s page is open; a view\'s first load opens it'),
  ...each('webContents')('different', 'send postMessage',
    'Reach the page\'s `ipcRenderer` listeners of the channel in a later task, queued until the page\'s `dom-ready`. The arguments arrive ' +
    'copied, as Electron\'s IPC copies them.',
    'reaches the page\'s ipcRenderer listeners'),
  ...each('webContents')('partial', LISTEN,
    'The load events fire, in Electron\'s order: `did-start-loading`, `dom-ready`, `did-frame-finish-load`, `did-finish-load` and ' +
    '`did-stop-loading`; so do `ipc-message` and `ipc-message-sync`, and `destroyed` when a view\'s page is closed. A listener for any other ' +
    'event is kept and never called.',
    'only the load events, ipc-message and destroyed fire',
    { events: ['did-start-loading', 'dom-ready', 'did-frame-finish-load', 'did-finish-load', 'did-stop-loading', 'ipc-message', 'ipc-message-sync', 'destroyed'] }),
  ...each('webContents')('different', 'setWindowOpenHandler',
    'The windows the page asks for, with `window.open` or a link whose target is `_blank`, are put to the handler. `deny` opens nothing. `allow` ' +
    'leaves the window to the browser, which opens a tab: no `BrowserWindow` is made for it.',
    'allow opens a browser tab, not a BrowserWindow'),
  ...each('webContents')('different', 'executeJavaScript', CONTENTS_CODE, 'a window\'s one world; a view\'s page has a world of its own'),
  ...each('webContents')('different', 'insertCSS removeInsertedCSS', CONTENTS_CODE, 'a style element of the page'),
  ...each('webContents')('different', 'getUserAgent setUserAgent', '`setUserAgent` is kept and answered by `getUserAgent`; requests leave with the ' +
    'browser\'s own user agent.', 'kept; requests use the browser\'s user agent'),
  ...each('webContents')('different', 'getZoomFactor setZoomFactor getZoomLevel setZoomLevel', 'Set and read a CSS zoom of the page, the one ' +
    '`webFrame` sets, apart from the zoom the person set for the tab. A level is the factor 1.2 raised to it, as in Electron.', 'a CSS zoom of the page'),
  ...each('webContents')('different', 'focus', CONTENTS_FOCUS, 'focuses the page as far as a browser lets it'),
  ...each('webContents')('different', 'reload', CONTENTS_FOCUS, 'reload starts the app over'),
  ...each('webContents')('inert', 'openDevTools closeDevTools toggleDevTools', 'Do nothing: the browser\'s DevTools are the person\'s to open.',
    'does nothing: DevTools are the person\'s to open'),
  ...each('webContents')('inert', 'isDevToolsOpened isDevToolsFocused isCrashed isAudioMuted isCurrentlyAudible isBeingCaptured isOffscreen',
    'Answer `false`: the page lives as long as the tab, and a page cannot see the tab\'s DevTools or sound.', 'always false', { returns: false }),
  ...each('webContents')('works', 'isDestroyed', '', ''),
  ...each('webContents')('different', 'close', 'Closes a view\'s page: its frame goes, `destroyed` fires, `isDestroyed()` answers `true`, and a load ' +
    'or `executeJavaScript` rejects with an error that names it. The page of a window does nothing: a page cannot close its tab. ' +
    '`waitForBeforeUnload` is not read.', 'closes a view\'s page; a window\'s does nothing'),
  ...each('webContents')('works', 'debugger.attach debugger.detach debugger.isAttached', DEBUGGER, ''),
  ...each('webContents')('partial', 'debugger.sendCommand', DEBUGGER, 'only width and height of setDeviceMetricsOverride, on a view'),
  ...each('webContents')('different', 'isFocused', 'Answers whether the page\'s document has the focus, as `BrowserWindow.isFocused` does: a window and its ' +
    'page are one here.', 'reads the page\'s focus'),
  ...each('webContents')('inert', 'setAudioMuted setBackgroundThrottling setIgnoreMenuShortcuts setFrameRate setImageAnimationPolicy ' +
    'setWebRTCIPHandlingPolicy stop',
    'Do nothing: a page cannot mute, throttle, stop or close its tab.', 'does nothing'),
  ...each('webContents')('different', 'canGoBack canGoForward canGoToOffset navigationHistory.canGoBack navigationHistory.canGoForward ' +
    'navigationHistory.canGoToOffset', HISTORY_LIST + ' Answer whether it has an entry to go back to, forward to, or by that offset.',
    'reads the site\'s entries in the tab\'s history'),
  ...each('webContents')('different', 'goBack goForward goToIndex goToOffset navigationHistory.goBack navigationHistory.goForward ' +
    'navigationHistory.goToIndex navigationHistory.goToOffset',
    'Move the tab through its history with `history.back()`, `history.forward()` and `history.go()`, within the entries of the page\'s own site: where ' +
    'the matching `canGo` call answers `false` nothing happens, so the page never leaves its site by one, and an offset of 0 does nothing. A move to ' +
    'another document of the site loads that page, which starts the app over; a move between the entries of one document fires `popstate`.',
    'moves in the tab\'s history, within the site'),
  ...each('webContents')('different', 'navigationHistory.length navigationHistory.getActiveIndex', HISTORY_LIST + ' Answer how many entries it has, and the ' +
    'position of the current one.', 'counts the site\'s entries in the tab\'s history'),
  ...each('webContents')('inert', 'clearHistory navigationHistory.clear', 'Do nothing: the tab\'s history is the browser\'s, and a page cannot clear it.',
    'does nothing: the history is the browser\'s'),
  ...each('webContents')('inert', 'navigationHistory.removeEntryAtIndex', 'Answers `false`: a page cannot remove an entry of the tab\'s history.',
    'always false', { returns: false }),
  ...each('webContents')('rejects', 'navigationHistory.restore', 'Rejects with an error that names it: the tab\'s history is the browser\'s.',
    'rejects: the history is the browser\'s'),
  ...each('webContents')('inert', 'navigationHistory.getEntryAtIndex', 'Answers `null`: the web gives a page no title for an entry.', 'always null', { returns: null }),
  ...each('webContents')('inert', 'navigationHistory.getAllEntries', 'Answers an empty list: the web gives a page no title for an entry.', 'always empty',
    { returns: [] }),
  ...each('webContents')('inert', 'undo redo cut copy paste pasteAndMatchStyle delete selectAll unselect',
    'Do nothing: main cannot drive the page\'s editing. The page\'s own shortcuts and `document.execCommand` do.', 'does nothing: the page edits itself'),
  ...each('webContents')('different', 'findInPage stopFindInPage', 'Finds in the page\'s visible text and marks the matches with the CSS highlight API, firing `found-in-page` ' +
    'with the count and the active match. Text inside form fields is not searched.', 'finds in visible text, not in form fields'),
  ...each('webContents')('different', 'insertText', 'Types the text at the focus. The page gets `input` and no `beforeinput`, which Electron fires first.', 'no beforeinput'),
  ...each('webContents')('different', 'sendInputEvent', 'Dispatches the events on the page and does what the browser does with them: types, deletes, moves the ' +
    'focus, clicks, scrolls. The events are untrusted, so what needs a person\'s gesture stays refused, and ' +
    '`:hover` does not follow.', 'untrusted events on the page'),
  ...each('webContents')('partial', 'print', 'Opens the browser\'s print dialog, whatever the options say (`silent` too), and answers success once it ' +
    'has closed, a cancel included.', 'opens the print dialog; options are not applied'),
  ...each('webContents')('rejects', 'printToPDF capturePage takeHeapSnapshot', 'Reject with an error that names the function: a page cannot make a PDF or a picture of itself, or a heap ' +
    'snapshot.', 'rejects: the browser does not give a page this'),
  ...each('webContents')('partial', 'savePage', 'Writes the document\'s markup to the path, whatever the save type: no images, styles or scripts beside it.', 'writes the markup alone'),
  ...each('webContents')('partial', 'downloadURL', 'Reads the address through the window\'s session and hands it to the browser as a download. `will-download` ' +
    'does not fire, and there is no `DownloadItem`.', 'downloads it; no will-download'),
  ...each('webContents')('partial', 'copyImageAt copyVideoFrameAt saveVideoFrameAs', 'Copy or save the picture at the point. A picture of another origin with no CORS cannot be read, and ' +
    'copying needs a click just before.', 'other origins cannot be read; needs a click'),
  ...each('webContents')('works', 'adjustSelection centerSelection replace scrollToTop scrollToBottom', '', ''),
  ...each('webContents')('different', 'replaceMisspelling', 'Replaces the selection: the browser does not tell a page which word it marked.', 'replaces the selection'),
  ...each('webContents')('different', 'executeJavaScriptInIsolatedWorld', 'Runs the scripts in the page\'s one world, which the page\'s own globals are in.', 'runs in the page\'s world'),
  ...each('webContents')('different', 'sendToFrame', 'Sends to the main frame, the only one there is to send to.', 'the main frame only'),
  ...each('webContents')('different', 'reloadIgnoringCache', 'Reloads as `reload` does: the browser keeps its cache.', 'reloads, with the cache'),
  ...each('webContents')('works', 'getType isWaitingForResponse isPainting getBackgroundThrottling getFrameRate getWebRTCIPHandlingPolicy getWebRTCUDPPortRange getDevToolsTitle setDevToolsTitle isCaretBrowsingEnabled', '', ''),
  ...each('webContents')('different', 'getOSProcessId getProcessId getMediaSourceId getOrCreateDevToolsTargetId', 'Answer a number or a name of the app\'s own: a tab is one process, and nothing outside the page reads ' +
    'them.', 'an id of the page\'s own'),
  ...each('webContents')('different', 'getZoomMode setZoomMode setCaretBrowsingEnabled setVisualZoomLevelLimits', 'Keep what they are given and change nothing: zoom and caret browsing are the browser\'s.', 'kept, not applied'),
  ...each('webContents')('different', 'getPrintersAsync getAllSharedWorkers', 'Answer an empty list: a page cannot list them.', 'always empty'),
  ...each('webContents')('inert', 'addWorkSpace removeWorkSpace inspectElement inspectServiceWorker inspectSharedWorker inspectSharedWorkerById invalidate setDevToolsWebContents showDefinitionForSelection startPainting stopPainting endFrameSubscription setWebRTCUDPPortRange disableDeviceEmulation', 'Do nothing: the DevTools are the browser\'s, and there is no offscreen painting or device emulation to ' +
    'stop.', 'does nothing'),
  ...each('webContents')('throws', 'beginFrameSubscription clone forcefullyCrashRenderer startDrag enableDeviceEmulation', 'Throw an error that names the function: a page cannot read its own frames, copy itself, crash itself, ' +
    'start a native drag or change the size the browser reports.', 'throws: the browser does not give a page this')
]
