// The DOM of a menu shown: the menu bar, and an open menu with its submenus, drawn in the page layer.
//
// A press on a menu is kept from moving the focus, so Copy still acts on what the person had selected. A menu walked
// with the keys takes the focus to the item chosen, which a screen reader then says, and the host gives it back.
// A menu is drawn at the page's natural size whatever the app's zoom is, as a native menu is, so the pointer's
// coordinates are its own.

import { acceleratorText, parseAccelerator } from './accelerators.js'
import type { ElectronMenu, ElectronMenuItem } from './menu.js'
import type { PageLayer } from './page-layer.js'

export const BAR_HEIGHT = 28

export const MENU_CSS = `
.layer { --menu-bg: #fafafa; --menu-ink: #1f1f1f; --menu-faint: #8a8a8a; --menu-line: #d6d6d6; --menu-hover: #e2e2e2; font: 13px/1.3 system-ui, sans-serif; }
.layer[data-theme="dark"] { --menu-bg: #2b2b2b; --menu-ink: #eeeeee; --menu-faint: #8c8c8c; --menu-line: #454545; --menu-hover: #454545; }
.bar { position: fixed; top: 0; left: 0; right: 0; height: ${String(BAR_HEIGHT)}px; box-sizing: border-box; display: flex; overflow: hidden; background: var(--menu-bg); color: var(--menu-ink); border-bottom: 1px solid var(--menu-line); user-select: none; cursor: default; transform: translateY(-100%); visibility: hidden; transition: transform 160ms ease-out, visibility 0s linear 160ms; }
.bar[data-placed], .bar[data-placed][data-shown] { right: auto; transform: none; transition: none; }
.bar[data-shown] { transform: none; visibility: visible; transition: transform 160ms ease-out; }
@media (prefers-reduced-motion: reduce) { .bar, .bar[data-shown] { transition: none; } }
.title { padding: 0 10px; line-height: ${String(BAR_HEIGHT - 1)}px; white-space: nowrap; }
.title[data-active], .title:hover { background: var(--menu-hover); }
.title:focus-visible, .item:focus-visible { outline: 2px solid var(--menu-faint); outline-offset: -2px; }
.shade { position: fixed; inset: 0; }
.menu { position: fixed; min-width: 180px; max-width: calc(100vw - 8px); max-height: calc(100vh - 8px); overflow-y: auto; box-sizing: border-box; padding: 4px 0; background: var(--menu-bg); color: var(--menu-ink); border: 1px solid var(--menu-line); border-radius: 6px; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3); user-select: none; cursor: default; }
.item { display: flex; align-items: center; gap: 8px; padding: 4px 10px; white-space: nowrap; }
.item[data-active] { background: var(--menu-hover); }
.item[aria-disabled="true"], .item[aria-disabled="true"] .hint { color: var(--menu-faint); }
.mark { width: 14px; flex: none; text-align: center; }
.icon { width: 16px; height: 16px; flex: none; }
.name { flex: 1; overflow: hidden; text-overflow: ellipsis; }
.hint { color: var(--menu-faint); padding-left: 16px; }
.rule { height: 1px; margin: 4px 0; background: var(--menu-line); }
`

/** A label as drawn: `&` marks the letter that opens or picks the item, `&&` is one `&`. */
export function labelParts (label: string): { text: string, access: string, at: number } {
  let text = ''
  let at = -1
  for (let i = 0; i < label.length; i++) {
    if (label[i] === '&' && i + 1 < label.length) {
      i++
      if (label[i] !== '&' && at === -1) at = text.length
    }
    text += label.charAt(i)
  }
  return { text, access: (at === -1 ? '' : text.charAt(at)).toLowerCase(), at }
}

/** The items of `menu` that are drawn: the visible ones, with no separator at an end or beside another. */
export function drawnItems (menu: ElectronMenu): ElectronMenuItem[] {
  const drawn: ElectronMenuItem[] = []
  for (const item of menu.items) {
    if (!item.visible) continue
    if (item.type === 'separator' && (drawn.length === 0 || drawn.at(-1)?.type === 'separator')) continue
    drawn.push(item)
  }
  if (drawn.at(-1)?.type === 'separator') drawn.pop()
  return drawn
}

/** The top items of `menu` that a bar shows. */
export function barItems (menu: ElectronMenu): ElectronMenuItem[] {
  return menu.items.filter((item) => item.visible && item.type !== 'separator')
}

function element (document: Document, name: string, text = ''): HTMLElement {
  const made = document.createElement('div')
  made.className = name
  made.textContent = text
  return made
}

/** An element of class `name` that shows `label`, its access letter underlined. */
function labelled (document: Document, name: string, label: string): HTMLElement {
  const { text, at } = labelParts(label)
  const made = element(document, name, text)
  if (at !== -1) {
    const mark = document.createElement('u')
    mark.textContent = text.charAt(at)
    made.textContent = ''
    made.append(text.slice(0, at), mark, text.slice(at + 1))
  }
  return made
}

/** Draws `element` at the page's natural size. */
function unzoomed (document: Document, element: HTMLElement): void {
  const root = document.documentElement
  const zoom = (root as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? Number(document.defaultView?.getComputedStyle(root).zoom)
  if (zoom > 0 && zoom !== 1) element.style.setProperty('zoom', String(1 / zoom))
}

export interface Bar {
  readonly titles: readonly HTMLElement[]
  /** `false` once the page rewrote its document and took the bar with it. */
  connected: () => boolean
  /** Marks the title whose menu is open; `-1` for none. */
  select: (index: number, expanded?: boolean) => void
  /** The index of the title that has the focus, or `-1`. */
  focused: () => number
  /** Slides the bar in or out; `atOnce` shows it where it already was. */
  slide: (shown: boolean, atOnce?: boolean) => void
  close: () => void
}

/** A box in the tab. */
export interface Box { readonly x: number, readonly y: number, readonly width: number, readonly height: number }

/** The bar of `menu`'s top items, over the top of `place`, a painted window's page, or of the tab; `press` is told the one pressed, or moved over. */
export function drawBar (
  layer: PageLayer, document: Document, menu: ElectronMenu, press: (index: number, how: 'press' | 'over') => void, held: (over: boolean) => void, place?: Box
): Bar {
  const bar = element(document, 'bar')
  if (place !== undefined) {
    // No slide: it would pass over the window's title bar.
    bar.setAttribute('data-placed', '')
    bar.style.left = `${String(place.x)}px`
    bar.style.top = `${String(place.y)}px`
    bar.style.width = `${String(place.width)}px`
  }
  bar.setAttribute('role', 'menubar')
  const titles = barItems(menu).map((item, index) => {
    const title = labelled(document, 'title', item.label)
    title.setAttribute('role', 'menuitem')
    title.tabIndex = -1
    if (item.submenu !== undefined) {
      title.setAttribute('aria-haspopup', 'menu')
      title.setAttribute('aria-expanded', 'false')
    }
    title.addEventListener('mousedown', (event) => { event.preventDefault(); press(index, 'press') })
    title.addEventListener('mouseenter', () => { press(index, 'over') })
    bar.appendChild(title)
    return title
  })
  bar.addEventListener('pointerenter', () => { held(true) })
  bar.addEventListener('pointerleave', () => { held(false) })
  const opened = layer.open(bar, { modal: false, css: MENU_CSS })
  unzoomed(document, opened.root)
  return {
    titles,
    connected: () => opened.root.isConnected && (opened.root.getRootNode() as ShadowRoot).host?.isConnected === true,
    select: (index, expanded = false) => {
      titles.forEach((title, at) => {
        title.toggleAttribute('data-active', at === index)
        if (title.hasAttribute('aria-haspopup')) title.setAttribute('aria-expanded', String(expanded && at === index))
      })
    },
    focused: () => titles.indexOf((opened.root.getRootNode() as ShadowRoot).activeElement as HTMLElement),
    slide: (shown, atOnce = false) => {
      // Read for the layout it forces: the bar then slides from where it is drawn.
      if (shown && !atOnce) void bar.offsetHeight
      bar.toggleAttribute('data-shown', shown)
    },
    close: () => { opened.close() }
  }
}

export interface Dropdown {
  close: () => void
  /** Handles a key while the menu is open; `false` leaves it to the bar (`ArrowLeft`, `ArrowRight`). */
  key: (key: string) => boolean
}

export interface DropdownOptions {
  readonly x: number
  readonly y: number
  /** The index, among the items drawn, of the one put under the point. */
  readonly positioningItem?: number | undefined
  /** The height at the top the catcher of outside presses leaves free: the bar's. */
  readonly top?: number | undefined
  /** The box the catcher leaves free where the bar is a painted window's. */
  readonly clear?: Box | undefined
  /** Gives an item chosen with the keys the focus. */
  readonly focus: (element: HTMLElement) => void
  /** A menu is about to be drawn. */
  readonly willShow: (menu: ElectronMenu) => void
  /** An item was picked. */
  readonly pick: (item: ElectronMenuItem, event: object) => void
  /** Escape at the first level, or a press outside. */
  readonly dismiss: () => void
}

interface Row { readonly item: ElectronMenuItem, readonly element: HTMLElement }
interface Level { readonly element: HTMLElement, readonly rows: Row[], active: number }

const usable = (item: ElectronMenuItem): boolean => item.enabled && item.type !== 'separator' && item.type !== 'header'

/** The row of one item that is not a separator. */
function drawItem (document: Document, item: ElectronMenuItem): HTMLElement {
  const row = element(document, 'item')
  const radio = item.type === 'radio'
  const check = item.type === 'checkbox'
  row.setAttribute('role', radio ? 'menuitemradio' : check ? 'menuitemcheckbox' : 'menuitem')
  if (radio || check) row.setAttribute('aria-checked', String(item.checked))
  if (!item.enabled) row.setAttribute('aria-disabled', 'true')
  if (item.submenu !== undefined) {
    row.setAttribute('aria-haspopup', 'menu')
    row.setAttribute('aria-expanded', 'false')
  }
  row.tabIndex = -1
  const unread = (made: HTMLElement): HTMLElement => {
    made.setAttribute('aria-hidden', 'true')
    return made
  }
  if (item.toolTip !== '') row.title = item.toolTip
  row.appendChild(unread(element(document, 'mark', radio ? (item.checked ? '\u25CF' : '\u25CB') : check && item.checked ? '\u2713' : '')))
  const source = (item.icon as { toDataURL?: () => string } | null | undefined)?.toDataURL?.()
  // `data:image/png;base64,` with nothing after it is an empty image.
  if (source !== undefined && source.length > 30) {
    const icon = document.createElement('img')
    icon.className = 'icon'
    icon.src = source
    icon.alt = ''
    row.appendChild(icon)
  }
  row.appendChild(labelled(document, 'name', item.sublabel === '' ? item.label : `${item.label}  ${item.sublabel}`))
  const accelerator = item.accelerator === undefined ? undefined : parseAccelerator(item.accelerator)
  if (item.submenu !== undefined) row.appendChild(unread(element(document, 'hint', '\u25B8')))
  else if (accelerator !== undefined) row.appendChild(element(document, 'hint', acceleratorText(accelerator)))
  return row
}

export function drawDropdown (layer: PageLayer, document: Document, menu: ElectronMenu, options: DropdownOptions): Dropdown {
  const root = element(document, '')
  const shade = element(document, 'shade')
  if (options.top !== undefined) shade.style.top = `${String(options.top)}px`
  if (options.clear !== undefined) {
    const { x, y, width, height } = options.clear
    const hole = [[x, y], [x + width, y], [x + width, y + height], [x, y + height], [x, y]].map(([left, top]) => `${String(left)}px ${String(top)}px`).join(', ')
    shade.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${hole})`
  }
  shade.addEventListener('mousedown', (event) => { event.preventDefault(); options.dismiss() })
  shade.addEventListener('contextmenu', (event) => { event.preventDefault() })
  root.appendChild(shade)
  const opened = layer.open(root, { modal: false, css: MENU_CSS })
  const levels: Level[] = []

  const closeFrom = (depth: number): void => {
    for (const level of levels.splice(depth)) level.element.remove()
    const row = levels[depth - 1]?.rows[levels[depth - 1]?.active ?? -1]
    if (row?.item.submenu !== undefined) row.element.setAttribute('aria-expanded', 'false')
  }

  const activate = (level: Level, index: number, fromKeys = false): void => {
    level.active = index
    level.rows.forEach((row, at) => { row.element.toggleAttribute('data-active', at === index) })
    const row = level.rows[index]
    if (fromKeys && row !== undefined) options.focus(row.element)
  }

  const step = (level: Level, from: number, by: number): void => {
    const count = level.rows.length
    for (let i = 1; i <= count; i++) {
      const at = (((from + by * i) % count) + count) % count
      const row = level.rows[at]
      if (row !== undefined && usable(row.item)) { activate(level, at, true); return }
    }
  }

  const openSub = (depth: number, index: number, fromKeys: boolean): void => {
    const row = levels[depth]?.rows[index]
    if (row?.item.submenu === undefined || !usable(row.item)) return
    closeFrom(depth + 1)
    const box = row.element.getBoundingClientRect()
    add(row.item.submenu, box.right - 2, box.top - 5, undefined, box.left + 2)
    row.element.setAttribute('aria-expanded', 'true')
    const level = levels[depth + 1]
    if (fromKeys && level !== undefined) step(level, -1, 1)
  }

  const choose = (depth: number, index: number, event: object): void => {
    const row = levels[depth]?.rows[index]
    if (row === undefined || !usable(row.item)) return
    if (row.item.submenu !== undefined) openSub(depth, index, false)
    else options.pick(row.item, event)
  }

  /** `flip` is the edge a submenu that does not fit to the right opens to the left of. */
  const add = (shown: ElectronMenu, x: number, y: number, positioningItem?: number, flip?: number): void => {
    options.willShow(shown)
    const depth = levels.length
    const box = element(document, 'menu')
    box.setAttribute('role', 'menu')
    const name = levels[depth - 1]?.rows[levels[depth - 1]?.active ?? -1]?.item.label
    if (name !== undefined) box.setAttribute('aria-label', labelParts(name).text)
    box.addEventListener('mousedown', (event) => { event.preventDefault() })
    box.addEventListener('contextmenu', (event) => { event.preventDefault() })
    const level: Level = { element: box, rows: [], active: -1 }
    for (const item of drawnItems(shown)) {
      if (item.type === 'separator') {
        const rule = element(document, 'rule')
        rule.setAttribute('role', 'separator')
        box.appendChild(rule)
        level.rows.push({ item, element: rule })
        continue
      }
      const row = drawItem(document, item)
      const index = level.rows.length
      row.addEventListener('mouseenter', () => {
        activate(level, index)
        closeFrom(depth + 1)
        openSub(depth, index, false)
      })
      row.addEventListener('click', (event) => {
        const { ctrlKey, shiftKey, altKey, metaKey } = event as MouseEvent
        choose(depth, index, { ctrlKey, shiftKey, altKey, metaKey, triggeredByAccelerator: false })
      })
      box.appendChild(row)
      level.rows.push({ item, element: row })
    }
    levels.push(level)
    root.appendChild(box)

    const size = box.getBoundingClientRect()
    const width = document.defaultView?.innerWidth ?? 0
    const height = document.defaultView?.innerHeight ?? 0
    let left = x
    if (width > 0 && left + size.width > width) left = flip === undefined ? width - size.width - 4 : flip - size.width
    let top = y - (positioningItem === undefined ? 0 : level.rows[positioningItem]?.element.offsetTop ?? 0)
    if (height > 0 && top + size.height > height) top = height - size.height - 4
    box.style.left = `${String(Math.max(0, left))}px`
    box.style.top = `${String(Math.max(0, top))}px`
  }

  unzoomed(document, opened.root)
  add(menu, options.x, options.y, options.positioningItem)

  return {
    close: () => { closeFrom(0); opened.close() },
    key (key) {
      const depth = levels.length - 1
      const level = levels[depth]
      if (level === undefined) return false
      const row = level.rows[level.active]
      const enter = (): void => {
        if (row?.item.submenu !== undefined) openSub(depth, level.active, true)
        else choose(depth, level.active, { triggeredByAccelerator: false })
      }
      if (key === 'ArrowDown') step(level, level.active, 1)
      else if (key === 'ArrowUp') step(level, level.active === -1 ? 0 : level.active, -1)
      else if (key === 'Home') step(level, -1, 1)
      else if (key === 'End') step(level, 0, -1)
      else if (key === 'Enter' || key === ' ') enter()
      else if (key === 'ArrowRight') {
        if (row?.item.submenu === undefined || !usable(row.item)) return false
        openSub(depth, level.active, true)
      } else if (key === 'ArrowLeft' || key === 'Escape') {
        if (depth === 0) {
          if (key === 'ArrowLeft') return false
          options.dismiss()
        } else {
          const parent = levels[depth - 1] as Level
          closeFrom(depth)
          activate(parent, parent.active, true)
        }
      } else {
        const found = level.rows.findIndex(({ item }) => usable(item) && labelParts(item.label).access === key.toLowerCase())
        if (found === -1) return true
        activate(level, found, true)
        if (level.rows[found]?.item.submenu !== undefined) openSub(depth, found, true)
        else choose(depth, found, { triggeredByAccelerator: false })
      }
      return true
    }
  }
}
