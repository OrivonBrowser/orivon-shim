// `Menu` and `Tray`: the menu bar and the tray icon of a desktop app. An Orivon app runs inside a tab the browser
// already owns, and a page has neither to draw on, so every entry point below throws by name the first time it is
// reached, where an object that silently did nothing would hide the boundary from the developer porting the app.

import { refuse } from './errors.js'

function desktopShellRefusal (api: string): never {
  throw refuse(api, 'desktop-shell',
    `${api} is the desktop-shell surface, out of scope for an Orivon app by design ` +
    "(compatibility-matrix.md Table 2). An Orivon app runs inside the browser's own tab; it " +
    'does not open its own OS window, menu or tray icon.')
}

export class Menu {
  constructor () { desktopShellRefusal('Menu') }
  static buildFromTemplate (_template?: readonly unknown[]): never { desktopShellRefusal('Menu.buildFromTemplate') }
  static setApplicationMenu (_menu?: Menu | null): never { desktopShellRefusal('Menu.setApplicationMenu') }
  static getApplicationMenu (): never { desktopShellRefusal('Menu.getApplicationMenu') }
}

export class Tray {
  constructor () { desktopShellRefusal('Tray') }
}
