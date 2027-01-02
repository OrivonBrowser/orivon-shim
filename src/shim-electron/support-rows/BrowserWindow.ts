// The support rows of `BrowserWindow`.

import { ELSEWHERE, LISTEN, each, of, type SupportRow } from '../support-row.ts'
import { VIEW_SHOWN } from './shared.ts'

const NO_WINDOW = 'the browser owns the tab\'s window'
const PAINTED = 'A later window is painted inside the tab, with a title bar (none with `frame: false` or a `titleBarStyle`) the person drags, ' +
  'minimises, maximises and closes with, and edges that resize it. The first window is the tab, which a page cannot size, move, stack, hide or ' +
  'decorate: there this does nothing.'
/** What a window made during a click is instead of painted, where the browser can open one. */
const SYSTEM = ' In Orivon, a window made during a click or a key press of the tab\'s page, whose first page is one the app lists, with a ' +
  'frame, not `transparent`, `modal` or `focusable: false`, and at least 360 by 240, is a window of the system instead, outside the tab, under a ' +
  'bar with the site\'s name. The browser first asks the person, and the load waits for the answer. Refused, it is painted in the tab, the load ' +
  'goes on, and the app is not asked again until the tab is loaded anew. A `window.open` of the app\'s page answers that window\'s own `window`, ' +
  'which reads `closed` if it was refused. Its `getBounds` and `setBounds`, `setSize`, `setPosition` and `center` are the real window\'s, and ' +
  '`resize`, `move`, `focus` and `blur` are its own; a move is seen within 250 ms. A window made with `show: false` is one only where `ready-to-show` is listened for before its page loads, and `isVisible` then answers ' +
  'what `show` was called. `minimize`, `maximize`, `setFullScreen` and `setAlwaysOnTop` do nothing there and say so once. A `modal` window of ' +
  'such a window is painted in the tab, and the page in the window is inert while it is up. The person\'s close button fires `close` while the ' +
  'page is still there. A listener that prevents it and does not hide the window has the browser ask the person whether to leave, where they ' +
  'have used the page: kept, the page stays as it was; left, the window closes and `closed` fires. Where the browser does not ask, the page ' +
  'loads again in a hidden frame and `show` paints it in the tab. The browser\'s own reload of the window looks to the ' +
  'page like the person\'s close, so `close` fires for it too; `location.reload()` and a navigation fire none. So does a page after `hide`, from a `close` listener or not, or once the window is given a view or a `<webview>`: what was typed in it is lost, ' +
  'and it is painted from then on for this site. The application menu\'s ' +
  'bar, its accelerators and `popup` are in it as in a painted window. A page there that goes to another site stays in it: `did-navigate` fires with ' +
  'the address before, as for a painted one, and its size and place are no longer read. It closes when the tab is closed, reloaded or leaves the app.'
/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The tab, and the windows painted in it'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'BrowserWindow', 'The first window constructed is the tab: its size, frame and other options are not applied, but for `show`, `backgroundColor`, ' +
    '`webPreferences.webSecurity`, `session`, `partition`, `preload`, `sandbox` and `javascript`, and `autoHideMenuBar`, `frame` and `titleBarStyle`, which its menu bar reads. A later window is painted inside the tab while it ' +
    'is shown (`show` left out shows it), at its size and place, over its `parent`, with `modal`, `alwaysOnTop` and its other window options; one ' +
    'made with `show: false` and never shown runs laid out and never painted. Its page is any the build lists, the one the first ' +
    'window shows among them, which then runs a second copy of it, with its preload, over the one main; `about:blank`; a `data:` address of HTML, which runs apart from the app, with no preload, and where ' +
    '`nodeIntegration: true` with `contextIsolation: false` and no `sandbox: true` gives `process`, `global`, `Buffer`, `require(\'electron\').ipcRenderer`, without `sendSync`, and Node\'s modules that need no files, storage or network (any other module, and the rest of Electron, refuses by name); ' +
    'or, under `web.embed`, another site. Any other address fails to load (`did-fail-load`) with an error that names it, and that window ' +
    'is not painted. `webPreferences.session`, or else `partition`, puts the window in that session. With `javascript: false` the page\'s own scripts and `on...` attributes do not run, its preloads and main\'s `executeJavaScript` do; a page of another site shown in a `<webview>` runs its scripts all the same. The window\'s preload is the one the build bundled; a ' +
    '`webPreferences.preload` naming a file outside the app\'s install folder, or any where the build bundled none, is read from the app\'s files as ' +
    '`session.registerPreloadScript` reads one. With ' +
    '`webSecurity: false` the window\'s page reads other sites\' answers, as in Electron: its `fetch`, and its asynchronous `XMLHttpRequest`, send a ' +
    'request to another origin through the shim\'s `http` or `https`, which needs the network permission of the host and carries the cookies of the ' +
    'window\'s session, never the person\'s, through its `webRequest` hooks. A request body is read whole before it leaves, and `cache`, `integrity` ' +
    'and `keepalive` are not applied. The tab\'s page is also main\'s, so main\'s `fetch` goes the same way. In the tab\'s page, an `<iframe>` of another site whose origin `web.embed` covers, '  +
    'or with a `srcdoc` loading scripts of covered sites alone, is not displayed and a `<webview>` of it stands beside it, with its class, style, title and size; the frame hears `load`, ' +
    'and its windows go to `setWindowOpenHandler`. No message passes between the two (`contentWindow.postMessage` does not reach the shown page), the app\'s CSS for `iframe` does not ' +
    'apply to the element, and a frame in a later window, or one `sandbox` gives no script, is left blocked.' + SYSTEM, 'the tab, then windows painted in it or of the system', { level: 'partial', limit: 'The first window is the tab: its size, frame and most other options are ignored, and a window cannot leave the tab except as a browser window the person allows.', fix: 'core' })
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('BrowserWindow')('different', 'getAllWindows getFocusedWindow fromWebContents fromId', 'Answer among the windows the app constructed: the tab ' +
    'first, then the later ones.', 'answers among the tab and its later windows'),
  ...each('BrowserWindow')('works', 'id webContents getTitle setTitle', 'The first window\'s title is the document\'s own, which the tab shows; a later ' +
    'window\'s title bar shows its page\'s title, or the one set.', ''),
  ...each('BrowserWindow')('different', LISTEN, 'On the first window, which is the tab: `ready-to-show`, `show` and `hide` (the tab coming into sight and leaving it), `focus`, `blur`, ' +
    '`resize`, `resized`, `maximize`, `unmaximize`, `move`, `moved`, the full screen events, `page-title-updated`, `close` and `closed` fire. `close` ' +
    'comes from the app closing its window or quitting, and from the page being reloaded or left, never from the person closing the tab, the ' +
    'window or the browser, which run no script of the page. `resize` comes as the browser tells the page, `move` is read every 250 ms while ' +
    'somebody listens. A later window is painted, and fires these for what the app and the person do to it, with `minimize`, `restore`, ' +
    '`will-resize`, `will-move` (cancelable, for a drag) and `always-on-top-changed`; the first window never fires those. The first window\'s `blur` ' +
    'fires as a painted one takes the focus, and its `focus` as it has it back.', 'closing the tab or browser fires no close', { events: ['ready-to-show', 'show', 'hide', 'focus', 'blur', 'resize', 'resized', 'maximize',
    'unmaximize', 'move', 'moved', 'enter-full-screen', 'leave-full-screen', 'enter-html-full-screen', 'leave-html-full-screen',
    'page-title-updated', 'close', 'closed', 'minimize', 'restore', 'will-resize', 'will-move', 'always-on-top-changed'], level: 'partial', limit: 'Closing the tab or the browser fires no `close`, and the first window, which is the tab, never fires `minimize`, `restore`, `will-resize`, `will-move` or `always-on-top-changed`.', fix: 'core' }),
  ...each('BrowserWindow')('different', 'isVisible isFocused isMaximized isFullScreen', 'A later window answers for itself, as painted. The first reads the tab: `isVisible` is whether the tab is in the foreground (and `false` ' +
    'for a window created with `show: false` until `show()`), `isFocused` whether the document has the focus and no painted window does, ' +
    '`isMaximized` whether the browser window fills the screen, `isFullScreen` whether the document shows an element full screen, and ' +
    '`isMinimized` `false`, because a page cannot tell a minimized window from a hidden tab.', 'reads the tab, or the painted window'),
  ...each('BrowserWindow')('different', 'isMinimized', 'A later window answers for itself, as painted. The first reads the tab: `isVisible` is whether the tab is in the foreground (and `false` ' +
    'for a window created with `show: false` until `show()`), `isFocused` whether the document has the focus and no painted window does, ' +
    '`isMaximized` whether the browser window fills the screen, `isFullScreen` whether the document shows an element full screen, and ' +
    '`isMinimized` `false`, because a page cannot tell a minimized window from a hidden tab.', 'reads the tab, or the painted window', { level: 'partial', limit: 'The first window, which is the tab, always answers `false`.', fix: 'core' }),
  ...each('BrowserWindow')('different', 'getBounds getContentBounds getSize getContentSize', 'The first window answers the page\'s ' +
    'inner size at the browser window\'s place on the screen; a later one its own bounds, the title bar outside them as a window manager\'s is, ' +
    'at the tab\'s place plus its place in the tab. A window that would not fit the tab is fitted to it while shown; one placed wholly off ' +
    'the screen stays there.', 'the page\'s inner size'),
  ...each('BrowserWindow')('different', 'getPosition', 'The first window answers the page\'s ' +
    'inner size at the browser window\'s place on the screen; a later one its own bounds, the title bar outside them as a window manager\'s is, ' +
    'at the tab\'s place plus its place in the tab. A window that would not fit the tab is fitted to it while shown; one placed wholly off ' +
    'the screen stays there.', 'the browser window\'s place on the screen'),
  ...each('BrowserWindow')('different', 'show', 'A later window is painted and takes the focus, and `show` fires. The tab is on screen ' +
    'already: a first window created with `show: false` turns visible and emits `show`.', 'paints a later window; the tab is on screen'),
  ...each('BrowserWindow')('different', 'focus', 'A later window comes to the front with the keyboard. The first window\'s page is focused as ' +
    'far as a browser lets a page take focus.', 'focuses the window as far as a browser lets it', { level: 'partial', limit: 'The first window cannot bring its tab or the browser to the front.', fix: 'core' }),
  ...each('BrowserWindow')('different', 'setBackgroundColor', 'Paints a later window\'s body, and the first window\'s page until it runs.', 'paints behind the page', { level: 'partial', limit: 'On the first window the colour holds only until the page\'s own script runs.', fix: 'can' }),
  ...each('BrowserWindow')('different', 'send getURL', 'Forwarded ' +
    'to the window\'s `webContents`, whose rows say what each does.', 'as the same member of webContents'),
  ...each('BrowserWindow')('different', 'loadURL loadFile', 'Forwarded ' +
    'to the window\'s `webContents`, whose rows say what each does.', 'as the same member of webContents', { level: 'partial', limit: 'Only a page the build lists, `about:blank`, a `data:` page or an allowed other site can load, and the tab\'s own page cannot be replaced.', fix: 'core' }),
  ...each('BrowserWindow')('different', 'reload reloadIgnoringCache', 'Forwarded ' +
    'to the window\'s `webContents`, whose rows say what each does.', 'as the same member of webContents', { level: 'partial', limit: 'Reloading the tab\'s own page starts the whole app over, main included.', fix: 'core' }),
  ...each('BrowserWindow')('different', 'openDevTools toggleDevTools', 'Forwarded ' +
    'to the window\'s `webContents`, whose rows say what each does.', 'as the same member of webContents', { level: 'partial', limit: 'DevTools open only during a click or key press, cannot be closed by the app, and the options are ignored.', fix: 'core' }),
  ...each('BrowserWindow')('different', 'closeDevTools isDevToolsOpened', 'Forwarded ' +
    'to the window\'s `webContents`, whose rows say what each does.', 'as the same member of webContents', { level: 'partial', limit: 'Does nothing or always answers `false`: a page cannot see or close DevTools.', fix: 'core' }),
  ...each('BrowserWindow')('different', 'close destroy', '`close` fires (not from `destroy`) and a listener may prevent it, then the page\'s `beforeunload` runs, and a page that refuses keeps the ' +
    'window unless `will-prevent-unload` calls `preventDefault()` (a page of another site is not asked); then the window goes, ' +
    '`closed` fires, `isDestroyed()` answers `true` and `getAllWindows` leaves it out; the page\'s `window.close()` does the same. A later window\'s children close first. The first ' +
    'window is the tab, which stays: closing it blanks its page, whose scripts go on running unheard by main, and the other windows stay, the ' +
    'highest taking the focus. Its children close at `close` and stay at `destroy`, as in Electron on Linux. A window the app gave no size or place ' +
    'then fills the tab as a maximised one does, where it was not on screen yet or the closed one had no frame (a splash screen), and so does ' +
    'one opened while no other is. With no window left the tab says the app closed its window, and the app gets `window-all-closed`, or quits ' +
    'where nothing listens for it.',
    'the tab stays when the first window closes'),
  ...each('BrowserWindow')('works', 'isDestroyed', '', ''),
  ...each('BrowserWindow')('different', 'contentView getContentView', `A \`WebContentsView\` whose \`webContents\` is the window's, at the window's ` +
    `content size, which holds the window's views. ${VIEW_SHOWN}`, 'holds views, drawn in the window'),
  ...each('BrowserWindow')('different', 'setContentView', 'Takes the views of the old content view off the window and draws the new one\'s over ' +
    'its page; a view with a page given as the content fills the window, over the window\'s own page.', 'draws over the window\'s page'),
  ...each('BrowserWindow')('different', 'setMenu removeMenu setMenuBarVisibility isMenuBarVisible setAutoHideMenuBar isMenuBarAutoHide ' +
    'menuBarVisible autoHideMenuBar', 'The menu bar of a window lies over the page when asked for, as `Menu`\'s row says, for a menu the ' +
    'app set: `setMenu` gives the window one of its own, `removeMenu` takes it away, and `autoHideMenuBar` leaves it to Alt and F10. A ' +
    'frameless window, or one with a `titleBarStyle`, has none. `isMenuBarVisible` and `isMenuBarAutoHide` answer what Electron answers for ' +
    'what was asked, not whether the bar is on screen now. A later window has its own bar in the same way, over the top of its page while it has ' +
    'the focus, and its menus open where it stands.', 'a menu bar over the page'),
  ...each('BrowserWindow')('different', 'hide showInactive blur center maximize unmaximize minimize restore moveTop moveAbove flashFrame', `${PAINTED} A minimised window is a strip at the bottom of the tab, a maximised one fills the tab, and \`moveAbove\` raises to the top.`, 'a later window only', { level: 'partial', limit: 'Does nothing on the first window, which is the tab: a page cannot size, move, stack, hide or decorate it.', fix: 'core' }),
  ...each('BrowserWindow')('different', 'setSize setContentSize setBounds setContentBounds setPosition setMinimumSize setMaximumSize setResizable setMovable setMinimizable setMaximizable setFullScreenable setClosable setFocusable setEnabled setAlwaysOnTop setAspectRatio setOpacity setHasShadow setParentWindow', `${PAINTED} \`setIgnoreMouseEvents\` passes the pointer through, and its ` +
    '`forward` option is not read.', 'a later window only', { level: 'partial', limit: 'Does nothing on the first window, which is the tab: a page cannot size, move, stack, hide or decorate it.', fix: 'core' }),
  ...each('BrowserWindow')('different', 'setIgnoreMouseEvents', `${PAINTED} \`setIgnoreMouseEvents\` passes the pointer through, and its ` +
    '`forward` option is not read.', 'a later window only', { level: 'partial', limit: 'Does nothing on the first window, and the `forward` option is ignored.', fix: 'can' }),
  ...each('BrowserWindow')('different', 'isAlwaysOnTop isModal isResizable isMovable isMinimizable isMaximizable isFullScreenable isClosable isFocusable isEnabled hasShadow getMinimumSize getMaximumSize getOpacity getParentWindow', 'Answer for a painted window ' +
    'what it was made with or told. The first window answers as a plain tab does: `false` for `isAlwaysOnTop`, `isModal` and `hasShadow`, ' +
    '`true` for the others, `[0, 0]` for the sizes, `1` for the opacity, no parent, and the later windows made its children.', 'the tab answers as a plain window', { level: 'partial', limit: 'The first window, which is the tab, answers a fixed value whatever the app set.', fix: 'core' }),
  ...each('BrowserWindow')('different', 'getChildWindows', 'Answer for a painted window ' +
    'what it was made with or told. The first window answers as a plain tab does: `false` for `isAlwaysOnTop`, `isModal` and `hasShadow`, ' +
    '`true` for the others, `[0, 0]` for the sizes, `1` for the opacity, no parent, and the later windows made its children.', 'the tab answers as a plain window'),
  ...each('BrowserWindow')('inert', 'setSkipTaskbar setOverlayIcon setContentProtection setSheetOffset setRepresentedFilename setDocumentEdited setVibrancy setBackgroundMaterial setTouchBar', `Do nothing: ${NO_WINDOW}, and a painted window has no taskbar, dock or desktop of its own. Its icon is its option\'s or its page\'s.` + ' Electron does no more on Linux, the platform reported here.', 'does nothing', { ...ELSEWHERE }),
  ...each('BrowserWindow')('inert', 'setIcon setVisibleOnAllWorkspaces setTitleBarOverlay', `Do nothing: ${NO_WINDOW}, and a painted window has no taskbar, dock or desktop of its own. Its icon is its option\'s or its page\'s.`, 'does nothing', { limit: 'Does nothing: the browser owns the window\'s icon, its workspaces and its title bar.', fix: 'core' }),
  ...each('BrowserWindow')('different', 'setProgressBar', 'The first window shows the progress on the tab and on the browser\'s taskbar icon: ' +
    'below 0 removes it, above 1 and the `indeterminate` mode show work of unknown length, `none` removes it, and `error` and `paused` look as ' +
    '`normal`. A later window\'s does nothing, as does a browser that offers no progress.', 'the first window\'s, on the tab', { level: 'partial', limit: 'Only the first window shows progress, and only where the browser offers it: a later window shows none, and `error` and `paused` look like `normal`.', fix: 'core' }),
  ...each('BrowserWindow')('inert', 'isDocumentEdited isContentProtected isTabletMode setThumbarButtons', 'Answer `false`, as a plain window does on Linux.', 'always false', { returns: false, ...ELSEWHERE }),
  ...each('BrowserWindow')('inert', 'isVisibleOnAllWorkspaces', 'Answer `false`, as a plain window does on Linux.', 'always false', { returns: false, limit: 'Always answers `false`, even after the app asked for all workspaces.', fix: 'core' }),
  ...each('BrowserWindow')('different', 'getNormalBounds', 'Answers the bounds a window had before it was maximised or full screen.',
    'the bounds before filling the screen or the tab'),
  ...each('BrowserWindow')('different', 'setFullScreen setKiosk', 'The first window shows its ' +
    'page full screen, or leaves it: at once just after a click or a key, and else at the next one, because the browser allows it only then; ' +
    'the person can leave it at any time, and a kiosk does not hold them. A later window fills the tab with no title bar. `isKiosk` and ' +
    '`isSimpleFullScreen` answer what was set.', 'full screen of the page, or a later window filling the tab', { level: 'partial', limit: 'The first window goes full screen only at a click or a key press, and a kiosk does not hold the person, who can always leave.', fix: 'rule' }),
  ...each('BrowserWindow')('different', 'setSimpleFullScreen isSimpleFullScreen isKiosk', 'The first window shows its ' +
    'page full screen, or leaves it: at once just after a click or a key, and else at the next one, because the browser allows it only then; ' +
    'the person can leave it at any time, and a kiosk does not hold them. A later window fills the tab with no title bar. `isKiosk` and ' +
    '`isSimpleFullScreen` answer what was set.', 'full screen of the page, or a later window filling the tab'),
  ...each('BrowserWindow')('works', 'getBrowserView', '', ''),
  ...each('BrowserWindow')('works', 'getBrowserViews', '', ''),
  ...each('BrowserWindow')('different', 'addBrowserView removeBrowserView setBrowserView setTopBrowserView', 'Add and remove a `BrowserView` in the window\'s `contentView`: drawn over the window\'s page, in the tab or in ' +
    'a later window while it is painted, and unseen in a hidden one.', 'drawn in the tab'),
  ...of('BrowserWindow')('works', 'fromBrowserView', '', ''),
  ...each('BrowserWindow')('different', 'getBackgroundColor', 'Answers the colour the window was given, in Electron\'s `#RRGGBB` for a hex one, else as given; `#FFFFFF` ' +
    'with none.', 'the colour it was given'),
  ...each('BrowserWindow')('different', 'isNormal', 'True unless the window reads as maximized, minimized or full screen, which a page reads from its own ' +
    'sizes.', 'from what a page can tell'),
  ...each('BrowserWindow')('different', 'getMediaSourceId getNativeWindowHandle', 'Answer `window:<id>:0` and four zero bytes: nothing outside the page can take them.', 'placeholders: nothing can use them', { level: 'partial', limit: 'Answers a made-up value: a real window handle would let other programs reach the window.', fix: 'rule' }),
  ...each('BrowserWindow')('works', 'getRepresentedFilename previewFile closeFilePreview showDefinitionForSelection', 'Answer `\'\'` and do nothing, as on Linux.', ''),
  ...each('BrowserWindow')('works', 'focusOnWebView blurWebView', '', ''),
  ...each('BrowserWindow')('different', 'setShape', 'Does nothing: the tab keeps its shape.', 'does nothing', { level: 'partial', limit: 'The shape of a window cannot be changed.', fix: 'core' }),
  ...each('BrowserWindow')('inert', 'setAppDetails setAutoHideCursor setThumbnailClip setThumbnailToolTip setWindowButtonVisibility addTabbedWindow getAccentColor getWindowButtonPosition hookWindowMessage invalidateShadow isHiddenInMissionControl isSnapped isWindowMessageHooked mergeAllWindows moveTabToNewWindow selectNextTab selectPreviousTab setAccentColor setHiddenInMissionControl setWindowButtonPosition showAllTabs toggleTabBar unhookAllWindowMessages unhookWindowMessage', 'Reads `undefined`: Electron has it on macOS or Windows only, and so it reads on Linux.', 'undefined: Windows or macOS only', { ...ELSEWHERE }),
  ...each('BrowserWindow')('different', 'accessibleTitle closable focusable fullScreen fullScreenable kiosk maximizable minimizable movable resizable shadow visibleOnAllWorkspaces', 'Read and write what the ' +
    'window\'s `is...`, `has...`, `get...` and `set...` methods of the same name do: a later window keeps what it is set to, the first, which ' +
    'is the tab, keeps only what a page can do.', 'as the method of the same name', { level: 'partial', limit: 'On the first window, which is the tab, setting it changes only what a page can do, and `accessibleTitle` is not read out.', fix: 'core' }),
  ...each('BrowserWindow')('different', 'documentEdited representedFilename simpleFullScreen title', 'Read and write what the ' +
    'window\'s `is...`, `has...`, `get...` and `set...` methods of the same name do: a later window keeps what it is set to, the first, which ' +
    'is the tab, keeps only what a page can do.', 'as the method of the same name'),
  ...each('BrowserWindow')('inert', 'excludedFromShownWindowsMenu snapped tabbingIdentifier', 'Reads `undefined`: Electron has it on macOS ' +
    'or Windows only.', 'undefined: Windows or macOS only', { ...ELSEWHERE }),
  ...each('BrowserWindow')('different', 'capturePage', 'Does what `webContents.capturePage` of the window\'s page does: the page, without the views and ' +
    'windows drawn over it.', 'the page drawn again from its document', { level: 'partial', limit: 'The picture leaves out views and windows drawn over the page, and what a page cannot draw of itself, such as a frame of another site.', fix: 'core' })
]
