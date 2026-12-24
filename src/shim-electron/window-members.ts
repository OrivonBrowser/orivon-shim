// The members of a window that no part builds: the ones Linux has and Electron does there (the facts case
// `exports-names.cjs`), and the ones only macOS or Windows has, which read `undefined`.

/** What a window has on macOS or Windows and not on Linux. */
export const WINDOW_ABSENT = [
  'addTabbedWindow', 'getAccentColor', 'getWindowButtonPosition', 'hookWindowMessage', 'invalidateShadow', 'isHiddenInMissionControl',
  'isSnapped', 'isWindowMessageHooked', 'mergeAllWindows', 'moveTabToNewWindow', 'selectNextTab', 'selectPreviousTab', 'setAccentColor',
  'setHiddenInMissionControl', 'setWindowButtonPosition', 'showAllTabs', 'toggleTabBar', 'unhookAllWindowMessages', 'unhookWindowMessage',
  'setAppDetails', 'setAutoHideCursor', 'setThumbnailClip', 'setThumbnailToolTip', 'setWindowButtonVisibility',
  'excludedFromShownWindowsMenu', 'snapped', 'tabbingIdentifier'
] as const

import { setProgressBar, type MarksRealm } from './tab-marks.js'
import { addWindowProperties } from './window-properties.js'

interface WindowShape {
  readonly id: number
  readonly webContents: { focus (): void, capturePage (area?: unknown, options?: unknown): Promise<unknown> }
  isMaximized (): boolean
  isMinimized (): boolean
  isFullScreen (): boolean
  setBackgroundColor (color: string): void
}

export interface WindowMemberDeps {
  readonly BaseWindow: { readonly prototype: object }
  readonly BrowserWindow: { readonly prototype: object }
  /** The realm of a window's page. */
  readonly realmOf: (contents: unknown) => { document?: { activeElement?: unknown } } | undefined
  /** Four zero bytes as the runtime's `Buffer`: a tab has no window handle for another program to take. */
  readonly bytes: (data: Uint8Array) => unknown
  /** The tab's realm, whose browser shows the tab's progress. */
  readonly tabRealm: MarksRealm
}

/** `#abc` and `#aabbcc` as Electron answers a colour, `#AABBCC`; anything else as it was given. */
function asColor (color: string): string {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color)
  if (short !== null) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toUpperCase()
  return /^#[0-9a-f]{6}$/i.test(color) ? color.toUpperCase() : color
}

export function addWindowMembers ({ BaseWindow, BrowserWindow, realmOf, bytes, tabRealm }: WindowMemberDeps): void {
  // What a window with no page has too: `BaseWindow` and `BrowserWindow` are siblings under one class.
  const prototype = BrowserWindow.prototype as Record<string, any>
  const base = Object.getPrototypeOf(prototype) as Record<string, any>
  const colors = new WeakMap<object, string>()
  const paint = base.setBackgroundColor as ((this: WindowShape, color: string) => void) | undefined

  Object.assign(base, {
    setBackgroundColor (this: WindowShape, color: string) {
      colors.set(this, String(color))
      paint?.call(this, color)
    },
    getBackgroundColor (this: WindowShape) { return asColor(colors.get(this) ?? '#FFFFFF') },
    getMediaSourceId (this: WindowShape) { return `window:${String(this.id)}:0` },
    getNativeWindowHandle () { return bytes(new Uint8Array(4)) },
    capturePage (this: WindowShape, area?: unknown, options?: unknown) { return this.webContents.capturePage(area, options) },
    // The first window is the tab; a later one is painted inside it and has no place in a taskbar.
    setProgressBar (this: WindowShape, progress: unknown, options?: { mode?: unknown }) {
      if (this.id === 1) setProgressBar(tabRealm, progress, options)
    },
    getRepresentedFilename () { return '' },
    // Linux has these names and they do nothing there: Quick Look and a window of another shape.
    previewFile () {},
    closeFilePreview () {},
    setShape () {}
  })
  Object.assign(prototype, {
    isNormal (this: WindowShape) { return !this.isMaximized() && !this.isMinimized() && !this.isFullScreen() },
    focusOnWebView (this: WindowShape) { this.webContents.focus() },
    blurWebView (this: WindowShape) {
      (realmOf(this.webContents)?.document?.activeElement as { blur?: () => void } | null | undefined)?.blur?.()
    },
    showDefinitionForSelection () {}
  })
  for (const name of WINDOW_ABSENT) base[name] = undefined
  addWindowProperties(base)
  // Linux keeps no saved state of a window.
  ;(BaseWindow as unknown as { clearPersistedState: (name?: unknown) => void }).clearPersistedState = () => {}
}
