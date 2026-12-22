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
    'The first window constructed is the tab: its size, frame and other options are not applied, but for `show`, `backgroundColor` and ' +
    '`webPreferences.webSecurity`, `session` and `partition`. A later window throws an error that names it, unless `orivon.json` lists a page for ' +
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
  ...each('BrowserWindow')('partial', LISTEN,
    '`ready-to-show` fires once the page has painted, and `show` when a window created with `show: false` is shown. A listener for any other ' +
    `event is kept and never called, because ${NO_WINDOW} and does not tell the page: \`close\`, \`closed\`, \`focus\`, \`blur\`, \`resize\`, \`move\`, ` +
    '`minimize`, `maximize`, `enter-full-screen`, `leave-full-screen`, `enter-html-full-screen` and `leave-html-full-screen` among them.',
    'only ready-to-show and show fire', { events: ['ready-to-show', 'show'] }),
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
  ...each('BrowserWindow')('different', 'send loadURL loadFile getURL reload openDevTools closeDevTools toggleDevTools isDevToolsOpened', 'Forwarded ' +
    'to the window\'s `webContents`, whose rows say what each does.', 'as the same member of webContents'),
  ...each('BrowserWindow')('inert', 'close destroy', 'Do nothing: a page cannot close its tab, and `close` and `closed` never fire.', 'does nothing: ' +
    'a page cannot close its tab'),
  ...each('BrowserWindow')('partial', 'contentView getContentView', `A \`WebContentsView\` whose \`webContents\` is the window's, at the window's ` +
    `content size, which holds the window's views. ${VIEW_SHOWN}`, 'holds views; the first window\'s are drawn over the tab'),
  ...each('BrowserWindow')('throws', 'setContentView', 'Throws an error that names it: a window\'s content is its page, the tab\'s or a hidden ' +
    'one, and views are added to its `contentView`.', 'throws: add views to contentView'),
  ...each('BrowserWindow')('inert',
    'hide showInactive blur center maximize unmaximize minimize restore moveTop moveAbove flashFrame setSize setContentSize setBounds setContentBounds ' +
    'setPosition setMinimumSize setMaximumSize setResizable setMovable setMinimizable setMaximizable setFullScreenable setClosable setFocusable setEnabled ' +
    'setAlwaysOnTop setFullScreen setSimpleFullScreen setKiosk setSkipTaskbar setIcon setOverlayIcon setProgressBar setMenu removeMenu setMenuBarVisibility ' +
    'setAutoHideMenuBar setAspectRatio setOpacity setHasShadow setIgnoreMouseEvents setContentProtection setVisibleOnAllWorkspaces setSheetOffset ' +
    'setRepresentedFilename setDocumentEdited setParentWindow setVibrancy setBackgroundMaterial setTitleBarOverlay setWindowButtonVisibility setTouchBar ' +
    'setAppDetails setThumbnailClip setThumbnailToolTip setAutoHideCursor',
    `Do nothing: ${NO_WINDOW}, so a page cannot size, move, stack, hide or decorate it.`, 'does nothing: the browser owns the window'),
  ...each('BrowserWindow')('inert', 'isDestroyed isMinimized isAlwaysOnTop isKiosk isSimpleFullScreen isModal isMenuBarVisible isMenuBarAutoHide ' +
    'isDocumentEdited isVisibleOnAllWorkspaces isContentProtected isTabletMode hasShadow setThumbarButtons',
    'Answer `false`, as a plain tab would. A page cannot tell a minimized window from a hidden tab: `isVisible()` says that.', 'always false', { returns: false }),
  ...each('BrowserWindow')('inert', 'isResizable isMovable isMinimizable isMaximizable isFullScreenable isClosable isFocusable isEnabled', 'Answer ' +
    '`true`: the person can do each to the browser window.', 'always true', { returns: true }),
  ...each('BrowserWindow')('inert', 'getMinimumSize getMaximumSize', 'Answer `[0, 0]`: no limit is set.', 'always [0, 0]', { returns: [0, 0] }),
  ...each('BrowserWindow')('inert', 'getNormalBounds',
    'Answers an empty rectangle: a page does not know the window\'s size when it is not maximized.', 'always an empty rectangle', { returns: { x: 0,
    y: 0, width: 0, height: 0 } }),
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
