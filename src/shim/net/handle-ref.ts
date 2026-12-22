// What `ref()` and `unref()` of a socket or a server reach: the reference a handle holds on a forked child or a thread,
// which ends on its own once nothing holds it, as Node's event loop does. A page runs until it is closed, so there a
// handle holds nothing and both do nothing. A Worker's handles take their reference in `worker/orivon-client.ts`.

import { FORK_LIVENESS_SYMBOL } from '../worker/symbols.js'

/** On a handle: takes (`true`) or gives back (`false`) its reference. `Symbol.for`, as a built runtime holds copies of this module. */
export const kHandleRef: unique symbol = Symbol.for('orivon-node-shim.handle-ref')

interface Liveness { ref: () => void, unref: () => void }

export function holdHandle (handle: object, held: boolean): void {
  (handle as { [kHandleRef]?: (held: boolean) => void })[kHandleRef]?.(held)
}

/** One handle's reference on `liveness`: held until the handle is unref'd or `release` is called, once it has closed. */
export function trackHandle (liveness: Liveness | undefined): { set: (held: boolean) => void, release: () => void } {
  let held = true
  let open = true
  liveness?.ref()
  return {
    set: (want) => {
      if (want === held) return
      held = want
      if (!open) return
      if (want) liveness?.ref()
      else liveness?.unref()
    },
    release: () => {
      if (!open) return
      open = false
      if (held) liveness?.unref()
    }
  }
}

/** This realm's own liveness, for a handle that no `orivon.*` call made (a local path's server). */
export function ownLiveness (): Liveness | undefined {
  return (globalThis as unknown as Record<symbol, Liveness | undefined>)[FORK_LIVENESS_SYMBOL]
}
