// What a tab shows once its app has quit, or has closed its window while running on: one line and a button, over the
// page. The boot draws it instead of starting the app, after a quit that reloaded the tab, so that nothing of the app
// runs behind it, as nothing does once an Electron process has ended.

/** Set by a quit for the reload that follows, and taken off by the boot that reads it: a second reload starts the app. */
const FLAG = 'orivon-electron-quit'

export interface QuitScreen {
  readonly title: string
  readonly button: string
  readonly press: () => void
}

/** Leaves word for the next boot to show the screen instead of starting the app; `false` where nothing can be kept. */
export function keepQuit (view: { sessionStorage?: Pick<Storage, 'setItem'> | undefined }, title: string): boolean {
  try {
    if (view.sessionStorage === undefined) return false
    view.sessionStorage.setItem(FLAG, title)
    return true
  } catch {
    return false
  }
}

/** The title a quit left, once. */
export function takeQuit (view: { sessionStorage?: Pick<Storage, 'getItem' | 'removeItem'> | undefined }): string | undefined {
  try {
    const title = view.sessionStorage?.getItem(FLAG)
    if (title === null || title === undefined) return undefined
    view.sessionStorage?.removeItem(FLAG)
    return title
  } catch {
    return undefined
  }
}

const COVER = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px; background: Canvas; color: CanvasText;'
const LINE = 'all: initial; color: CanvasText; font: 16px/1.4 system-ui, sans-serif; text-align: center;'
const BUTTON = 'all: revert; font: 14px system-ui, sans-serif; padding: 6px 16px;'

export function clearQuit (document: Document): void {
  document.querySelector('[data-orivon-electron-quit]')?.remove()
}

/** Covers the document with the screen, in place of what one drawn before showed. */
export function drawQuit (document: Document, screen: QuitScreen): void {
  clearQuit(document)
  const cover = document.createElement('div')
  cover.setAttribute('data-orivon-electron-quit', '')
  cover.setAttribute('role', 'status')
  cover.style.cssText = COVER
  const line = document.createElement('p')
  line.style.cssText = LINE
  line.textContent = screen.title
  const button = document.createElement('button')
  button.type = 'button'
  button.style.cssText = BUTTON
  button.textContent = screen.button
  button.addEventListener('click', screen.press)
  cover.append(line, button)
  document.documentElement.appendChild(cover)
}
