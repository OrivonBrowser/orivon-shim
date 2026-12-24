// The keys and the pointer a menu reads: listeners on the tab's window and on every frame of its document the tab can
// reach, so an accelerator works where the focus is in one. Added when an app first sets a menu, taken off when none is
// set. Only the person's own events and the keys `sendInputEvent` sends are heard: one the page's script made presses nothing.

import { isSent } from './input-events.js'

export interface MenuKeyListeners {
  /** Before the page's own listeners: the keys of an open menu, and Alt. `true` asks for `keydown` once the page had the key. */
  readonly keydownFirst: (event: KeyboardEvent) => boolean
  readonly keyup: (event: KeyboardEvent) => void
  /** After the page's own listeners, as Electron runs an accelerator only for a key the page did not take. */
  readonly keydown: (event: KeyboardEvent) => void
  /** A press, at its point in the tab. */
  readonly pointerdown: (x: number, y: number) => void
  /** The pointer's point in the tab, and whether a button is held. */
  readonly pointermove: (x: number, y: number, buttons: number) => void
  /** The pointer left the tab. */
  readonly pointerleave: () => void
  readonly blur: () => void
}

export interface MenuKeys {
  listen: (on: boolean) => void
  /** Also reads `target`, a window that is no frame of the tab's, while it is reading at all. */
  add: (target: Target) => void
}

type Target = Pick<Window, 'addEventListener' | 'removeEventListener'>
type Timer = (run: () => void, ms?: number) => unknown

export function createMenuKeys (global: Partial<Target> & { readonly document?: Document | undefined, setTimeout?: Timer }, listeners: MenuKeyListeners): MenuKeys {
  const attached = new Map<object, () => void>()
  let observer: MutationObserver | undefined

  const bind = (target: Target): (() => void) => {
    const down = (event: KeyboardEvent): void => {
      if (!(event.isTrusted || isSent(event)) || !listeners.keydownFirst(event)) return
      // Added as the event passes here, so it is the last of the window's listeners, after every one of the page's. A
      // page that stops the key before the window is read once the dispatch is over.
      let done = false
      const after = (): void => {
        if (done) return
        done = true
        target.removeEventListener('keydown', after as EventListener)
        listeners.keydown(event)
      }
      target.addEventListener('keydown', after as EventListener)
      ;(global.setTimeout ?? setTimeout)(after, 0)
    }
    const up = (event: KeyboardEvent): void => { if (event.isTrusted || isSent(event)) listeners.keyup(event) }
    const offset = (): { left: number, top: number } => (target as Partial<Window>).frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 }
    const pressed = (event: MouseEvent): void => {
      if (!event.isTrusted) return
      const { left, top } = offset()
      listeners.pointerdown(event.clientX + left, event.clientY + top)
    }
    const moved = (event: MouseEvent): void => {
      if (!event.isTrusted) return
      const { left, top } = offset()
      listeners.pointermove(event.clientX + left, event.clientY + top, event.buttons)
    }
    const all: Array<[string, EventListener]> = [['keydown', down as EventListener], ['keyup', up as EventListener], ['pointerdown', pressed as EventListener], ['mousemove', moved as EventListener]]
    for (const [type, listener] of all) target.addEventListener(type, listener, true)
    return () => { for (const [type, listener] of all) target.removeEventListener(type, listener, true) }
  }

  const add = (target: Target | null | undefined): void => {
    try {
      if (target == null || typeof target.addEventListener !== 'function') return
      // By document: a window keeps its `window` object from one page to the next, and loses the listeners.
      const key = (target as { document?: object }).document ?? target
      if (attached.has(key)) return
      attached.set(key, bind(target))
    } catch {
      // A frame of another origin is out of reach.
    }
  }

  const frames = (): void => {
    for (const frame of Array.from(global.document?.querySelectorAll('iframe') ?? [])) {
      try { add(frame.contentWindow) } catch { /* another origin */ }
    }
  }

  // A frame's window is new with each document it loads.
  const loaded = (event: Event): void => {
    if ((event.target as Node | null)?.nodeName === 'IFRAME') frames()
  }
  const left = (event: Event): void => { if (event.isTrusted) listeners.pointerleave() }

  return {
    add (target) { if (attached.size > 0) add(target) },
    listen (on) {
      if (on === attached.size > 0 || typeof global.addEventListener !== 'function') return
      const window = global as Target
      const root = global.document?.documentElement
      if (on) {
        add(window)
        window.addEventListener('blur', listeners.blur)
        root?.addEventListener('mouseleave', left)
        frames()
        global.document?.addEventListener('load', loaded, true)
        const Observer = (global as { MutationObserver?: typeof MutationObserver }).MutationObserver
        if (Observer !== undefined && root != null) {
          observer = new Observer(frames)
          observer.observe(root, { subtree: true, childList: true })
        }
        return
      }
      window.removeEventListener('blur', listeners.blur)
      root?.removeEventListener('mouseleave', left)
      global.document?.removeEventListener('load', loaded, true)
      observer?.disconnect()
      for (const unbind of attached.values()) {
        try { unbind() } catch { /* its frame is gone */ }
      }
      attached.clear()
    }
  }
}
