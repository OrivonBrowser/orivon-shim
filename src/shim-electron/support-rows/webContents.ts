// The support rows of `webContents`.

import { ELSEWHERE, LISTEN, each, of, type SupportRow } from '../support-row.ts'

const CONTENTS_CODE = '`executeJavaScript` runs the code in the page with the page\'s own `eval`, once it has stopped loading, and answers the value as ' +
  'that page made it, with no copy. In a window\'s page there is one world, so the code sees what the preload and the page defined. A view\'s ' +
  '`about:blank` or `data:` page is a realm of its own, with no preload and no Node, so the code sees only what that page defined. `insertCSS` ' +
  'adds a style the page\'s own `<meta>` policy does not drop (a constructed sheet; a `<style>` element for CSS with `@import`), and ' +
  '`removeInsertedCSS` removes it by the key `insertCSS` answered. A page whose own `<meta>` policy leaves `\'unsafe-eval\'` out of ' +
  '`script-src` refuses `eval`, so `executeJavaScript` rejects there with `EvalError` until the policy names it.'
const HISTORY_LIST = 'The tab\'s history is the browser\'s. A page reads the entries of its own site in it, through the Navigation API, and not the ones ' +
  'before and after the site.'
const CONTENTS_FOCUS = '`focus` focuses the page as far as a browser lets a page take focus.'
const FRAMED = 'The first window\'s page runs in a frame over the tab where the build lists more than one page that is not hidden, sets ' +
  '`pageFrames`, or the first load asks for another page than the tab\'s, `about:blank`, a `data:` address or another site\'s; a later window\'s ' +
  'always does. A framed page reads `window.top !== window`.'
const DEBUGGER = 'The DevTools protocol is the browser\'s, and a page has no client of it. `attach`, `detach` and `isAttached` keep whether the app ' +
  'holds the debugger; `attach` throws while it is attached, and `detach` fires with `target closed` when a view\'s page is closed. ' +
  '`sendCommand` carries out what the page can: `Runtime.evaluate` and `callFunctionOn` by value; `Page.navigate`, `reload`, `bringToFront`, ' +
  '`getFrameTree`, the navigation history and `addScriptToEvaluateOnNewDocument` (for loads that follow it); `Network.enable` with its events ' +
  'and `getResponseBody` for the requests of `fetch` and `XMLHttpRequest`, and the session\'s cookies; `Input` events, which the page reads as ' +
  'untrusted; the user agent overrides; and, on a view\'s page only, `Emulation.setDeviceMetricsOverride` (`width` and `height` only) and its ' +
  'clearing. Any other command rejects with an error that names it.'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The page of a window or a view, as main reaches it'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('webContents')('different', 'getAllWebContents fromId getFocusedWebContents', 'Answer among the pages of the app\'s windows and views ' +
    'that are not closed. The tab\'s exists from the start, whether or not main constructs a window.', 'answers among the pages of the app\'s windows'),
  ...each('webContents')('works', 'id ipc getTitle isLoading isLoadingMainFrame', '', ''),
  ...each('webContents')('different', 'mainFrame', 'The page as a `WebFrameMain`, also `event.senderFrame`: `url`, `origin`, `name`, `top`, ' +
    '`parent`, `frames`, `framesInSubtree`, `visibilityState`, `detached`, `executeJavaScript`, `reload`, `send`, `postMessage`, `ipc` and ' +
    '`isDestroyed`. Its ids are the shim\'s own. The frames are the page\'s `iframe`s; one of another origin runs no code, and none hears `send`, ' +
    'as none has a preload.', 'the page and its iframes, with ids of the shim\'s own', { level: 'partial', limit: 'A frame of another origin runs no code, to protect other sites, and no child frame hears `send`.', fix: 'rule' }),
  ...each('webContents')('works', 'session', 'The window\'s session: the one `webPreferences.session` is, else the partition ' +
    '`webPreferences.partition` names, else the default session.', ''),
  ...each('webContents')('different', 'getURL',
    'Answers the address `loadURL` or `loadFile` was given, as it was given but for the slash of a bare host (`app://-/`), with the page\'s live hash once the page runs. In a page with no ' +
    'main it answers the page\'s own address until a window loads another.',
    'the address the window was loaded with'),
  ...each('webContents')('different', 'loadURL loadFile', `A load shows a page the build lists, matched by the path the address ends with, or an empty \`about:blank\`, or a \`data:\` HTML document, or ` +
    'shows another site\'s page in a `<webview>` under the `web.embed` grant (with no preload and no Node), and fires the load events; where the ' +
    'tab has no `<webview>` it refuses by name. A load asked while ' +
    'one is under way ends it, and its promise rejects with `ERR_ABORTED` (-3), as in Electron (a change of hash alone waits its turn); after a ' +
    'load that failed with no page, `executeJavaScript` rejects. ' + FRAMED +
    ' There a load of another page, or the same one again, opens a new document, whose preload and scripts run anew, and only a change of hash keeps ' +
    'it. The tab\'s own page cannot be replaced: a later load there moves it to another path, query or hash under the same scheme and host, with ' +
    '`history.pushState` and a `popstate` event, and rejects for any other address. A page that is not listed is refused by name, except one of a scheme `protocol` serves, whose handler\'s document runs in the frame with the preload and its scripts (see `protocol.handle`). A view\'s first load opens its frame (see `WebContentsView`), and a later one gives it another, but for a listed page, which a load moves by its history: a page ' +
    '`orivon.json` lists, `about:blank`, or a `data:` address of HTML; `loadFile` of a view takes a listed page, and any other ' +
    'address is refused. A page of a `data:` address has an origin of its own, as in Electron: a frame that reaches neither the app nor its ' +
    'storage, with no preload. Where the window\'s `webPreferences` give its page Node, it has `process`, `global`, `Buffer`, the timers and `require` of `ipcRenderer` and of the modules that need no files, storage or network (`assert`, `buffer`, `events`, `os`, `path`, `punycode`, `querystring`, `stream`, `string_decoder`, `timers`, `url`, `util`); every other module refuses by name. `executeJavaScript`, `insertCSS`, the title, the load events, printing, `printToPDF`, `capturePage`, focus, `window.open`, links, ' +
    'forms, `on...` attributes and `location` work there. The code of its scripts and attributes and what main runs is given a `location` of the shim\'s in the browser\'s place, so an `eval` or a ' +
    '`new Function` of the page\'s own reads the browser\'s (`about:srcdoc`) and moves the frame alone. Such a page takes its window to an address of the web or of a scheme `protocol` serves, never to `data:`, ' +
    '`file:` or `about:`; a form\'s fields go only to a handler, and a form that posts to another site or a window of its own is refused by name. The text of a script the app\'s own scheme serves can be read by the page that names it. ' +
    '`sendInputEvent` reaches it, though `before-input-event` and the menu\'s accelerators do not hear its keys; `findInPage` and zoom of its text do not reach it, and a page no build gave the runtime runs no code of main\'s, nor does ' +
    'one of a Web3site served from `127.0.0.1`, where Chromium refuses the runtime to a frame of no origin. Of the options only `baseURLForDataURL` is read, for a `data:` address: it is the page\'s `<base>` and the origin its requests are sent as, never ' +
    'the page\'s own origin or address. A WebSocket of the app\'s own page to a server in the main process says the origin the first window\'s address has in Electron (`Origin: file://`); a `fetch`, and a ' +
    'server in another process, hear the site\'s.', 'loads the pages the build lists', { level: 'partial', limit: 'Only a page the build lists, `about:blank`, a `data:` page or an allowed other site can load, and the tab\'s own page cannot be replaced.', fix: 'core' }),
  ...each('webContents')('different', 'send postMessage',
    'Reach the page\'s `ipcRenderer` listeners of the channel in a later task, queued until the page\'s `dom-ready`. The arguments arrive ' +
    'copied, as Electron\'s IPC copies them.',
    'reaches the page\'s ipcRenderer listeners'),
  ...each('webContents')('different', LISTEN, 'The events of a load fire: `did-start-loading`, `did-start-navigation`, `did-frame-navigate`, `did-navigate`, `dom-ready`, ' +
    '`did-frame-finish-load`, `did-finish-load`, `did-stop-loading`, and `did-fail-load` and `did-fail-provisional-load` with `ERR_FAILED` for a ' +
    'load that does not happen. The page\'s own are heard in the page from the first listener to the last: `will-navigate` and ' +
    '`will-frame-navigate` (where `preventDefault()` stops the page; a navigation started from another document, a frame of another site ' +
    'in the page or a window the page opened, is not heard and not stopped), `did-navigate-in-page`, `page-title-updated`, `page-favicon-updated`, ' +
    '`did-change-theme-color`, `did-create-window` (for a page of the app\'s own), `before-input-event`, `before-mouse-event`, `input-event`, `context-menu` (with a listener the browser\'s menu ' +
    'stays shut), `console-message`, the media, full-screen, focus, `zoom-changed`, `update-target-url` and `content-bounds-updated` events, ' +
    '`will-attach-webview`, `did-attach-webview` and `will-prevent-unload`; so are `ipc-message`, `ipc-message-sync` and `destroyed`. `before-input-event`, ' +
    '`before-mouse-event`, `input-event` and `context-menu` are heard in the page\'s frames of its own origin too; a frame of another site, or one ' +
    'inside a shadow tree, is not heard. Where this differs: a listener of ' +
    'the page\'s own on `window` hears a key or the mouse before `before-input-event` and `before-mouse-event` do; in the tab, `console-message` ' +
    'reports what main prints through `globalThis.console` too; `will-prevent-unload` cannot make a page that reloads or leaves do so (at `close()` and `app.quit()` `preventDefault()` does); `did-frame-navigate` and `will-frame-navigate` are of the main ' +
    'frame only. `render-process-gone` fires after `forcefullyCrashRenderer`, and for no other death. A page cannot see these, so they never fire: `cursor-changed`, the `devtools-*` events, ' +
    '`unresponsive`, `will-redirect`, `did-redirect-navigation`, `preload-error`, and `login` and the ' +
    '`select-*` questions, which the browser asks the person itself. A page of another site, shown in a `<webview>`, tells of its own moves: ' +
    '`will-navigate`, `will-redirect`, `did-redirect-navigation`, `did-navigate`, `did-navigate-in-page`, `page-title-updated`, `dom-ready`, ' +
    '`did-finish-load`, `did-fail-load` and the loading events, which arrive after the fact, so `preventDefault()` stops none of them; `getURL` ' +
    'answers where it is. A `data:` page, or one an `http` handler makes, runs apart and tells of its title, icon and theme colour alone: its `console-message` and media events do not fire.', 'devtools and dialog events never fire', { events: ['did-start-loading', 'did-start-navigation', 'did-frame-navigate', 'did-navigate', 'dom-ready', 'did-frame-finish-load', 'did-finish-load',
      'did-stop-loading', 'did-fail-load', 'did-fail-provisional-load', 'will-navigate', 'will-frame-navigate', 'did-navigate-in-page', 'page-title-updated',
      'page-favicon-updated', 'did-change-theme-color', 'before-input-event', 'before-mouse-event', 'input-event', 'context-menu', 'console-message',
      'media-started-playing', 'media-paused', 'audio-state-changed', 'enter-html-full-screen', 'leave-html-full-screen', 'focus', 'blur', 'zoom-changed',
      'update-target-url', 'content-bounds-updated', 'did-create-window', 'render-process-gone', 'will-attach-webview', 'did-attach-webview',
      'will-prevent-unload', 'ipc-message', 'ipc-message-sync', 'destroyed', 'paint'], level: 'partial', limit: '`cursor-changed`, `devtools-*`, `unresponsive`, `will-redirect`, `did-redirect-navigation`, `preload-error`, `login` and the `select-*` events never fire.', fix: 'core' }),
  ...each('webContents')('different', 'setWindowOpenHandler', 'The windows the page and its frames ask for, with `window.open`, a link or a form that names another window (a `<base>` target too) ' +
    'and a middle or modified click on a link, are put to the handler. `deny` opens nothing. With ' +
    '`allow`, or no handler, a page the build lists opens in a `BrowserWindow`, as in Electron: its options are those of the features and of ' +
    '`overrideBrowserWindowOptions`, `window.open` answers its `window`, whose `opener` is the page, `did-create-window` fires, and it closes ' +
    'with its opener unless `outlivesOpener`. Any other address, `about:blank` among them, is left to the browser, which opens a tab. ' +
    '`createWindow` is not called.', 'a window for a page of the app, else a browser tab', { level: 'partial', limit: '`createWindow` is not called.', fix: 'can' }),
  ...each('webContents')('different', 'executeJavaScript', CONTENTS_CODE, 'a window\'s one world; a view\'s page has a world of its own', { level: 'partial', limit: 'It rejects on a page whose policy forbids `eval`, which Electron\'s does not.', fix: 'core' }),
  ...each('webContents')('different', 'insertCSS removeInsertedCSS', CONTENTS_CODE, 'a style the page\'s policy does not drop'),
  ...each('webContents')('different', 'getUserAgent setUserAgent', '`setUserAgent` is kept and answered by `getUserAgent`; requests leave with the ' +
    'browser\'s own user agent.', 'kept; requests use the browser\'s user agent', { level: 'partial', limit: 'Requests keep the browser\'s own user agent.', fix: 'core' }),
  ...each('webContents')('different', 'getZoomFactor setZoomFactor getZoomLevel setZoomLevel', 'Set and read the zoom of the page, apart from the ' +
    'zoom the person set for the tab. A level is the factor 1.2 raised to it, as in Electron. A page in a frame is laid out smaller and drawn larger, ' +
    'so its size, `vh` and media queries follow, as in Electron; the tab\'s own page takes a CSS `zoom`, which `100vh` does not follow.', 'a CSS zoom on the tab\'s own page', { level: 'partial', limit: 'On the tab\'s own page the zoom does not follow `100vh` and media queries.', fix: 'core' }),
  ...each('webContents')('different', 'focus', CONTENTS_FOCUS, 'focuses the page as far as a browser lets it', { level: 'partial', limit: 'A page cannot bring its tab or the browser to the front.', fix: 'core' }),
  ...each('webContents')('different', 'reload reloadIgnoringCache', 'Reloads a page in a frame, and main goes on running, as in Electron. The ' +
    'tab\'s own page is reloaded with the tab, which starts the app over, main included. ' + FRAMED, 'the tab\'s own page starts the app over', { level: 'partial', limit: 'Reloading the tab\'s own page starts the whole app over, main included.', fix: 'core' }),
  ...each('webContents')('different', 'openDevTools toggleDevTools', 'Open the browser\'s DevTools for the tab while a click or a key press is ' +
    'being handled, as the person\'s F12 does; the options are not read. Otherwise, or where the browser offers it to no app, they do nothing ' +
    'and the console says why. `toggleDevTools` does not close them.', 'opens DevTools only at a click', { level: 'partial', limit: 'DevTools open only during a click or key press, cannot be closed by the app, and the options are ignored.', fix: 'core' }),
  ...each('webContents')('inert', 'closeDevTools', 'Does nothing and says so in the console: a page cannot close the browser\'s DevTools.', 'does nothing: DevTools are the person\'s to close', { limit: 'Does nothing or always answers `false`: a page cannot see or close DevTools or see a capture.', fix: 'core' }),
  ...each('webContents')('inert', 'isDevToolsOpened', 'Answers `false` and says so in the console: a page cannot see the tab\'s DevTools.', 'always false', { returns: false, limit: 'Does nothing or always answers `false`: a page cannot see or close DevTools or see a capture.', fix: 'core' }),
  ...each('webContents')('inert', 'isDevToolsFocused isBeingCaptured', 'Answer `false`: the page lives as long as the tab, and a page cannot see the tab\'s DevTools.', 'always false', { returns: false, limit: 'Does nothing or always answers `false`: a page cannot see or close DevTools or see a capture.', fix: 'core' }),
  ...each('webContents')('different', 'setAudioMuted', 'Mute the page\'s own sound and answer what was set. A muted ' +
    'page\'s `audio` and `video` elements are silent, the ones it has and the ones it plays later, and the page goes on reading the `muted` it set. ' +
    'Web Audio is muted for connections to the speakers made after the first mute: a context connected before it goes on sounding. An ' +
    '`OfflineAudioContext` renders as ever. ' +
    '`isCurrentlyAudible` answers whether an element of the page is playing and not muted; sound made with Web Audio alone reads `false`.', 'mutes the page\'s media, not the tab', { level: 'partial', limit: 'Web Audio connected to the speakers before the first mute keeps sounding.', fix: 'can' }),
  ...each('webContents')('different', 'isAudioMuted', 'Mute the page\'s own sound and answer what was set. A muted ' +
    'page\'s `audio` and `video` elements are silent, the ones it has and the ones it plays later, and the page goes on reading the `muted` it set. ' +
    'Web Audio is muted for connections to the speakers made after the first mute: a context connected before it goes on sounding. An ' +
    '`OfflineAudioContext` renders as ever. ' +
    '`isCurrentlyAudible` answers whether an element of the page is playing and not muted; sound made with Web Audio alone reads `false`.', 'mutes the page\'s media, not the tab'),
  ...each('webContents')('different', 'isCurrentlyAudible', 'Mute the page\'s own sound and answer what was set. A muted ' +
    'page\'s `audio` and `video` elements are silent, the ones it has and the ones it plays later, and the page goes on reading the `muted` it set. ' +
    'Web Audio is muted for connections to the speakers made after the first mute: a context connected before it goes on sounding. An ' +
    '`OfflineAudioContext` renders as ever. ' +
    '`isCurrentlyAudible` answers whether an element of the page is playing and not muted; sound made with Web Audio alone reads `false`.', 'mutes the page\'s media, not the tab', { level: 'partial', limit: 'Sound made with Web Audio alone reads as `false`.', fix: 'core' }),
  ...each('webContents')('works', 'isDestroyed', '', ''),
  ...each('webContents')('different', 'close', 'Closes a view\'s page or a later window\'s: its frame goes, `destroyed` fires, `isDestroyed()` ' +
    'answers `true`, and a load or `executeJavaScript` rejects with an error that names it. The first window\'s does nothing: a page cannot close its ' +
    'tab. `waitForBeforeUnload` is not read.', 'the first window\'s does nothing', { level: 'partial', limit: 'Does nothing on the first window, and `waitForBeforeUnload` is ignored.', fix: 'core' }),
  ...each('webContents')('works', 'debugger.attach debugger.detach debugger.isAttached', DEBUGGER, ''),
  ...each('webContents')('partial', 'debugger.sendCommand', DEBUGGER, 'only the commands a page can carry out', { limit: 'Only a few DevTools protocol commands work: any other one rejects.', fix: 'core' }),
  ...each('webContents')('different', 'isFocused', 'Answers whether the page\'s document has the focus, as `BrowserWindow.isFocused` does: a window and its ' +
    'page are one here.', 'reads the page\'s focus'),
  ...each('webContents')('inert', 'setBackgroundThrottling setImageAnimationPolicy', 'Do nothing: a page cannot throttle, stop or close its tab.', 'does nothing', { limit: 'Does nothing: the browser decides throttling and animation.', fix: 'core' }),
  ...each('webContents')('inert', 'stop', 'Do nothing: a page cannot throttle, stop or close its tab.', 'does nothing', { limit: 'Does nothing: a load cannot be stopped.', fix: 'can' }),
  ...each('webContents')('inert', 'setWebRTCIPHandlingPolicy', 'Does nothing: WebRTC gathers addresses as the browser does, so a call peer or a STUN ' +
    'server may learn addresses the policy would hide. A console message says so.', 'does nothing: WebRTC may show addresses', { level: 'security', limit: 'The policy cannot be applied, so a call peer or STUN server may learn addresses it would hide.', fix: 'core' }),
  ...each('webContents')('works', 'setIgnoreMenuShortcuts', '', ''),
  ...each('webContents')('different', 'canGoBack canGoForward canGoToOffset navigationHistory.canGoBack navigationHistory.canGoForward ' +
    'navigationHistory.canGoToOffset', HISTORY_LIST + ' Answer whether it has an entry to go back to, forward to, or by that offset.', 'reads the site\'s entries in the tab\'s history', { level: 'partial', limit: 'Only the site\'s own history entries are seen and reached, to protect what the person visited elsewhere.', fix: 'rule' }),
  ...each('webContents')('different', 'goBack goForward goToIndex goToOffset navigationHistory.goBack navigationHistory.goForward ' +
    'navigationHistory.goToIndex navigationHistory.goToOffset', 'Move the tab through its history with `history.back()`, `history.forward()` and `history.go()`, within the entries of the page\'s own site: where ' +
    'the matching `canGo` call answers `false` nothing happens, so the page never leaves its site by one, and an offset of 0 does nothing. A move to ' +
    'another document of the site loads that page, which starts the app over; a move between the entries of one document fires `popstate`.', 'moves in the tab\'s history, within the site', { level: 'partial', limit: 'Only the site\'s own history entries are seen and reached, to protect what the person visited elsewhere.', fix: 'rule' }),
  ...each('webContents')('different', 'navigationHistory.length navigationHistory.getActiveIndex', HISTORY_LIST + ' Answer how many entries it has, and the ' +
    'position of the current one.', 'counts the site\'s entries in the tab\'s history', { level: 'partial', limit: 'Only the site\'s own history entries are seen and reached, to protect what the person visited elsewhere.', fix: 'rule' }),
  ...each('webContents')('inert', 'clearHistory navigationHistory.clear', 'Do nothing: the tab\'s history is the browser\'s, and a page cannot clear it.', 'does nothing: the history is the browser\'s', { limit: 'The tab\'s history cannot be cleared or edited: it holds the person\'s visits to other sites.', fix: 'rule' }),
  ...each('webContents')('inert', 'navigationHistory.removeEntryAtIndex', 'Answers `false`: a page cannot remove an entry of the tab\'s history.', 'always false', { returns: false, limit: 'The tab\'s history cannot be cleared or edited: it holds the person\'s visits to other sites.', fix: 'rule' }),
  ...each('webContents')('different', 'navigationHistory.restore', 'Replaces the current entry with the first one given and pushes the others, ' +
    'then goes back to `index`, with `history.pushState`: the entries of the site before the current one stay. Only entries of the page\'s own ' +
    'site are taken. `pageState` is not put back.', 'pushes the entries into the tab\'s history', { level: 'partial', limit: 'Entries before the current one stay, and `pageState` is not restored.', fix: 'core' }),
  ...each('webContents')('different', 'navigationHistory.getEntryAtIndex navigationHistory.getAllEntries', HISTORY_LIST + ' Answer the address ' +
    'and title of each, or of the one at that index, `null` where there is none. The title of an entry left before the page last loaded is `\'\'`.', 'reads the site\'s entries in the tab\'s history', { level: 'partial', limit: 'Only the site\'s own history entries are seen and reached, to protect what the person visited elsewhere.', fix: 'rule' }),
  ...each('webContents')('different', 'undo redo cut copy delete selectAll unselect', 'Run the document command of that name where the focus ' +
    'is, in the page or in a frame of its own origin. `copy` and `cut` need no click.', 'runs the document command'),
  ...each('webContents')('partial', 'paste pasteAndMatchStyle', 'The browser refuses a page the paste command, so the clipboard\'s text is read ' +
    'and typed in, which works only where the person lets the site read the clipboard, asked at a call that follows a click; else nothing is ' +
    'pasted and the console says so.', 'pastes only where the site may read the clipboard', { limit: 'Pasting works only where the person lets the site read their clipboard.', fix: 'rule' }),
  ...each('webContents')('different', 'downloadURL', 'A download in the window\'s session, as `session.downloadURL` makes one: its `will-download` ' +
    'fires, and unless prevented the file is saved where its listener says, or handed to the browser.', 'through the session\'s will-download'),
  ...each('webContents')('different', 'findInPage stopFindInPage', 'Finds in the page\'s visible text and marks the matches with the CSS highlight API, firing `found-in-page` ' +
    'with the count and the active match. Text inside form fields is not searched.', 'finds in visible text, not in form fields', { level: 'partial', limit: 'Text inside form fields is not searched.', fix: 'can' }),
  ...each('webContents')('different', 'insertText', 'Types the text at the focus. The page gets `input` and no `beforeinput`, which Electron fires first.', 'no beforeinput', { level: 'partial', limit: 'The page gets no `beforeinput` event.', fix: 'can' }),
  ...each('webContents')('different', 'sendInputEvent', 'Dispatches the events on the page and does what the browser does with them: types, deletes, moves the ' +
    'focus, clicks, scrolls. A key is heard by `before-input-event` and runs the menu\'s accelerator, as in Electron. The events are untrusted, so what needs a ' +
    'person\'s gesture stays refused, and ' +
    '`:hover` does not follow.', 'untrusted events on the page', { level: 'partial', limit: 'The events are untrusted, so anything that needs a real click or key press is refused and `:hover` does not follow.', fix: 'core' }),
  ...each('webContents')('partial', 'print', 'Opens the browser\'s print dialog. `pageSize`, `landscape`, `margins`, `scaleFactor`, `color`, ' +
    '`printBackground`, `header` and `footer` are put on the page as a print style for that job. The printer, the copies, the page ranges and ' +
    'whether to print at all are chosen in the dialog, so `silent`, `deviceName`, `copies`, `pageRanges`, `collate`, `duplexMode`, `dpi` and ' +
    '`pagesPerSheet` are not applied. The callback answers success as the dialog closes, a cancel included, and the errors Electron gives for a ' +
    'wrong argument.', 'the dialog picks printer, copies and ranges', { limit: 'The printer, copies, page ranges and silent printing cannot be set: the person chooses in the browser\'s dialog.', fix: 'core' }),
  ...each('webContents')('different', 'capturePage', 'Answers a `NativeImage` of what the page shows, or of `rect` of it, at the display\'s ' +
    'scale. The browser gives a page no picture of itself, so the document is laid out again with its styles, fonts, pictures, typed values, ' +
    'scroll positions, focus and `:hover`, and drawn on a canvas: beside Chromium\'s own screenshot of 15 pages, under 0.4% of the pixels differ ' +
    'by more than 16 of 255 on 14 and 1.2% on one (on a display of scale 2, up to 8%, all of it at the edges of letters). Not in the picture: a frame of another site and a ' +
    'closed shadow tree, which are blank; a font a script made from bytes; the highlight of selected text and the caret; the browser\'s own ' +
    'controls over a video; a WebGL canvas that is not being redrawn. A picture or a style sheet of another site is read through CORS or the ' +
    'site\'s network permission, and is blank without; a page with an origin of its own (a `data:` address, or one a handler of `http` or `https` makes) copies itself, so of ' +
    'other addresses only what it may read through CORS is in its picture. It rejects where the page\'s policy lets no image come from `data:`, and for a page of ' +
    'another site. `stayHidden` and `stayAwake` are not read.', 'the page drawn again from its document', { level: 'partial', limit: 'The picture is redrawn by the page, so a frame of another site, a closed shadow tree and the caret are missing.', fix: 'core' }),
  ...each('webContents')('different', 'beginFrameSubscription', 'Hands the callback the page as `capturePage` draws it, and ' +
    'the part that differs from the frame before, at once and then as the page changes, up to 30 times a second. Drawing a frame takes the ' +
    'page\'s own time, so at least as long as it took is left between two: about 20 frames a second for an ordinary page, and 2 for one with an origin of its own (a `data:` address), whose changes the tab does not hear.', 'fewer frames, each drawn from the document', { level: 'partial', limit: 'Frames are redrawn by the page itself, far slower than Chromium\'s, and no texture is shared.', fix: 'core' }),
  ...each('webContents')('different', 'endFrameSubscription', 'Hands the callback the page as `capturePage` draws it, and ' +
    'the part that differs from the frame before, at once and then as the page changes, up to 30 times a second. Drawing a frame takes the ' +
    'page\'s own time, so at least as long as it took is left between two: about 20 frames a second for an ordinary page, and 2 for one with an origin of its own (a `data:` address), whose changes the tab does not hear.', 'fewer frames, each drawn from the document'),
  ...each('webContents')('different', 'startPainting', 'A window made with ' +
    '`webPreferences.offscreen` fires `paint` with its frames, drawn as `beginFrameSubscription` draws them, up to the frame rate set (60 at first). ' +
    '`event.texture` is never there: `useSharedTexture` is not read. A window that is shown is drawn in the tab too. For any other window they ' +
    'answer and do what Electron\'s do, which is nothing.', 'fewer frames, each drawn from the document', { level: 'partial', limit: 'Frames are redrawn by the page itself, far slower than Chromium\'s, and no texture is shared.', fix: 'core' }),
  ...each('webContents')('different', 'stopPainting isPainting isOffscreen setFrameRate getFrameRate invalidate', 'A window made with ' +
    '`webPreferences.offscreen` fires `paint` with its frames, drawn as `beginFrameSubscription` draws them, up to the frame rate set (60 at first). ' +
    '`event.texture` is never there: `useSharedTexture` is not read. A window that is shown is drawn in the tab too. For any other window they ' +
    'answer and do what Electron\'s do, which is nothing.', 'fewer frames, each drawn from the document'),
  ...each('webContents')('different', 'printToPDF', 'Answers a PDF of the page with every option of Electron\'s but `generateTaggedPDF`, which is read and does ' +
    'nothing. The document is laid out for paper (`@media print`, `@page`, the breaks its styles ask for, a table\'s head on each page, what is fixed on every ' +
    'page) and cut between lines and rows. Beside Chromium\'s own PDFs of 10 documents: as many pages in each, and the same words on every page, but for a ' +
    'box that sticks to the bottom of the screen, which is on another page, and a `*` a style adds. Each page is a picture of 216 pixels an inch with its words over it, ' +
    'invisible, so text is selected and searched but is not sharp at any size, and a file is larger (0.1 to 0.5 MB a page). Links lead where ' +
    'they led. Not among the words: the markers of lists and what `::before` and `::after` add. What is not in a picture of the page ' +
    '(`capturePage`) is not on paper. It rejects where the page\'s policy lets no frame load from `blob:` or no image from `data:`.', 'pages are pictures with invisible text over them', { level: 'partial', limit: 'Pages are pictures with invisible text over them, not sharp vector output, `generateTaggedPDF` is ignored and list markers are not selectable text.', fix: 'core' }),
  ...each('webContents')('rejects', 'takeHeapSnapshot', 'Rejects with an error that names it: a page cannot take a heap snapshot.', 'rejects: the browser does not give a page this', { limit: 'It rejects: a page cannot take a heap snapshot.', fix: 'core' }),
  ...each('webContents')('different', 'savePage', 'Writes the three kinds as Electron does: `HTMLOnly` the document as the site sent it, ' +
    '`HTMLComplete` the page with its pictures, scripts, style sheets and frames in `<name>_files`, `MHTML` one file with what the page draws. ' +
    'A resource of another site is saved where CORS or the site\'s network permission lets it be read, and is otherwise left as its address. The ' +
    'bytes of the files differ from Chromium\'s.', 'saves the page; unreadable resources stay as addresses', { level: 'partial', limit: 'A resource of another site that cannot be read is left as a link, and the files differ from Chromium\'s.', fix: 'core' }),
  ...each('webContents')('different', 'copyImageAt copyVideoFrameAt saveVideoFrameAs', 'Take the picture at the point: an image, a canvas, an ' +
    'SVG, a CSS background or a video\'s frame, through shadow trees and frames the page may read. A picture of another site is read through ' +
    'CORS or the site\'s network permission. Where the browser refuses the copy for want of a click, it is made at the next one. ' +
    '`saveVideoFrameAs` saves `frame.png` to Downloads and asks no name.', 'copies at the next click where the browser asks for one', { level: 'partial', limit: 'A picture of another site needs CORS or network permission, and `saveVideoFrameAs` asks no file name.', fix: 'core' }),
  ...each('webContents')('different', 'clone', 'Answers a new `webContents`, shown nowhere, that loads the same address, with the entries of the ' +
    'history as its own list. It has no preload or `webPreferences` of the one copied.', 'a new view at the same address, with no preload of its own', { level: 'partial', limit: 'The new `webContents` has no preload and none of the original\'s `webPreferences`.', fix: 'can' }),
  ...each('webContents')('different', 'forcefullyCrashRenderer', 'The page of a window in a frame ends: `render-process-gone` fires with ' +
    'reason `killed`, the page runs nothing, and `reload` loads it anew. The tab\'s own page runs main too and cannot be ended: it is hidden and ' +
    'receives no messages until `reload`, which starts the app over.', 'the tab\'s own page is hidden, not killed', { level: 'partial', limit: 'The tab\'s own page cannot be ended: it is only hidden until reloaded.', fix: 'core' }),
  ...each('webContents')('different', 'isCrashed', 'The page of a window in a frame ends: `render-process-gone` fires with ' +
    'reason `killed`, the page runs nothing, and `reload` loads it anew. The tab\'s own page runs main too and cannot be ended: it is hidden and ' +
    'receives no messages until `reload`, which starts the app over.', 'the tab\'s own page is hidden, not killed'),
  ...each('webContents')('partial', 'enableDeviceEmulation', 'A page in a frame is laid out at `viewSize` (or the screen ' +
    'size, for a `mobile` position) and drawn at `scale`; scripts and `matchMedia` read the emulated screen, pixel ratio and place. The tab\'s ' +
    'own page cannot be resized: its root element is held to the size, and `vw` and CSS width media queries do not follow. CSS `@media` rules ' +
    'on `device-width` and `resolution` stay the browser\'s.', 'the tab\'s own page keeps its CSS media queries', { limit: 'The tab\'s own page cannot be resized, so `vw` and width media queries do not follow.', fix: 'core' }),
  ...each('webContents')('different', 'disableDeviceEmulation', 'Puts back the size, scale, screen and pixel ratio `enableDeviceEmulation` changed.',
    'undoes what was emulated'),
  ...each('webContents')('partial', 'startDrag', 'Fills the drag the browser is making, so it works only while the `dragstart` that sent the ' +
    'message is being dispatched: main must call it with no `await` before. A drop inside the app reads the files from `dataTransfer`; onto a folder or another ' +
    'program only the first one goes, and as a copy.', 'only inside dragstart; one file leaves the app', { limit: 'Works only during the `dragstart` event, and onto another program only the first file goes, as a copy.', fix: 'core' }),
  ...each('webContents')('works', 'adjustSelection centerSelection replace scrollToTop scrollToBottom', '', ''),
  ...each('webContents')('different', 'replaceMisspelling', 'Replaces the selection: the browser does not tell a page which word it marked.', 'replaces the selection', { level: 'partial', limit: 'It replaces the selection, not a word the spell checker marked.', fix: 'core' }),
  ...each('webContents')('different', 'executeJavaScriptInIsolatedWorld', 'Runs the scripts in the page\'s one world, which the page\'s own globals are in.', 'runs in the page\'s world', { level: 'partial', limit: 'There is no isolated world: the code shares the page\'s globals.', fix: 'core' }),
  ...each('webContents')('different', 'getWebRTCIPHandlingPolicy', 'Answers `default`: no policy is applied.', 'always default', { level: 'partial', limit: 'Always answers `default`.', fix: 'core' }),
  ...each('webContents')('different', 'sendToFrame', 'Sends to the main frame, the only one there is to send to.', 'the main frame only', { level: 'partial', limit: 'Only the main frame can be sent to.', fix: 'unknown' }),
  ...each('webContents')('works', 'getType isWaitingForResponse getBackgroundThrottling getWebRTCUDPPortRange getDevToolsTitle setDevToolsTitle isCaretBrowsingEnabled', '', ''),
  ...each('webContents')('different', 'getOSProcessId getProcessId getMediaSourceId getOrCreateDevToolsTargetId', 'Answer a number or a name of the app\'s own: a tab is one process, and nothing outside the page reads ' +
    'them.', 'an id of the page\'s own', { level: 'partial', limit: 'Answers a made-up value that nothing outside the app can use.', fix: 'core' }),
  ...each('webContents')('different', 'getZoomMode setZoomMode setCaretBrowsingEnabled setVisualZoomLevelLimits', 'Keep what they are given and change nothing: zoom and caret browsing are the browser\'s.', 'kept, not applied', { level: 'partial', limit: 'Only remembered: zoom mode, caret browsing, zoom limits and throttling cannot be changed.', fix: 'core' }),
  ...each('webContents')('different', 'getPrintersAsync getAllSharedWorkers', 'Answer an empty list: a page cannot list them.', 'always empty', { level: 'partial', limit: 'Always an empty list.', fix: 'core' }),
  ...each('webContents')('inert', 'addWorkSpace removeWorkSpace inspectElement inspectServiceWorker inspectSharedWorker inspectSharedWorkerById setDevToolsWebContents setWebRTCUDPPortRange', 'Do nothing: the DevTools are the browser\'s.', 'does nothing', { limit: 'Does nothing: DevTools and WebRTC ports are the browser\'s.', fix: 'core' }),
  ...each('webContents')('inert', 'showDefinitionForSelection', 'Do nothing: the DevTools are the browser\'s.' + ' Electron does no more on Linux, the platform reported here.', 'does nothing', { ...ELSEWHERE }),
  ...each('webContents')('different', 'audioMuted', 'Reads and sets what `isAudioMuted` and `setAudioMuted` do.', 'mutes the page\'s media, not the tab', { level: 'partial', limit: 'Web Audio connected to the speakers before the first mute keeps sounding.', fix: 'can' }),
  ...each('webContents')('different', 'zoomFactor zoomLevel', 'Read and set what `getZoomFactor`, `setZoomFactor`, `getZoomLevel` and `setZoomLevel` do.', 'a CSS zoom on the tab\'s own page', { level: 'partial', limit: 'On the tab\'s own page the zoom does not follow `100vh` and media queries.', fix: 'core' }),
  ...each('webContents')('different', 'frameRate', 'Reads and sets what `getFrameRate` and `setFrameRate` do.', 'fewer frames, each drawn from the document'),
  ...each('webContents')('different', 'userAgent', 'Reads and sets what `getUserAgent` and `setUserAgent` do.', 'kept; the browser sends its own', { level: 'partial', limit: 'Requests keep the browser\'s own user agent.', fix: 'core' }),
  ...each('webContents')('different', 'zoomMode caretBrowsingEnabled backgroundThrottling', 'Read what their `get` method answers and set ' +
    'through their `set` method, which changes nothing in the browser.', 'changes nothing in the browser', { level: 'partial', limit: 'Only remembered: zoom mode, caret browsing, zoom limits and throttling cannot be changed.', fix: 'core' }),
  ...each('webContents')('works', 'hostWebContents', '', ''),
  ...each('webContents')('different', 'devToolsWebContents opener', 'Read `null`: the browser\'s developer tools are the person\'s, and a window the page ' +
    'opens is the browser\'s, with no `webContents`.', 'always null', { level: 'partial', limit: 'Always `null`.', fix: 'core' }),
  ...each('webContents')('different', 'focusedFrame', 'The main frame or the `iframe` of the app\'s page that has the focus, and `null` while the page ' +
    'does not have it.', 'null while the page is not focused'),
  ...each('webContents')('works', 'debugger navigationHistory', '', ''),
  ...of('webContents')('works', 'fromFrame', '', ''),
  ...of('webContents')('different', 'fromDevToolsTargetId', 'Finds the `webContents` by the id `getOrCreateDevToolsTargetId` answers, which is the app\'s own.',
    'by the app\'s own target ids')
]
