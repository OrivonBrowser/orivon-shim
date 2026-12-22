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
}

export interface LayerOptions {
  /** Takes the pointer and the keys from the page behind, and holds the focus. */
  readonly modal: boolean
  /** Rules for this content, inside the shadow root. A `<style>` element would be dropped by a page's policy. */
  readonly css?: string
  /** The person pressed Escape, or the browser closed it. The layer stays open until `close` unless the browser closed it. */
  readonly onDismiss?: () => void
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
}

/** One host for each document, whoever asked. */
const hosts = new WeakMap<Document, Host>()

function adopt (realm: LayerRealm, host: Host, css: string): void {
  const Sheet = realm.CSSStyleSheet
  if (Sheet === undefined || host.sheets.has(css)) return
  const sheet = new Sheet()
  sheet.replaceSync(css)
  host.sheets.set(css, sheet)
  host.shadow.adoptedStyleSheets = [...host.sheets.values()]
}

function hostOf (realm: LayerRealm): Host {
  const document = realm.document
  if (document?.documentElement == null) throw new Error('page layer: this realm has no document')
  let host = hosts.get(document)
  if (host === undefined) {
    const element = document.createElement('div')
    host = { element, shadow: element.attachShadow({ mode: 'closed' }), sheets: new Map(), modals: [] }
    hosts.set(document, host)
    adopt(realm, host, BASE_CSS)
  }
  // An app that rewrote its document took the host with it.
  if (!host.element.isConnected) document.documentElement.appendChild(host.element)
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

export function createPageLayer (realm: LayerRealm, theme: LayerTheme): PageLayer {
  return {
    open (content, { modal, css, onDismiss }) {
      const host = hostOf(realm)
      const document = host.element.ownerDocument
      if (css !== undefined) adopt(realm, host, css)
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
      const close = (): void => {
        if (!open) return
        open = false
        theme.removeListener('updated', paint)
        const held = root.contains(host.shadow.activeElement) || document.activeElement === null || document.activeElement === document.body
        const at = host.modals.indexOf(root)
        if (at !== -1) host.modals.splice(at, 1)
        if (modal && (root as HTMLDialogElement).open) (root as HTMLDialogElement).close()
        root.remove()
        // The focus is given back only where nobody has taken it since.
        if (held && before !== null && before.isConnected) before.focus({ preventScroll: true })
      }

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
        dialog.showModal()
        host.modals.push(root)
      } else if (typeof root.showPopover === 'function') {
        root.showPopover()
      }
      const first = root.querySelector<HTMLElement>('[autofocus]') ?? (modal ? tabStops(root)[0] ?? root : undefined)
      first?.focus({ preventScroll: true })

      return { root, close }
    }
  }
}
