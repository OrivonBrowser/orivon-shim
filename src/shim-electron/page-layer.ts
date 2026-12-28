// One layer for what the shim itself draws over the app's page: a dialog, a menu, a painted window. It is a host
// element with a closed shadow root, and each thing opened in it is put in the browser's top layer, a modal as a
// `<dialog>` shown with `showModal()` and anything else as a manual popover, so it stands over the views, whose
// `z-index` is at the top of the range (view-frame.ts). README.md's Design notes, "page layer".

/** As much of `nativeTheme` as is read. */
export interface LayerTheme {
  readonly shouldUseDarkColors: boolean
  on (event: 'updated', listener: () => void): unknown
  removeListener (event: 'updated', listener: () => void): unknown
}

/** A window's realm: the tab's, or a frame's. */
export interface LayerRealm {
  readonly document?: Document | undefined
  readonly CSSStyleSheet?: typeof CSSStyleSheet | undefined
  readonly MutationObserver?: typeof MutationObserver | undefined
}

export interface LayerOptions {
  /** Takes the pointer and the keys from the page behind, and holds the focus. */
  readonly modal: boolean
  /** Rules for this content, inside the shadow root. A `<style>` element would be dropped by a page's policy. */
  readonly css?: string
  /** The person pressed Escape, or the browser closed it. The layer stays open until `close` unless the browser closed it. */
  readonly onDismiss?: () => void
  /** The page removed the layer or replaced its document: the layer has closed. A modal without this is dismissed. */
  readonly onLost?: () => void
}

export interface Layer {
  /** The element the content is in: the `<dialog>` of a modal, the popover otherwise. */
  readonly root: HTMLElement
  close (): void
}

export interface PageLayer {
  open (content: Node | undefined, options: LayerOptions): Layer
}

const BASE_CSS = `
:host { all: initial !important; display: block !important; }
.layer { box-sizing: border-box; margin: 0; padding: 0; border: 0; font: 14px/1.4 system-ui, sans-serif; color: CanvasText; color-scheme: light; }
.layer[data-theme="dark"] { color-scheme: dark; }
dialog.layer { position: fixed; inset: 0; margin: auto; max-width: calc(100vw - 32px); max-height: calc(100vh - 32px); overflow: auto; background: Canvas; border-radius: 8px; box-shadow: 0 8px 32px rgba(0, 0, 0, 0.35); }
dialog.layer::backdrop { background: rgba(0, 0, 0, 0.4); }
div.layer { position: fixed; inset: 0 auto auto 0; width: 0; height: 0; overflow: visible; background: transparent; }
`

/** What would reach the app's listeners on the document or window as it bubbles. A capture listener of the app's still sees it. */
const OWN_EVENTS = ['keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend',
  'copy', 'cut', 'paste', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerover', 'pointerout', 'mousedown',
  'mousemove', 'mouseup', 'mouseover', 'mouseout', 'click', 'auxclick', 'dblclick', 'contextmenu', 'wheel', 'touchstart', 'touchmove',
  'touchend', 'touchcancel']

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex], [contenteditable]:not([contenteditable="false"])'

interface Host {
  readonly element: HTMLElement
  readonly shadow: ShadowRoot
  readonly sheets: Map<string, CSSStyleSheet>
  /** The open modals, the latest last: what is opened over one goes inside it, or the browser makes it inert. */
  readonly modals: HTMLElement[]
  /** What closes each open layer that has to know the page took it. */
  readonly watched: Set<() => void>
  /** Told as a modal is about to be shown: what is open would then be behind it, neither pressed nor seen whole. */
  readonly covered: Set<() => void>
  /** The styles of the root element held while a modal is open: what the page had, to give back. */
  readonly held: Map<string, { ours: string, was: string, priority: string }>
  observer: MutationObserver | undefined
}

/** One host for each document, whoever asked. */
const hosts = new WeakMap<Document, Host>()
const hostElements = new WeakSet<object>()

/** Whether `node` is the element that holds what the shim draws over a page. */
export function isLayer (node: unknown): boolean {
  return typeof node === 'object' && node !== null && hostElements.has(node)
}

function adopt (realm: LayerRealm, host: Host, css: string): void {
  const Sheet = realm.CSSStyleSheet
  if (Sheet === undefined || host.sheets.has(css)) return
  const sheet = new Sheet()
  sheet.replaceSync(css)
  host.sheets.set(css, sheet)
  host.shadow.adoptedStyleSheets = [...host.sheets.values()]
}

/**
 * A modal cannot be shown under a root element the page hides, so its own style holds it shown, above any rule of the
 * page's, while one is open.
 */
function holdShown (host: Host): void {
  const root = host.element.ownerDocument.documentElement
  const computed = root.ownerDocument.defaultView?.getComputedStyle(root)
  const shown = host.held.get('display')?.ours ?? (computed === undefined || ['', 'none'].includes(computed.display) ? 'block' : computed.display)
  const wanted: Array<[string, string]> = [['display', shown], ['opacity', '1'], ['content-visibility', 'visible']]
  if (host.held.has('filter') || computed?.filter.includes('opacity(') === true) wanted.push(['filter', 'none'])
  for (const [name, ours] of wanted) {
    const value = root.style.getPropertyValue(name)
    const priority = root.style.getPropertyPriority(name)
    if (host.held.has(name) && value === ours && priority === 'important') continue
    host.held.set(name, { ours, was: value, priority })
    root.style.setProperty(name, ours, 'important')
  }
}

function releaseShown (host: Host): void {
  const root = host.element.ownerDocument.documentElement
  if (root === null || host.held.size === 0) return
  for (const [name, { ours, was, priority }] of host.held) {
    if (root.style.getPropertyValue(name) !== ours) continue
    if (was === '') root.style.removeProperty(name)
    else root.style.setProperty(name, was, priority)
  }
  host.held.clear()
  if (root.getAttribute('style') === '') root.removeAttribute('style')
}

function unwatch (host: Host): void {
  host.observer?.disconnect()
  host.observer = undefined
}

/** Closes what the page took away, and holds the root element shown against what the page has since written to it. */
function check (host: Host, records: MutationRecord[]): void {
  const document = host.element.ownerDocument
  const lost = !host.element.isConnected || records.some((record) =>
    Array.from(record.removedNodes).includes(host.element) || (record.target === document && record.removedNodes.length > 0))
  if (!lost) {
    if (host.modals.length > 0) holdShown(host)
    return
  }
  unwatch(host)
  releaseShown(host)
  host.held.clear()
  for (const lose of Array.from(host.watched)) lose()
}

function watch (realm: LayerRealm, host: Host): void {
  const Observer = realm.MutationObserver
  if (Observer === undefined || host.observer !== undefined) return
  const document = host.element.ownerDocument
  host.observer = new Observer((records) => { check(host, records) })
  host.observer.observe(document, { childList: true })
  host.observer.observe(document.documentElement, { childList: true, attributes: true, attributeFilter: ['style'] })
}

/**
 * Lets Enter, Space, Escape and a click count only when the press began inside `root`: the key or the double click that
 * opened it goes on to whatever it focused or put under the pointer.
 */
function ownPressesOnly (root: HTMLElement): void {
  const began = new Set<string>()
  let pressed = false
  const refuse = (event: Event): void => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  const on = <E extends Event>(type: string, listener: (event: E) => void): void => {
    root.addEventListener(type, listener as (event: Event) => void, true)
  }
  const activates = (key: string): boolean => key === 'Enter' || key === ' '
  on<KeyboardEvent>('keydown', (event) => {
    if (!activates(event.key) && event.key !== 'Escape') return
    if (event.repeat) refuse(event)
    else began.add(event.key)
  })
  on<KeyboardEvent>('keypress', (event) => { if (activates(event.key) && !began.has(event.key)) refuse(event) })
  on<KeyboardEvent>('keyup', (event) => {
    if (activates(event.key) && !began.has(event.key)) refuse(event)
    began.delete(event.key)
  })
  // `detail` counts the presses of one double click: a later one belongs to the first, which may be what opened this.
  on<MouseEvent>('mousedown', (event) => { if (event.detail <= 1) pressed = true })
  // A click with no `detail` is a key's, or a script's or an assistive tool's.
  on<MouseEvent>('click', (event) => { if (event.detail > 0 && !pressed) refuse(event) })
}

function hostOf (realm: LayerRealm): Host {
  const document = realm.document
  if (document?.documentElement == null) throw new Error('page layer: this realm has no document')
  let host = hosts.get(document)
  if (host === undefined) {
    const element = document.createElement('div')
    host = { element, shadow: element.attachShadow({ mode: 'closed' }), sheets: new Map(), modals: [], watched: new Set(), covered: new Set(), held: new Map(), observer: undefined }
    hosts.set(document, host)
    hostElements.add(element)
    adopt(realm, host, BASE_CSS)
  }
  // What the page has just taken is closed before anything new is put in the host.
  if (host.observer !== undefined) check(host, host.observer.takeRecords())
  // An app that rewrote its document took the host with it.
  if (host.element.parentNode !== document.documentElement) document.documentElement.appendChild(host.element)
  return host
}

/** The elements Tab stops on inside `root`, in document order. */
function tabStops (root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE))
    .filter((element) => element.getAttribute('tabindex') !== '-1' && !element.hasAttribute('disabled') && element.closest('[hidden], [inert]') === null)
}

/** Keeps Tab inside `root`: the browser would hand the focus to its own controls past the last element. */
function trapTab (root: HTMLElement, shadow: ShadowRoot, event: KeyboardEvent): void {
  const stops = tabStops(root)
  const from = stops.indexOf(shadow.activeElement as HTMLElement)
  const next = event.shiftKey ? (from <= 0 ? stops.length - 1 : from - 1) : (from + 1) % stops.length
  event.preventDefault()
  const target = stops[next] ?? root
  target.focus()
}

/** Whether a modal of the layer is open in `document`. */
export function modalOpen (document: Document): boolean {
  return (hosts.get(document)?.modals.length ?? 0) > 0
}

/** Calls `tell` each time a modal of the layer is about to be shown in the realm's document. */
export function onModal (realm: LayerRealm, tell: () => void): void {
  hostOf(realm).covered.add(tell)
}

/** Moves the layers opened over `root` to `parent`, each shown as it was: a dialog taken out of the document is no longer modal until it is shown again. */
function lift (root: Element, parent: Node): void {
  for (const child of Array.from(root.children)) {
    if (!child.classList.contains('layer')) continue
    parent.appendChild(child)
    if (child.tagName === 'DIALOG') {
      // Not `close()`, whose event would dismiss it.
      child.removeAttribute('open')
      ;(child as HTMLDialogElement).showModal()
    } else (child as HTMLElement).showPopover?.()
  }
}

export function createPageLayer (realm: LayerRealm, theme: LayerTheme): PageLayer {
  return {
    open (content, { modal, css, onDismiss, onLost }) {
      const host = hostOf(realm)
      const document = host.element.ownerDocument
      if (css !== undefined) adopt(realm, host, css)
      // Before the focus is read: what is closed here gives its focus back, and this modal then returns it there.
      if (modal) for (const tell of Array.from(host.covered)) tell()
      // Focus inside the layer reads as the host from the document, so ask the shadow root first.
      const before = (host.shadow.activeElement ?? document.activeElement) as HTMLElement | null

      const root = document.createElement(modal ? 'dialog' : 'div')
      root.className = 'layer'
      root.tabIndex = -1
      if (!modal) root.setAttribute('popover', 'manual')
      if (content !== undefined) root.appendChild(content)
      const paint = (): void => { root.setAttribute('data-theme', theme.shouldUseDarkColors ? 'dark' : 'light') }
      paint()
      theme.on('updated', paint)

      let open = true
      // A document loses its focused element as another one is focused: the window that has the focus back finds its modal without it.
      let last: HTMLElement | null = null
      const view = realm as { addEventListener?: (type: string, listener: () => void) => void, removeEventListener?: (type: string, listener: () => void) => void }
      const back = (): void => {
        if (host.modals.at(-1) !== root || root.contains(host.shadow.activeElement)) return
        ;(last?.isConnected === true ? last : root).focus({ preventScroll: true })
      }
      if (modal) {
        root.addEventListener('focusin', (event) => { last = event.target as HTMLElement })
        view.addEventListener?.('focus', back)
      }
      const close = (): void => {
        if (!open) return
        open = false
        view.removeEventListener?.('focus', back)
        theme.removeListener('updated', paint)
        const held = root.contains(host.shadow.activeElement) || document.activeElement === null || document.activeElement === document.body
        const at = host.modals.indexOf(root)
        if (at !== -1) host.modals.splice(at, 1)
        // What was opened over it is inside it, and stays up.
        if (root.parentNode !== null) lift(root, root.parentNode)
        if (modal && (root as HTMLDialogElement).open) (root as HTMLDialogElement).close()
        root.remove()
        host.watched.delete(lose)
        if (host.modals.length === 0) releaseShown(host)
        if (host.watched.size === 0) unwatch(host)
        // The focus is given back only where nobody has taken it since.
        if (held && before !== null && before.isConnected) before.focus({ preventScroll: true })
      }

      const lose = (): void => {
        close()
        const tell = onLost ?? (modal ? onDismiss : undefined)
        tell?.()
      }

      ownPressesOnly(root)
      for (const type of OWN_EVENTS) root.addEventListener(type, (event) => { event.stopPropagation() })
      root.addEventListener('keydown', (event) => {
        const key = event as KeyboardEvent
        if (modal && key.key === 'Tab') trapTab(root, host.shadow, key)
        if (key.key === 'Escape' && !key.defaultPrevented) {
          key.preventDefault()
          onDismiss?.()
        }
      })

      const parent = host.modals.at(-1) ?? host.shadow
      parent.appendChild(root)
      if (modal) {
        const dialog = root as HTMLDialogElement
        // Escape is the caller's: the browser's own closing is held back, and told where it happens all the same.
        dialog.addEventListener('cancel', (event) => { event.preventDefault() })
        dialog.addEventListener('close', () => {
          if (!open) return
          close()
          onDismiss?.()
        })
        // Before it is shown: nothing under a hidden root takes the focus.
        holdShown(host)
        dialog.showModal()
        host.modals.push(root)
      } else if (typeof root.showPopover === 'function') {
        root.showPopover()
      }
      const first = root.querySelector<HTMLElement>('[autofocus]') ?? (modal ? tabStops(root)[0] ?? root : undefined)
      first?.focus({ preventScroll: true })
      // A layer that is not a modal and asks for nothing stays as it is when the page takes it.
      if (modal || onLost !== undefined) {
        host.watched.add(lose)
        watch(realm, host)
      }

      return { root, close }
    }
  }
}
