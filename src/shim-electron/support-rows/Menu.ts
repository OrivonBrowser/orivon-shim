// The support rows of `Menu`.

import { ELSEWHERE, LISTEN, each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Menus drawn in the page'

const BAR = 'The application menu an app sets has a bar over the top of the page, which moves nothing in it: the page keeps its size ' +
  'and coordinates. The bar shows for three seconds as the menu is first set, comes back with Alt alone, F10 or the pointer resting at the top ' +
  'edge, and leaves with Escape, a click elsewhere, a chosen item or the pointer leaving it. A later window, painted in the tab or a window of the system, has the bar over the top of its own page while it has the focus. `autoHideMenuBar` leaves it to Alt and F10; full ' +
  'screen to those and the edge. An app that sets no menu has no bar: Electron\'s default menu is answered and never drawn, and none of its ' +
  'keys are taken. A menu walked with the keys takes the focus, and gives it back.'
const KEYS = 'Accelerators of the application menu run for a key the page did not take, and leave a text field its editing keys, as in ' +
  'Electron. A key the browser keeps for itself (Ctrl+W, Ctrl+T, Ctrl+N, Ctrl+Tab among them) never reaches the page, and a role\'s own edit, ' +
  'zoom or developer tools key is left to the browser. A key event a script makes presses nothing.'
const ROLE = 'A `role` has Electron\'s label and accelerator on Linux, and its action: the edit roles, reload, zoom, full screen, minimize, ' +
  'close and quit call the member of that name of the focused window, its `webContents` or `app`, so each does what that member does here.'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'Menu', `${BAR} \`popup\` draws a menu in the page. ${KEYS}`, 'drawn in the page', { level: 'partial', limit: 'The menu lies over the page as a bar that hides, and keys the browser keeps for itself, such as Ctrl+W and Ctrl+T, never reach the app.', fix: 'core' })
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('Menu')('different', 'setApplicationMenu', `${BAR} ${KEYS}`, 'a menu bar over the page', { level: 'partial', limit: 'The menu lies over the page as a bar that hides, and keys the browser keeps for itself, such as Ctrl+W and Ctrl+T, never reach the app.', fix: 'core' }),
  ...of('Menu')('works', 'buildFromTemplate getApplicationMenu', 'Submenus, ids, checkboxes, radio groups, roles, `before`, `after`, the ' +
    'group positions and the separators are as in Electron.', ''),
  ...of('Menu')('inert', 'sendActionToFirstResponder', 'Reads `undefined`, as on Linux: macOS has it.', 'undefined, as on Linux', { ...ELSEWHERE }),
  ...each('Menu')('works', 'items append insert getMenuItemById closePopup', '', ''),
  ...each('Menu')('different', 'popup', 'The menu is drawn in the page, at `x` and `y` of the page of `window`, or of the focused window, or where the pointer last was, at its natural size whatever the zoom, with submenus, ' +
    'the keyboard, and its `callback`. It reaches past the edges of a later window, never past the tab\'s, and `frame`, `window` of a hidden window and `sourceType` are ' +
    'not read. ' + ROLE, 'drawn in the page', { level: 'partial', limit: 'The menu cannot reach past the tab, and `frame`, `sourceType` and a hidden window are ignored.', fix: 'core' }),
  ...each('Menu')('different', LISTEN, '`menu-will-show` and `menu-will-close` fire for the menus drawn here: by `popup` and from the bar.',
    'fire for the menus drawn in the page')
]
