// The properties of a window, as Electron defines them in `lib/browser/api/base-window.ts`: each reads and writes
// through the window's own methods. The ones Linux has not (`excludedFromShownWindowsMenu`, `snapped`,
// `tabbingIdentifier`) are left unset, and read `undefined`.

/** Property, getter, setter. */
const PAIRS: ReadonlyArray<readonly [string, string, string]> = [
  ['autoHideMenuBar', 'isMenuBarAutoHide', 'setAutoHideMenuBar'],
  ['closable', 'isClosable', 'setClosable'],
  ['documentEdited', 'isDocumentEdited', 'setDocumentEdited'],
  ['focusable', 'isFocusable', 'setFocusable'],
  ['fullScreen', 'isFullScreen', 'setFullScreen'],
  ['fullScreenable', 'isFullScreenable', 'setFullScreenable'],
  ['kiosk', 'isKiosk', 'setKiosk'],
  ['maximizable', 'isMaximizable', 'setMaximizable'],
  ['menuBarVisible', 'isMenuBarVisible', 'setMenuBarVisibility'],
  ['minimizable', 'isMinimizable', 'setMinimizable'],
  ['movable', 'isMovable', 'setMovable'],
  ['representedFilename', 'getRepresentedFilename', 'setRepresentedFilename'],
  ['resizable', 'isResizable', 'setResizable'],
  ['shadow', 'hasShadow', 'setHasShadow'],
  ['simpleFullScreen', 'isSimpleFullScreen', 'setSimpleFullScreen'],
  ['title', 'getTitle', 'setTitle'],
  ['visibleOnAllWorkspaces', 'isVisibleOnAllWorkspaces', 'setVisibleOnAllWorkspaces']
]

type Window = Record<string, (value?: unknown) => unknown>

export function addWindowProperties (prototype: object): void {
  for (const [name, get, set] of PAIRS) {
    // orivon:locked-global -- the prototype of the shim's own window class, never a page global; configurable
    Object.defineProperty(prototype, name, {
      configurable: true,
      enumerable: false,
      get (this: Window) { return this[get]?.() },
      set (this: Window, value: unknown) { this[set]?.(value) }
    })
  }
  // The name a screen reader says: the title until one is given.
  const spoken = new WeakMap<object, string>()
  Object.defineProperty(prototype, 'accessibleTitle', {
    configurable: true,
    enumerable: false,
    get (this: Window) { return spoken.get(this) ?? this.getTitle?.() },
    set (this: Window, value: unknown) { spoken.set(this, String(value)) }
  })
}
