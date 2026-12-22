// The support rows of `BrowserWindow`.

import { LISTEN, each, of, type SupportRow } from '../support-row.ts'
import { VIEW_SHOWN } from './shared.ts'

const NO_WINDOW = 'the browser owns the tab\'s window'
const PAINTED = 'A later window is painted inside the tab, with a title bar (none with `frame: false` or a `titleBarStyle`) the person drags, ' +
  'minimises, maximises and closes with, and edges that resize it. The first window is the tab, which a page cannot size, move, stack, hide or ' +
  'decorate: there this does nothing.'
/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The tab, and the windows painted in it'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'BrowserWindow',
    'The first window constructed is the tab: its size, frame and other options are not applied, but for `show`, `backgroundColor`, ' +
    '`webPreferences.webSecurity`, `session` and `partition`, and `autoHideMenuBar`, `frame` and `titleBarStyle`, which its menu bar reads. A later window is painted inside the tab while it ' +
    'is shown (`show` left out shows it), at its size and place, over its `parent`, with `modal`, `alwaysOnTop` and its other window options; one ' +
    'made with `show: false` and never shown runs laid out and never painted. Its page is a listed one of its own, `about:blank`, a `data:` ' +
    'address of HTML or, under `web.embed`, another site: any other address is refused at its load with an error that names it, and that window ' +
    'is not painted. `webPreferences.session`, or else `partition`, puts the window in that session. With ' +
    '`webSecurity: false` the window\'s page reads other sites\' answers, as in Electron: its `fetch`, and its asynchronous `XMLHttpRequest`, send a ' +
    'request to another origin through the shim\'s `http` or `https`, which needs the network permission of the host and carries the cookies of the ' +
    'window\'s session, never the person\'s, through its `webRequest` hooks. A request body is read whole before it leaves, and `cache`, `integrity` ' +
    'and `keepalive` are not applied. The tab\'s page is also main\'s, so main\'s `fetch` goes the same way.',
    'the first window is the tab, a later one is painted in it')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('BrowserWindow')('different', 'getAllWindows getFocusedWindow fromWebContents fromId', 'Answer among the windows the app constructed: the tab ' +
    'first, then the later ones.', 'answers among the tab and its later windows'),
  ...each('BrowserWindow')('works', 'id webContents getTitle setTitle', 'The first window\'s title is the document\'s own, which the tab shows; a later ' +
    'window\'s title bar shows its page\'s title, or the one set.', ''),
  ...each('BrowserWindow')('partial', LISTEN,
    'A later window fires `ready-to-show`, `show`, `hide`, `focus`, `blur`, `minimize`, `restore`, `maximize`, `unmaximize`, `resize`, `resized`, ' +
    '`move`, `moved`, `will-resize` and `will-move` (cancelable, for a drag), `enter-full-screen`, `leave-full-screen`, `always-on-top-changed`, ' +
    '`page-title-updated`, `close` and `closed`. On the first window only `ready-to-show` and `show` fire: a listener for any other event is ' +
    `kept and never called there, because ${NO_WINDOW} and does not tell the page.`,
    'the first window fires only ready-to-show and show', { events: ['ready-to-show', 'show'] }),
  ...each('BrowserWindow')('different', 'isVisible isFocused isMaximized isFullScreen isMinimized',
    'A later window answers for itself, as painted. The first reads the tab: `isVisible` is whether the tab is in the foreground (and `false` ' +
    'for a window created with `show: false` until `show()`), `isFocused` whether the document has the focus and no painted window does, ' +
    '`isMaximized` whether the browser window fills the screen, `isFullScreen` whether the document shows an element full screen, and ' +
    '`isMinimized` `false`, because a page cannot tell a minimized window from a hidden tab.', 'reads the tab, or the painted window'),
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
    'far as a browser lets a page take focus.', 'focuses the window as far as a browser lets it'),
  ...each('BrowserWindow')('different', 'setBackgroundColor', 'Paints a later window\'s body, and the first window\'s page until it runs.',
    'paints behind the page'),
  ...each('BrowserWindow')('different', 'send loadURL loadFile getURL reload reloadIgnoringCache openDevTools closeDevTools toggleDevTools isDevToolsOpened', 'Forwarded ' +
    'to the window\'s `webContents`, whose rows say what each does.', 'as the same member of webContents'),
  ...each('BrowserWindow')('different', 'close destroy', 'A later window closes: `close` fires (not from `destroy`) and a listener may prevent ' +
    'it, then its children close, its page goes, `closed` fires, `isDestroyed()` answers `true` and `getAllWindows` leaves it out. Its page\'s ' +
    '`window.close()` does the same. The first window is the tab, which a page cannot close: these do nothing there, and `close` and `closed` ' +
    'never fire.', 'the first window cannot close'),
  ...each('BrowserWindow')('works', 'isDestroyed', '', ''),
  ...each('BrowserWindow')('different', 'contentView getContentView', `A \`WebContentsView\` whose \`webContents\` is the window's, at the window's ` +
    `content size, which holds the window's views. ${VIEW_SHOWN}`, 'holds views, drawn in the window'),
  ...each('BrowserWindow')('different', 'setContentView', 'Takes the views of the old content view off the window and draws the new one\'s over ' +
    'its page; a view with a page given as the content fills the window, over the window\'s own page.', 'draws over the window\'s page'),
  ...each('BrowserWindow')('different', 'setMenu removeMenu setMenuBarVisibility isMenuBarVisible setAutoHideMenuBar isMenuBarAutoHide ' +
    'menuBarVisible autoHideMenuBar', 'The menu bar of the first window is drawn in the page, as `Menu`\'s row says, for a menu the app set: ' +
    '`setMenu` gives the window one of its own, `removeMenu` takes it away, and `autoHideMenuBar` shows it over the page on Alt. A frameless ' +
    'window, or one with a `titleBarStyle`, has none. A later window keeps what it is told and draws no bar.', 'a menu bar drawn in the page'),
  ...each('BrowserWindow')('different', 'hide showInactive blur center maximize unmaximize minimize restore moveTop moveAbove flashFrame',
    `${PAINTED} A minimised window is a strip at the bottom of the tab, a maximised one fills the tab, and \`moveAbove\` raises to the top.`,
    'a later window only'),
  ...each('BrowserWindow')('different', 'setSize setContentSize setBounds setContentBounds setPosition setMinimumSize setMaximumSize ' +
    'setResizable setMovable setMinimizable setMaximizable setFullScreenable setClosable setFocusable setEnabled setAlwaysOnTop setAspectRatio ' +
    'setOpacity setHasShadow setIgnoreMouseEvents setParentWindow', `${PAINTED} \`setIgnoreMouseEvents\` passes the pointer through, and its ` +
    '`forward` option is not read.', 'a later window only'),
  ...each('BrowserWindow')('different', 'isAlwaysOnTop isModal isResizable isMovable isMinimizable isMaximizable isFullScreenable isClosable ' +
    'isFocusable isEnabled hasShadow getMinimumSize getMaximumSize getOpacity getParentWindow getChildWindows', 'Answer for a painted window ' +
    'what it was made with or told. The first window answers as a plain tab does: `false` for `isAlwaysOnTop`, `isModal` and `hasShadow`, ' +
    '`true` for the others, `[0, 0]` for the sizes, `1` for the opacity, no parent, and the later windows made its children.',
    'the tab answers as a plain window'),
  ...each('BrowserWindow')('inert',
    'setSkipTaskbar setIcon setOverlayIcon setProgressBar setContentProtection setVisibleOnAllWorkspaces setSheetOffset ' +
    'setRepresentedFilename setDocumentEdited setVibrancy setBackgroundMaterial setTitleBarOverlay setWindowButtonVisibility setTouchBar ' +
    'setAppDetails setThumbnailClip setThumbnailToolTip setAutoHideCursor',
    `Do nothing: ${NO_WINDOW}, and a painted window has no taskbar, dock or desktop of its own. Its icon is its option\'s or its page\'s.`,
    'does nothing'),
  ...each('BrowserWindow')('inert', 'isDocumentEdited isVisibleOnAllWorkspaces isContentProtected isTabletMode setThumbarButtons',
    'Answer `false`, as a plain window does on Linux.', 'always false', { returns: false }),
  ...each('BrowserWindow')('different', 'getNormalBounds', 'Answers the bounds a window had before it was maximised or full screen.',
    'the bounds before filling the screen or the tab'),
  ...each('BrowserWindow')('different', 'setFullScreen setSimpleFullScreen setKiosk isSimpleFullScreen isKiosk', 'The first window shows its ' +
    'page full screen, or leaves it: at once just after a click or a key, and else at the next one, because the browser allows it only then; ' +
    'the person can leave it at any time, and a kiosk does not hold them. A later window fills the tab with no title bar. `isKiosk` and ' +
    '`isSimpleFullScreen` answer what was set.', 'full screen of the page, or a later window filling the tab'),
  ...each('BrowserWindow')('inert', 'getBrowserView', 'Answers `null`.', 'always null', { returns: null }),
  ...each('BrowserWindow')('inert', 'getBrowserViews', 'Answers an empty list.', 'always empty', { returns: [] })
]
