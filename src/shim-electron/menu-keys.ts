// The keys and the pointer a shown menu reads: listeners on the tab's window and on every frame of its document the
// tab can reach, so an accelerator works where the focus is in one. Added when an app first sets a menu, taken off
// when none is set.

export interface MenuKeyListeners {
  /** Before the page's own listeners: the keys of an open menu, and Alt. */
  readonly keydownFirst: (event: KeyboardEvent) => void
  readonly keyup: (event: KeyboardEvent) => void
  /** After the page's own listeners, as Electron runs an accelerator only for a key the page did not take. */
  readonly keydown: (event: KeyboardEvent) => void
  readonly pointerdown: () => void
  readonly blur: () => void
}

export interface MenuKeys {
  listen: (on: boolean) => void
}

type Target = Pick<Window, 'addEventListener' | 'removeEventListener'>

export function createMenuKeys (global: Partial<Target> & { readonly document?: Document | undefined }, listeners: MenuKeyListeners): MenuKeys {
  const attached = new Set<Target>()
  let observer: MutationObserver | undefined

  const bind = (target: Target, on: boolean): void => {
    const method = on ? 'addEventListener' : 'removeEventListener'
    target[method]('keydown', listeners.keydownFirst as EventListener, true)
    target[method]('keyup', listeners.keyup as EventListener, true)
    target[method]('keydown', listeners.keydown as EventListener, false)
    target[method]('pointerdown', listeners.pointerdown, true)
  }

  const add = (target: Target | null | undefined): void => {
    try {
      if (target == null || attached.has(target) || typeof target.addEventListener !== 'function') return
      bind(target, true)
      attached.add(target)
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

  return {
    listen (on) {
      if (on === attached.size > 0 || typeof global.addEventListener !== 'function') return
      const window = global as Target
      if (on) {
        add(window)
        window.addEventListener('blur', listeners.blur)
        frames()
        global.document?.addEventListener('load', loaded, true)
        const Observer = (global as { MutationObserver?: typeof MutationObserver }).MutationObserver
        if (Observer !== undefined && global.document?.documentElement != null) {
          observer = new Observer(frames)
          observer.observe(global.document.documentElement, { subtree: true, childList: true })
        }
        return
      }
      window.removeEventListener('blur', listeners.blur)
      global.document?.removeEventListener('load', loaded, true)
      observer?.disconnect()
      for (const target of attached) {
        try { bind(target, false) } catch { /* its frame is gone */ }
      }
      attached.clear()
    }
  }
}
