// What a `role` gives an item and what a click on it does: Electron's labels and accelerators on Linux (the `menus`
// case of the recorded facts), and the public members a role calls.

import type { MenuItemOptions, MenuItemType } from './menu.js'

export interface Role {
  readonly label: string
  readonly accelerator?: string
  readonly type?: MenuItemType
  readonly submenu?: () => MenuItemOptions[]
}

const item = (role: string): MenuItemOptions => ({ role })
const separator: MenuItemOptions = { type: 'separator' }

const EDIT = (): MenuItemOptions[] => [item('undo'), item('redo'), separator, item('cut'), item('copy'), item('paste'), item('delete'), separator, item('selectAll')]
const VIEW = (): MenuItemOptions[] => [item('reload'), item('forceReload'), item('toggleDevTools'), separator, item('resetZoom'), item('zoomIn'),
  item('zoomOut'), separator, item('togglefullscreen')]

/** By role in lower case, which is how an item answers `role`. `appmenu` is labelled with the app's name. */
export const ROLES: Readonly<Record<string, Role>> = {
  undo: { label: 'Undo', accelerator: 'CommandOrControl+Z' },
  redo: { label: 'Redo', accelerator: 'Shift+CommandOrControl+Z' },
  cut: { label: 'Cut', accelerator: 'CommandOrControl+X' },
  copy: { label: 'Copy', accelerator: 'CommandOrControl+C' },
  paste: { label: 'Paste', accelerator: 'CommandOrControl+V' },
  pasteandmatchstyle: { label: 'Paste and Match Style', accelerator: 'Shift+CommandOrControl+V' },
  delete: { label: 'Delete' },
  selectall: { label: 'Select All', accelerator: 'CommandOrControl+A' },
  reload: { label: 'Reload', accelerator: 'CmdOrCtrl+R' },
  forcereload: { label: 'Force Reload', accelerator: 'Shift+CmdOrCtrl+R' },
  toggledevtools: { label: 'Toggle Developer Tools', accelerator: 'Ctrl+Shift+I' },
  resetzoom: { label: 'Actual Size', accelerator: 'CommandOrControl+0' },
  zoomin: { label: 'Zoom In', accelerator: 'CommandOrControl+Plus' },
  zoomout: { label: 'Zoom Out', accelerator: 'CommandOrControl+-' },
  togglefullscreen: { label: 'Toggle Full Screen', accelerator: 'F11' },
  minimize: { label: 'Minimize', accelerator: 'CommandOrControl+M' },
  close: { label: 'Close', accelerator: 'CommandOrControl+W' },
  quit: { label: 'Quit', accelerator: 'CommandOrControl+Q' },
  about: { label: 'About' },
  togglespellchecker: { label: 'Check Spelling While Typing', type: 'checkbox' },
  zoom: { label: 'Zoom' },
  front: { label: 'Bring All to Front' },
  hide: { label: 'Hide', accelerator: 'Command+H' },
  hideothers: { label: 'Hide Others', accelerator: 'Command+Alt+H' },
  unhide: { label: 'Show All' },
  services: { label: 'Services' },
  help: { label: 'Help' },
  window: { label: 'Window' },
  recentdocuments: { label: 'Open Recent' },
  sharemenu: { label: 'Share', submenu: () => [] },
  filemenu: { label: 'File', submenu: () => [item('quit')] },
  editmenu: { label: 'Edit', submenu: EDIT },
  viewmenu: { label: 'View', submenu: VIEW },
  windowmenu: { label: 'Window', submenu: () => [item('minimize'), item('zoom'), item('close')] },
  appmenu: {
    label: '',
    submenu: () => [item('about'), separator, item('services'), separator, item('hide'), item('hideOthers'), item('unhide'), separator, item('quit')]
  }
}

/** The menu Electron has before an app sets one. */
export const DEFAULT_TEMPLATE: readonly MenuItemOptions[] = [{ role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]

/**
 * The roles the browser does itself from the key: the edit keys in the field that has the focus, and its own zoom
 * and developer tools. An accelerator of theirs is left to it.
 */
export const NATIVE_KEYS: ReadonlySet<string> = new Set(['undo', 'redo', 'cut', 'copy', 'paste', 'pasteandmatchstyle', 'delete', 'selectall', 'resetzoom',
  'zoomin', 'zoomout', 'toggledevtools'])

/** What a role calls, each on a public member of the focused window, its `webContents` or `app`. */
export interface RoleTargets {
  readonly window: unknown
  readonly contents: unknown
  readonly app: unknown
  /** Takes the document of the window full screen, or back. */
  toggleFullScreen (): void
}

const EDIT_MEMBERS: Readonly<Record<string, string>> = {
  undo: 'undo', redo: 'redo', cut: 'cut', copy: 'copy', paste: 'paste', pasteandmatchstyle: 'pasteAndMatchStyle', delete: 'delete', selectall: 'selectAll'
}

const has = (target: unknown, member: string): boolean => typeof (target as Record<string, unknown> | undefined)?.[member] === 'function'

function call (target: unknown, member: string, ...args: unknown[]): void {
  if (has(target, member)) (target as Record<string, (...given: unknown[]) => unknown>)[member]?.(...args)
}

function zoom (contents: unknown, step: number): void {
  const level = step === 0 || !has(contents, 'getZoomLevel') ? 0 : (contents as { getZoomLevel: () => number }).getZoomLevel()
  call(contents, 'setZoomLevel', level + step)
}

const ACTIONS: Readonly<Record<string, (targets: RoleTargets) => void>> = {
  ...Object.fromEntries(Object.entries(EDIT_MEMBERS).map(([role, member]) => [role, ({ contents }: RoleTargets) => { call(contents, member) }])),
  reload: ({ contents }) => { call(contents, 'reload') },
  forcereload: ({ contents }) => { call(contents, has(contents, 'reloadIgnoringCache') ? 'reloadIgnoringCache' : 'reload') },
  toggledevtools: ({ contents }) => { call(contents, 'toggleDevTools') },
  resetzoom: ({ contents }) => { zoom(contents, 0) },
  zoomin: ({ contents }) => { zoom(contents, 0.5) },
  zoomout: ({ contents }) => { zoom(contents, -0.5) },
  togglefullscreen: (targets) => { targets.toggleFullScreen() },
  minimize: ({ window }) => { call(window, 'minimize') },
  close: ({ window }) => { call(window, 'close') },
  quit: ({ app }) => { call(app, 'quit') },
  about: ({ app }) => { call(app, 'showAboutPanel') }
}

/** `true` where the role has an action of its own, which then runs in place of the item's `click`, as in Electron. */
export function hasAction (role: string): boolean { return Object.hasOwn(ACTIONS, role) }

export function runRole (role: string, targets: RoleTargets): void { ACTIONS[role]?.(targets) }
