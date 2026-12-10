// What a held page shows of the app starting behind it: the error that stopped the app, one line of notice, or the
// background colour of the app's window. All of it is drawn into the held document and is gone when a window loads
// the page: the first step of a release is `clearDrawing` (`page-hold.ts`).
//
// The overlay is one element, a child of `<html>`: the boot runs while the parser is still in `<head>`, so there
// may be no `<body>` yet. Each element's style is set through its `style`, which no content policy refuses, and
// starts from `all: initial`, so no rule of the page's stylesheets reaches it. Text goes in as text, never as markup.

const OVERLAY = 'data-orivon-electron-overlay'
const BACKGROUND = 'data-orivon-electron-background'

const COVER = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; box-sizing: border-box; overflow: auto; padding: 24px; background: Canvas; color: CanvasText;'
const LINE = 'all: initial; display: block; margin: 0 0 16px; color: CanvasText; font: 600 16px/1.4 system-ui, sans-serif;'
const TRACE = 'all: initial; display: block; margin: 0 0 16px; color: CanvasText; font: 13px/1.5 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere;'
const NOTICE = 'all: initial; display: block; color: CanvasText; font: 16px/1.4 system-ui, sans-serif; text-align: center;'

/** The heading of the error overlay. */
export const STOPPED = 'This app stopped before it opened a window.'

type Kind = 'error' | 'notice'

/** The overlay of `kind`, made empty where the document has none or has the other kind. */
function overlayOf (document: Document, kind: Kind): { overlay: HTMLElement, made: boolean } {
  const found = document.querySelector<HTMLElement>(`[${OVERLAY}]`)
  if (found?.getAttribute(OVERLAY) === kind) return { overlay: found, made: false }
  found?.remove()
  const overlay = document.createElement('div')
  overlay.setAttribute(OVERLAY, kind)
  overlay.setAttribute('role', kind === 'error' ? 'alert' : 'status')
  document.documentElement.appendChild(overlay)
  return { overlay, made: true }
}

function add (overlay: HTMLElement, tag: 'p' | 'pre', style: string, text: string): void {
  const element = overlay.ownerDocument.createElement(tag)
  element.style.cssText = style
  element.textContent = text
  overlay.appendChild(element)
}

/**
 * An error as text: its name and message, then its stack. The error is read by its members, never by its class: it
 * may come from another script's copy of the class, or be a value that is no error at all.
 */
export function describeError (error: unknown): string {
  if (typeof error !== 'object' || error === null) return String(error)
  const { name, message, stack } = error as { name?: unknown, message?: unknown, stack?: unknown }
  if (typeof message !== 'string') return typeof stack === 'string' ? stack : String(error)
  const title = `${typeof name === 'string' && name !== '' ? name : 'Error'}: ${message}`
  if (typeof stack !== 'string' || stack === '') return title
  return stack.includes(message) ? stack : `${title}\n${stack}`
}

/** Covers the page with the error: one block for each error shown, in the order shown, under one heading. */
export function drawError (document: Document, error: unknown): void {
  const { overlay, made } = overlayOf(document, 'error')
  if (made) {
    overlay.style.cssText = `${COVER} display: block;`
    add(overlay, 'p', LINE, STOPPED)
  }
  add(overlay, 'pre', TRACE, describeError(error))
}

/** Covers the page with one line, centred. An error drawn before it stays. */
export function drawNotice (document: Document, line: string): void {
  if (document.querySelector(`[${OVERLAY}="error"]`) !== null) return
  const { overlay } = overlayOf(document, 'notice')
  overlay.style.cssText = `${COVER} display: flex; align-items: center; justify-content: center;`
  overlay.textContent = ''
  add(overlay, 'p', NOTICE, line)
}

/**
 * Electron's `backgroundColor` as a CSS colour, or `undefined` for a value that is neither: a hex colour (Electron
 * writes the alpha first, `#AARRGGBB` and `#ARGB`, where CSS writes it last), `rgb()`, `rgba()`, `hsl()`, `hsla()`
 * or a colour name. Nothing else passes, so the value can be written into a style sheet as it is.
 */
export function cssColor (color: string): string | undefined {
  const value = color.trim().toLowerCase()
  const hex = /^#([0-9a-f]+)$/.exec(value)?.[1]
  if (hex !== undefined) {
    if (hex.length === 3 || hex.length === 6) return `#${hex}`
    if (hex.length === 4) return `#${hex.slice(1)}${hex.slice(0, 1)}`
    if (hex.length === 8) return `#${hex.slice(2)}${hex.slice(0, 2)}`
    return undefined
  }
  if (/^(rgb|rgba|hsl|hsla)\([0-9a-z.,%/\s+-]*\)$/.test(value) || /^[a-z]+$/.test(value)) return value
  return undefined
}

/**
 * Paints the page's background. The rule has no specificity (`:where`), so any background the page's own
 * stylesheets give `<html>` wins over it, as a page's background covers its window's in Electron.
 */
export function drawBackground (document: Document, color: string): void {
  const css = cssColor(color)
  if (css === undefined) return
  let sheet = document.querySelector<HTMLStyleElement>(`style[${BACKGROUND}]`)
  if (sheet === null) {
    sheet = document.createElement('style')
    sheet.setAttribute(BACKGROUND, '')
    ;(document.head ?? document.documentElement).appendChild(sheet)
  }
  sheet.textContent = `:where(html) { background-color: ${css}; }`
}

/** Removes the overlay and the painted background. */
export function clearDrawing (document: Document): void {
  for (const drawn of Array.from(document.querySelectorAll(`[${OVERLAY}], style[${BACKGROUND}]`))) drawn.remove()
}
