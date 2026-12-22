// What a painted window looks like around its page: a title bar, a menu bar's place, the body behind the page, and
// the edges a pointer drags. It is one element with a closed shadow root, a plain box under the page's frame, which
// stays where it was made in the document (moving an `iframe` reloads it). Where it stands and what it does is
// `window-stack.ts`'s; this draws and reports the pointer.

import type { LayerTheme, PageLayer } from './page-layer.js'
import type { RealmGlobal } from './seams.js'

/** The attribute a window's chrome carries, its value the window's id. */
export const CHROME_MARK = 'data-orivon-electron-chrome'

export const TITLE_HEIGHT = 32

export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
export type ChromeButton = 'minimize' | 'maximize' | 'close'

export interface ChromeLook {
  readonly title: string
  readonly icon: string | undefined
  /** The body behind the page, and the page's own colour before it paints. */
  readonly color: string
  /** `false` for a frameless window: no title bar. */
  readonly titled: boolean
  readonly buttons: Readonly<Record<ChromeButton, boolean>>
  readonly maximized: boolean
  readonly minimized: boolean
  readonly focused: boolean
  readonly resizable: boolean
  readonly shadow: boolean
  readonly flash: boolean
  readonly enabled: boolean
}

export interface ChromeCalls {
  pointer (event: PointerEvent, what: 'move' | ResizeEdge): void
  press (): void
  button (button: ChromeButton): void
  /** A double click on the title bar. */
  doubled (): void
}

export interface WindowChrome {
  readonly element: HTMLElement
  draw (look: ChromeLook): void
  /** The outer box, in the tab's viewport. */
  place (box: { readonly x: number, readonly y: number, readonly width: number, readonly height: number }, z: number, opacity: number, through: boolean): void
  /** Takes the chrome out of the document, keeping what it holds, while the window is not painted. */
  hide (): void
  /** A layer for a menu bar of `height` pixels under the title bar, for `menu-draw.ts`. */
  menuLayer (): PageLayer
  remove (): void
}

const CSS = `
:host { all: initial; }
.win { position: absolute; inset: 0; box-sizing: border-box; display: flex; flex-direction: column; border-radius: 8px 8px 0 0; font: 13px/1.3 system-ui, sans-serif; user-select: none; cursor: default; pointer-events: auto;
  --bar: #ebebeb; --ink: #2e2e2e; --faint: #8a8a8a; --edge: rgba(0, 0, 0, 0.28); --hover: #dadada; color-scheme: light; }
.win[data-theme="dark"] { --bar: #303030; --ink: #eeeeee; --faint: #8c8c8c; --edge: rgba(0, 0, 0, 0.75); --hover: #454545; color-scheme: dark; }
.win[data-shadow] { box-shadow: 0 0 0 1px var(--edge), 0 8px 28px rgba(0, 0, 0, 0.35); }
.win[data-shadow]:not([data-focused]) { box-shadow: 0 0 0 1px var(--edge), 0 4px 14px rgba(0, 0, 0, 0.22); }
.win:has(> .head[hidden]) { border-radius: 0; }
.win:not([data-shadow]) { box-shadow: 0 0 0 1px var(--edge); }
.head { flex: none; height: ${String(TITLE_HEIGHT)}px; display: flex; align-items: center; gap: 6px; padding: 0 6px 0 10px; border-radius: 8px 8px 0 0; background: var(--bar); color: var(--ink); touch-action: none; }
.win:not([data-focused]) .head { color: var(--faint); }
.win[data-flash] .head { background: #e8a33d; color: #000; }
.head[hidden] { display: none; }
.head > .icon { width: 16px; height: 16px; flex: none; }
.head > .title { flex: 1; text-align: center; font-weight: 600; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.head > .button { flex: none; width: 24px; height: 24px; margin: 0; padding: 0; border: 0; border-radius: 12px; background: transparent; color: inherit; font: 13px/24px system-ui, sans-serif; cursor: default; }
.head > .button:hover { background: var(--hover); }
.head > .button[hidden] { display: none; }
.head > .button:disabled { color: var(--faint); background: transparent; }
.menu-slot { flex: none; position: relative; }
.menu-slot .bar { position: absolute; }
.win > .body { flex: 1; min-height: 0; }
.edge { position: absolute; touch-action: none; }
.win:not([data-resizable]) .edge { display: none; }
.edge[data-edge="n"] { top: -6px; left: 6px; right: 6px; height: 6px; cursor: ns-resize; }
.edge[data-edge="s"] { bottom: -6px; left: 6px; right: 6px; height: 6px; cursor: ns-resize; }
.edge[data-edge="w"] { left: -6px; top: 6px; bottom: 6px; width: 6px; cursor: ew-resize; }
.edge[data-edge="e"] { right: -6px; top: 6px; bottom: 6px; width: 6px; cursor: ew-resize; }
.edge[data-edge="nw"] { left: -6px; top: -6px; width: 12px; height: 12px; cursor: nwse-resize; }
.edge[data-edge="se"] { right: -6px; bottom: -6px; width: 12px; height: 12px; cursor: nwse-resize; }
.edge[data-edge="ne"] { right: -6px; top: -6px; width: 12px; height: 12px; cursor: nesw-resize; }
.edge[data-edge="sw"] { left: -6px; bottom: -6px; width: 12px; height: 12px; cursor: nesw-resize; }
`

/** What would reach the app's own listeners as it bubbles out of the chrome. */
const OWN_EVENTS = ['pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup', 'mousemove', 'click', 'dblclick', 'auxclick', 'contextmenu', 'keydown', 'keyup', 'wheel']

const BUTTONS: ReadonlyArray<readonly [ChromeButton, string, string]> = [['minimize', '\u2212', 'Minimize'], ['maximize', '\u25A1', 'Maximize'], ['close', '\u2715', 'Close']]
const EDGES: readonly ResizeEdge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

const pixels = (value: number): string => `${String(Math.round(value))}px`

/** The chrome of window `id`, or `undefined` in a realm that cannot draw one (a worker, or a document with no shadow trees). */
export function createWindowChrome (tab: RealmGlobal, id: number, theme: LayerTheme, calls: ChromeCalls): WindowChrome | undefined {
  const document = tab.document
  if (document?.documentElement == null) return undefined
  const element = document.createElement('div')
  if (typeof element.attachShadow !== 'function') return undefined
  element.setAttribute(CHROME_MARK, String(id))
  const shadow = element.attachShadow({ mode: 'closed' })
  const Sheet = (tab as { CSSStyleSheet?: typeof CSSStyleSheet }).CSSStyleSheet
  const sheets: CSSStyleSheet[] = []
  const rules = new Set<string>()
  const adopt = (css: string): void => {
    if (Sheet === undefined || rules.has(css)) return
    rules.add(css)
    const sheet = new Sheet()
    sheet.replaceSync(css)
    sheets.push(sheet)
    shadow.adoptedStyleSheets = [...sheets]
  }
  adopt(CSS)

  const div = (name: string): HTMLElement => {
    const made = document.createElement('div')
    made.className = name
    return made
  }
  const win = div('win')
  const head = div('head')
  const icon = document.createElement('img')
  icon.className = 'icon'
  icon.alt = ''
  const title = div('title')
  head.append(icon, title)
  const buttons = new Map<ChromeButton, HTMLButtonElement>()
  for (const [name, glyph, label] of BUTTONS) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'button'
    button.textContent = glyph
    button.title = label
    button.setAttribute('aria-label', label)
    button.setAttribute('data-button', name)
    // A press on a button is neither a drag of the window nor a move of the focus.
    button.addEventListener('pointerdown', (event) => { event.stopPropagation(); calls.press() })
    button.addEventListener('mousedown', (event) => { event.preventDefault() })
    button.addEventListener('click', () => { calls.button(name) })
    buttons.set(name, button)
    head.appendChild(button)
  }
  const menu = div('menu-slot')
  const body = div('body')
  win.append(head, menu, body)
  for (const edge of EDGES) {
    const handle = div('edge')
    handle.setAttribute('data-edge', edge)
    handle.addEventListener('pointerdown', (event) => { calls.pointer(event, edge) })
    win.appendChild(handle)
  }
  shadow.appendChild(win)

  head.addEventListener('pointerdown', (event) => { calls.pointer(event, 'move') })
  head.addEventListener('dblclick', (event) => { if (!(event.target as Element).closest('.button')) calls.doubled() })
  win.addEventListener('pointerdown', () => { calls.press() })
  for (const type of OWN_EVENTS) win.addEventListener(type, (event) => { event.stopPropagation() })

  const paintTheme = (): void => { win.setAttribute('data-theme', theme.shouldUseDarkColors ? 'dark' : 'light') }
  paintTheme()
  theme.on('updated', paintTheme)

  const set = (name: string, on: boolean): void => { win.toggleAttribute(name, on) }
  const attach = (): void => { if (!element.isConnected) document.documentElement.appendChild(element) }

  return {
    element,
    draw (look) {
      attach()
      title.textContent = look.title
      icon.hidden = look.icon === undefined
      if (look.icon !== undefined && icon.getAttribute('src') !== look.icon) icon.setAttribute('src', look.icon)
      head.hidden = !look.titled
      menu.hidden = look.minimized
      body.style.background = look.color
      body.hidden = look.minimized
      for (const [name, button] of buttons) {
        button.hidden = !look.buttons[name]
        button.disabled = !look.enabled
      }
      const maximize = buttons.get('maximize') as HTMLButtonElement
      maximize.textContent = look.maximized || look.minimized ? '\u2750' : '\u25A1'
      set('data-focused', look.focused)
      set('data-resizable', look.resizable && !look.maximized && !look.minimized && look.enabled)
      set('data-shadow', look.shadow)
      set('data-flash', look.flash)
    },
    place (box, z, opacity, through) {
      const declarations = {
        all: 'initial', position: 'fixed', display: 'block', left: pixels(box.x), top: pixels(box.y), width: pixels(box.width), height: pixels(box.height),
        'z-index': String(z), opacity: String(opacity), 'pointer-events': 'none'
      }
      element.style.cssText = Object.entries(declarations).map(([name, value]) => `${name}: ${value} !important;`).join(' ')
      win.style.pointerEvents = through ? 'none' : ''
    },
    hide () { element.remove() },
    menuLayer: () => ({
      open (content, { css }) {
        if (css !== undefined) adopt(css)
        const root = document.createElement('div')
        root.className = 'layer'
        const paint = (): void => { root.setAttribute('data-theme', theme.shouldUseDarkColors ? 'dark' : 'light') }
        paint()
        theme.on('updated', paint)
        if (content !== undefined) root.appendChild(content)
        menu.appendChild(root)
        return {
          root,
          close: () => {
            theme.removeListener('updated', paint)
            root.remove()
          }
        }
      }
    }),
    remove () {
      theme.removeListener('updated', paintTheme)
      element.remove()
    }
  }
}
