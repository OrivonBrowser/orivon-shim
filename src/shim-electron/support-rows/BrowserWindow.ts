// The support rows of `BrowserWindow`.

import { LISTEN, each, of, type SupportRow } from '../support-row.ts'
import { VIEW_SHOWN } from './shared.ts'

const NO_WINDOW = 'the browser owns the tab\'s window'
const WINDOW_BOUNDS = 'Answer the page\'s inner size, at the browser window\'s place on the screen. A tab has no frame, so the content bounds and ' +
  'the content size are the same.'
const WINDOW_SHOW = '`show` makes nothing appear, the tab being on screen already; a window created with `show: false` turns visible and ' +
  'emits `show`. `focus` focuses the page as far as a browser lets a page take focus. `setBackgroundColor` paints the page until it runs, as ' +
  'the option does.'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The tab, and the hidden pages beside it'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('partial', 'BrowserWindow',
    'The first window constructed is the tab: its size, frame and other options are not applied, but for `show`, `backgroundColor`, ' +
    '`webPreferences.webSecurity`, `session` and `partition`, and `autoHideMenuBar`, `frame` and `titleBarStyle`, which its menu bar reads. A later window throws an error that names it, unless `orivon.json` lists a page for ' +
    'it: that page runs hidden beside the tab. `webPreferences.session`, or else `partition`, puts the window in that session. With ' +
    '`webSecurity: false` the window\'s page reads other sites\' answers, as in Electron: its `fetch`, and its asynchronous `XMLHttpRequest`, send a ' +
    'request to another origin through the shim\'s `http` or `https`, which needs the network permission of the host and carries the cookies of the ' +
    'window\'s session, never the person\'s, through its `webRequest` hooks. A request body is read whole before it leaves, and `cache`, `integrity` ' +
    'and `keepalive` are not applied. The tab\'s page is also main\'s, so main\'s `fetch` goes the same way.',
    'the first window is the tab, another one throws')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('BrowserWindow')('different', 'getAllWindows getFocusedWindow fromWebContents fromId', 'Answer among the windows the app constructed: the tab ' +
    'first, then any hidden one.', 'answers among the tab and its hidden windows'),
  ...each('BrowserWindow')('works', 'id webContents getTitle setTitle', 'The title is the document\'s own, which the tab shows.', ''),
  ...each('BrowserWindow')('different', LISTEN,
    'On the first window, which is the tab: `ready-to-show`, `show` and `hide` (the tab coming into sight and leaving it), `focus`, `blur`, ' +
    '`resize`, `resized`, `maximize`, `unmaximize`, `move`, `moved`, the full screen events, `page-title-updated`, `close` and `closed` fire. `close` ' +
    'comes from the app closing its window or quitting, and from the page being reloaded or left, never from the person closing the tab, the ' +
    'window or the browser, which run no script of the page. `resize` comes as the browser tells the page, `move` is read every 250 ms while ' +
    'somebody listens, and `minimize`, `restore`, `will-resize`, `will-move` and `always-on-top-changed` never fire. A hidden window has `close` ' +
    'and `closed` only.',
    'closing the tab or browser fires no close', { events: ['ready-to-show', 'show', 'hide', 'focus', 'blur', 'resize', 'resized', 'maximize',
    'unmaximize', 'move', 'moved', 'enter-full-screen', 'leave-full-screen', 'enter-html-full-screen', 'leave-html-full-screen',
    'page-title-updated', 'close', 'closed'] }),
  ...each('BrowserWindow')('different', 'isVisible isFocused isMaximized isFullScreen',
    'Read the tab: `isVisible` is whether the tab is in the foreground (and `false` for a window created with `show: false` until `show()`), ' +
    '`isFocused` whether the document has the focus, `isMaximized` whether the browser window fills the screen, and `isFullScreen` whether the ' +
    'document shows an element full screen.',
    'reads the tab'),
  ...each('BrowserWindow')('different', 'getBounds getContentBounds getSize getContentSize', WINDOW_BOUNDS, 'the page\'s inner size'),
  ...each('BrowserWindow')('different', 'getPosition', WINDOW_BOUNDS, 'the browser window\'s place on the screen'),
  ...each('BrowserWindow')('different', 'show', WINDOW_SHOW, 'the tab is already on screen'),
  ...each('BrowserWindow')('different', 'focus', WINDOW_SHOW, 'focuses the page as far as a browser lets it'),
  ...each('BrowserWindow')('different', 'setBackgroundColor', WINDOW_SHOW, 'paints the page until it runs'),
  ...each('BrowserWindow')('different', 'send loadURL loadFile getURL reload reloadIgnoringCache openDevTools closeDevTools toggleDevTools isDevToolsOpened', 'Forwarded ' +
    'to the window\'s `webContents`, whose rows say what each does.', 'as the same member of webContents'),
  ...each('BrowserWindow')('different', 'close destroy', '`close` fires (not from `destroy`) and a listener may prevent it, then the page\'s `beforeunload` runs, and a page that refuses keeps the ' +
    'window unless `will-prevent-unload` calls `preventDefault()` (a page of another site is not asked); then the window goes, ' +
    '`closed` fires, `isDestroyed()` answers `true` and `getAllWindows` leaves it out; the page\'s `window.close()` does the same. The first ' +
    'window is the tab, which stays: it shows that the app closed its window, and with no other window left the app gets `window-all-closed`, ' +
    'or quits where nothing listens for it.',
    'the tab stays when the first window closes'),
  ...each('BrowserWindow')('works', 'isDestroyed', '', ''),
  ...each('BrowserWindow')('partial', 'contentView getContentView', `A \`WebContentsView\` whose \`webContents\` is the window's, at the window's ` +
    `content size, which holds the window's views. ${VIEW_SHOWN}`, 'holds views; the first window\'s are drawn over the tab'),
  ...each('BrowserWindow')('throws', 'setContentView', 'Throws an error that names it: a window\'s content is its page, the tab\'s or a hidden ' +
    'one, and views are added to its `contentView`.', 'throws: add views to contentView'),
  ...each('BrowserWindow')('different', 'setMenu removeMenu setMenuBarVisibility isMenuBarVisible setAutoHideMenuBar isMenuBarAutoHide ' +
    'menuBarVisible autoHideMenuBar', 'The menu bar of the first window lies over the page when asked for, as `Menu`\'s row says, for a menu the ' +
    'app set: `setMenu` gives the window one of its own, `removeMenu` takes it away, and `autoHideMenuBar` leaves it to Alt and F10. A ' +
    'frameless window, or one with a `titleBarStyle`, has none. `isMenuBarVisible` and `isMenuBarAutoHide` answer what Electron answers for ' +
    'what was asked, not whether the bar is on screen now. A hidden window keeps what it is told and draws nothing.', 'a menu bar over the page'),
  ...each('BrowserWindow')('inert',
    'hide showInactive blur center maximize unmaximize minimize restore moveTop moveAbove flashFrame setSize setContentSize setBounds setContentBounds ' +
    'setPosition setMinimumSize setMaximumSize setResizable setMovable setMinimizable setMaximizable setFullScreenable setClosable setFocusable setEnabled ' +
    'setAlwaysOnTop setSkipTaskbar setIcon setOverlayIcon setProgressBar ' +
    'setAspectRatio setOpacity setHasShadow setIgnoreMouseEvents setContentProtection setVisibleOnAllWorkspaces setSheetOffset ' +
    'setRepresentedFilename setDocumentEdited setParentWindow setVibrancy setBackgroundMaterial setTitleBarOverlay setWindowButtonVisibility setTouchBar ' +
    'setAppDetails setThumbnailClip setThumbnailToolTip setAutoHideCursor',
    `Do nothing: ${NO_WINDOW}, so a page cannot size, move, stack, hide or decorate it.`, 'does nothing: the browser owns the window'),
  ...each('BrowserWindow')('inert', 'isMinimized isAlwaysOnTop isModal ' +
    'isDocumentEdited isVisibleOnAllWorkspaces isContentProtected isTabletMode hasShadow setThumbarButtons',
    'Answer `false`, as a plain tab would. A page cannot tell a minimized window from a hidden tab: `isVisible()` says that.', 'always false', { returns: false }),
  ...each('BrowserWindow')('inert', 'isResizable isMovable isMinimizable isMaximizable isFullScreenable isClosable isFocusable isEnabled', 'Answer ' +
    '`true`: the person can do each to the browser window.', 'always true', { returns: true }),
  ...each('BrowserWindow')('inert', 'getMinimumSize getMaximumSize', 'Answer `[0, 0]`: no limit is set.', 'always [0, 0]', { returns: [0, 0] }),
  ...each('BrowserWindow')('different', 'getNormalBounds', 'Answers the current bounds, or, while the window is maximized or full screen, the ' +
    'ones last read before it was.', 'the bounds last read before filling the screen'),
  ...each('BrowserWindow')('different', 'setFullScreen setSimpleFullScreen setKiosk isSimpleFullScreen isKiosk', 'The tab\'s window shows its page ' +
    'full screen, or leaves it: at once just after a click or a key, and else at the next one, because the browser allows it only then. ' +
    '`isKiosk` and `isSimpleFullScreen` answer what was set. The person can leave full screen at any time, and a kiosk does not hold them. A ' +
    'hidden window does nothing.', 'full screen of the page, after a click or a key'),
  ...each('BrowserWindow')('inert', 'getOpacity', 'Answers `1`.', 'always 1', { returns: 1 }),
  ...each('BrowserWindow')('inert', 'getParentWindow', 'Answers `null`.', 'always null', { returns: null }),
  ...each('BrowserWindow')('works', 'getBrowserView', '', ''),
  ...each('BrowserWindow')('inert', 'getChildWindows', 'Answers an empty list.', 'always empty', { returns: [] }),
  ...each('BrowserWindow')('works', 'getBrowserViews', '', ''),
  ...each('BrowserWindow')('different', 'addBrowserView removeBrowserView setBrowserView setTopBrowserView', 'Add and remove a `BrowserView` in the window\'s `contentView`: drawn where the window is the tab, unseen ' +
    'in a later window.', 'drawn in the first window only'),
  ...of('BrowserWindow')('works', 'fromBrowserView', '', ''),
  ...each('BrowserWindow')('different', 'getBackgroundColor', 'Answers the colour the window was given, in Electron\'s `#RRGGBB` for a hex one, else as given; `#FFFFFF` ' +
    'with none.', 'the colour it was given'),
  ...each('BrowserWindow')('different', 'isNormal', 'True unless the window reads as maximized, minimized or full screen, which a page reads from its own ' +
    'sizes.', 'from what a page can tell'),
  ...each('BrowserWindow')('different', 'getMediaSourceId getNativeWindowHandle', 'Answer `window:<id>:0` and four zero bytes: nothing outside the page can take them.', 'placeholders: nothing can use them'),
  ...each('BrowserWindow')('works', 'getRepresentedFilename previewFile closeFilePreview showDefinitionForSelection', 'Answer `\'\'` and do nothing, as on Linux.', ''),
  ...each('BrowserWindow')('works', 'focusOnWebView blurWebView', '', ''),
  ...each('BrowserWindow')('different', 'setShape', 'Does nothing: the tab keeps its shape.', 'does nothing'),
  ...each('BrowserWindow')('rejects', 'capturePage', 'Rejects with an error that names it: a page cannot take a picture of itself.', 'rejects: no screenshot'),
  ...each('BrowserWindow')('inert', 'addTabbedWindow getAccentColor getWindowButtonPosition hookWindowMessage invalidateShadow isHiddenInMissionControl isSnapped isWindowMessageHooked mergeAllWindows moveTabToNewWindow selectNextTab selectPreviousTab setAccentColor setHiddenInMissionControl setWindowButtonPosition showAllTabs toggleTabBar unhookAllWindowMessages unhookWindowMessage', 'Reads `undefined`: Electron has it on macOS or Windows only, and so it reads on Linux.', '', { level: 'full' })
]
