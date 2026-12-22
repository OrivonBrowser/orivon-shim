// What a handle of the shim's I/O keeps: the context it was made in, which every callback of it runs in, as a resource
// of libuv keeps it in Node. While a hook is enabled the handle is a resource of its own, under Node's provider name
// (async_hooks' `asyncWrapProviders` lists them).

import { carrier } from './carrier.js'

export interface Held {
  /** Runs `fn` as the handle's callback: in its context, with the hooks told `before` and `after`. */
  readonly run: <R>(fn: () => R) => R
  /** The handle is gone: the hooks are told `destroy`, once. */
  readonly end: () => void
}

export function held (type: string, resource: object = {}): Held {
  const made = carrier.born(type, resource)
  // With no hook enabled `born` answers the running frame itself, which is no resource to destroy.
  let live = made !== carrier.current()
  return {
    run: (fn) => carrier.scoped(made, fn),
    end () {
      if (!live) return
      live = false
      carrier.bridge?.destroy(made.asyncId)
    }
  }
}
