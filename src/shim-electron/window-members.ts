// The members of a window that no part builds: the ones Linux has and Electron does there (the facts case
// `exports-names.cjs`), and the ones only macOS or Windows has, which read `undefined`.

/** What a window has on macOS or Windows and not on Linux. */
export const WINDOW_ABSENT = [
  'addTabbedWindow', 'getAccentColor', 'getWindowButtonPosition', 'hookWindowMessage', 'invalidateShadow', 'isHiddenInMissionControl',
  'isSnapped', 'isWindowMessageHooked', 'mergeAllWindows', 'moveTabToNewWindow', 'selectNextTab', 'selectPreviousTab', 'setAccentColor',
  'setHiddenInMissionControl', 'setWindowButtonPosition', 'showAllTabs', 'toggleTabBar', 'unhookAllWindowMessages', 'unhookWindowMessage'
] as const

interface WindowShape {
  readonly id: number
  readonly webContents: { focus (): void, capturePage (area?: unknown, options?: unknown): Promise<unknown> }
  isMaximized (): boolean
  isMinimized (): boolean
  isFullScreen (): boolean
  setBackgroundColor (color: string): void
}

export interface WindowMemberDeps {
  readonly BrowserWindow: { readonly prototype: object }
  /** The realm of a window's page. */
  readonly realmOf: (contents: unknown) => { document?: { activeElement?: unknown } } | undefined
  /** Four zero bytes as the runtime's `Buffer`: a tab has no window handle for another program to take. */
  readonly bytes: (data: Uint8Array) => unknown
}

/** `#abc` and `#aabbcc` as Electron answers a colour, `#AABBCC`; anything else as it was given. */
function asColor (color: string): string {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color)
  if (short !== null) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toUpperCase()
  return /^#[0-9a-f]{6}$/i.test(color) ? color.toUpperCase() : color
}

export function addWindowMembers ({ BrowserWindow, realmOf, bytes }: WindowMemberDeps): void {
  const prototype = BrowserWindow.prototype as Record<string, any>
  const colors = new WeakMap<object, string>()
  const paint = prototype.setBackgroundColor as ((this: WindowShape, color: string) => void) | undefined

  Object.assign(prototype, {
    setBackgroundColor (this: WindowShape, color: string) {
      colors.set(this, String(color))
      paint?.call(this, color)
    },
    getBackgroundColor (this: WindowShape) { return asColor(colors.get(this) ?? '#FFFFFF') },
    isNormal (this: WindowShape) { return !this.isMaximized() && !this.isMinimized() && !this.isFullScreen() },
    getMediaSourceId (this: WindowShape) { return `window:${String(this.id)}:0` },
    getNativeWindowHandle () { return bytes(new Uint8Array(4)) },
    capturePage (this: WindowShape, area?: unknown, options?: unknown) { return this.webContents.capturePage(area, options) },
    getRepresentedFilename () { return '' },
    focusOnWebView (this: WindowShape) { this.webContents.focus() },
    blurWebView (this: WindowShape) {
      (realmOf(this.webContents)?.document?.activeElement as { blur?: () => void } | null | undefined)?.blur?.()
    },
    // Linux has these names and they do nothing there: Quick Look, the dictionary and a window of another shape.
    previewFile () {},
    closeFilePreview () {},
    showDefinitionForSelection () {},
    setShape () {}
  })
  for (const name of WINDOW_ABSENT) prototype[name] = undefined
}
