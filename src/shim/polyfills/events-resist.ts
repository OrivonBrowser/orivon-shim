// A listener that `stopImmediatePropagation()` of an earlier one does not keep from running: what Node asks its
// `EventTarget` for with `kResistStopPropagation`, for the listeners `events` and `util` add of their own. The platform
// has no such option, so these listeners are noted per target, and `Event.prototype.stopImmediatePropagation` runs the
// ones still to run after it has stopped the event. They run inside that call, where Node's run once the stopper returns.

type Listener = (event: Event) => void
interface Target {
  addEventListener?: (type: string, listener: Listener, options?: object) => void
  removeEventListener?: (type: string, listener: Listener) => void
}

const resisting = new WeakMap<object, Map<Listener, string>>()
let installed = false

/** A listener's throw is reported as the platform reports one, and stops no other. */
function report (error: unknown): void {
  queueMicrotask(() => { throw error })
}

function install (): void {
  if (installed || typeof Event !== 'function') return
  installed = true
  const native = Event.prototype.stopImmediatePropagation
  // A method of an object literal has the name and the length of the one it stands for.
  const { stopImmediatePropagation } = {
    stopImmediatePropagation (this: Event): void {
      Reflect.apply(native, this, [])
      const target = this.currentTarget
      const listeners = target === null ? undefined : resisting.get(target)
      if (listeners === undefined) return
      for (const [listener, type] of [...listeners]) {
        if (type !== this.type) continue
        try { Reflect.apply(listener, target, [this]) } catch (error) { report(error) }
      }
    }
  }
  Event.prototype.stopImmediatePropagation = stopImmediatePropagation
}

/** Runs `listener` once, on the next `type` event of `target`, stopped or not; the result takes it off. */
export function addResistingListener (signal: object, type: string, listener: Listener): () => void {
  install()
  const listeners = resisting.get(signal) ?? new Map<Listener, string>()
  resisting.set(signal, listeners)
  const remove = (): void => {
    listeners.delete(once)
    ;(signal as Target).removeEventListener?.(type, once)
  }
  const once = function (this: unknown, event: Event): void {
    if (!listeners.has(once)) return
    remove()
    Reflect.apply(listener, this, [event])
  }
  listeners.set(once, type)
  ;(signal as Target).addEventListener!(type, once, { once: true })
  return remove
}
