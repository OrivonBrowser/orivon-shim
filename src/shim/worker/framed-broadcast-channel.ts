// `worker_threads.BroadcastChannel`'s listeners run in the context the channel was made in, as Node's do: the platform
// delivers to them from its own event, which has none. Each listener is handed to the platform behind one of its own
// that enters that context.

import { handleFrame, type HandleFrame } from '../async-context/handle-frame.js'

type Listener = EventListenerOrEventListenerObject
type Handler = ((this: BroadcastChannel, event: MessageEvent) => unknown) | null

export function framedBroadcastChannel (Base: typeof BroadcastChannel): typeof BroadcastChannel {
  return class BroadcastChannel extends Base {
    readonly #frame: HandleFrame = handleFrame('MESSAGEPORT', this)
    readonly #framed = new WeakMap<object, (event: Event) => void>()
    readonly #handlers = new Map<string, Handler>()

    #inFrame (listener: Listener): Listener {
      if (typeof listener !== 'function' && typeof listener?.handleEvent !== 'function') return listener
      let framed = this.#framed.get(listener)
      if (framed === undefined) {
        framed = (event: Event) => {
          this.#frame.run(() => { if (typeof listener === 'function') listener.call(this, event); else listener.handleEvent(event) })
        }
        this.#framed.set(listener, framed)
      }
      return framed
    }

    override addEventListener (type: string, listener: Listener, options?: boolean | AddEventListenerOptions): void {
      super.addEventListener(type, this.#inFrame(listener), options)
    }

    override removeEventListener (type: string, listener: Listener, options?: boolean | EventListenerOptions): void {
      super.removeEventListener(type, (typeof listener === 'function' || typeof listener === 'object') && listener !== null ? this.#framed.get(listener) ?? listener : listener, options)
    }

    override get onmessage (): Handler { return this.#handlers.get('message') ?? null }
    override set onmessage (handler: Handler) {
      this.#handlers.set('message', typeof handler === 'function' ? handler : null)
      super.onmessage = typeof handler === 'function' ? (event) => { this.#frame.run(() => handler.call(this, event)) } : null
    }

    override get onmessageerror (): Handler { return this.#handlers.get('messageerror') ?? null }
    override set onmessageerror (handler: Handler) {
      this.#handlers.set('messageerror', typeof handler === 'function' ? handler : null)
      super.onmessageerror = typeof handler === 'function' ? (event) => { this.#frame.run(() => handler.call(this, event)) } : null
    }

    override close (): void {
      super.close()
      this.#frame.end()
    }
  }
}
