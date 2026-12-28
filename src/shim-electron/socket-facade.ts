// The object a page holds for a WebSocket that `session.webRequest` hears (`socket-hooks.ts`): a `WebSocket` of the
// page before there is a socket behind it. It is `CONNECTING` until that socket, made once the app's listeners have
// answered, opens, then follows it. It has the page's `WebSocket.prototype`, so `instanceof`, the constants and a
// subclass hold; that prototype's members answer for it, and as before for every other socket.

interface EventClasses {
  readonly EventTarget?: typeof EventTarget
  readonly Event?: typeof Event
  readonly MessageEvent?: typeof MessageEvent
  readonly CloseEvent?: typeof CloseEvent
}

export type SocketRealm = EventClasses & { WebSocket?: unknown }

type Handler = ((this: unknown, event: Event) => unknown) | null
type Name = 'open' | 'error' | 'close' | 'message'

interface State {
  readyState: 0 | 1 | 2 | 3
  readonly url: string
  inner: WebSocket | undefined
  binaryType: BinaryType
  /** Bytes a `send` after the close was given, which the browser counts and never writes. */
  unsent: number
  readonly handlers: Partial<Record<Name, { handler: Handler, listener: (event: Event) => void }>>
  /** What closing a socket that is still connecting does. */
  abort: () => void
}

const states = new WeakMap<object, State>()
const patched = new WeakSet<object>()

const sizeOf = (data: unknown): number => typeof data === 'string'
  ? new TextEncoder().encode(data).length
  : (data as { byteLength?: number, size?: number } | null | undefined)?.byteLength ?? (data as { size?: number } | null | undefined)?.size ?? 0

/** What `close(code, reason)` refuses, as the browser does. */
function checkClose (code: unknown, reason: unknown): void {
  const number = Number(code)
  if (code !== undefined && number !== 1000 && !(number >= 3000 && number <= 4999)) {
    throw new DOMException(`Failed to execute 'close' on 'WebSocket': The code must be either 1000, or between 3000 and 4999. ${String(number)} is neither.`, 'InvalidAccessError')
  }
  if (reason !== undefined && new TextEncoder().encode(String(reason)).length > 123) {
    throw new DOMException('Failed to execute \'close\' on \'WebSocket\': The message must not be greater than 123 bytes.', 'SyntaxError')
  }
}

/** The members of `WebSocket.prototype` as they answer for a socket of this file. */
const MEMBERS: Record<string, PropertyDescriptor> = {
  url: { get (this: object) { return states.get(this)!.url } },
  readyState: { get (this: object) { const state = states.get(this)!; return state.readyState === 1 ? state.inner!.readyState : state.readyState } },
  protocol: { get (this: object) { return states.get(this)!.inner?.protocol ?? '' } },
  extensions: { get (this: object) { return states.get(this)!.inner?.extensions ?? '' } },
  bufferedAmount: { get (this: object) { const state = states.get(this)!; return (state.inner?.bufferedAmount ?? 0) + state.unsent } },
  binaryType: {
    get (this: object) { return states.get(this)!.binaryType },
    set (this: object, value: unknown) {
      const state = states.get(this)!
      if (value !== 'blob' && value !== 'arraybuffer') return
      state.binaryType = value
      if (state.inner !== undefined) state.inner.binaryType = value
    }
  },
  send: {
    value: function send (this: object, data: unknown): void {
      const state = states.get(this)!
      if (arguments.length === 0) throw new TypeError('Failed to execute \'send\' on \'WebSocket\': 1 argument required, but only 0 present.')
      if (state.readyState === 0) throw new DOMException('Failed to execute \'send\' on \'WebSocket\': Still in CONNECTING state.', 'InvalidStateError')
      if (state.inner === undefined || state.readyState !== 1) state.unsent += sizeOf(data)
      else state.inner.send(data as string)
    }
  },
  close: {
    value: function close (this: object, code?: number, reason?: string): void {
      const state = states.get(this)!
      if (state.readyState === 1) { state.inner!.close(code, reason); return }
      checkClose(code, reason)
      if (state.readyState !== 0) return
      state.readyState = 2
      state.abort()
    }
  }
}

for (const name of ['open', 'error', 'close', 'message'] as const) {
  MEMBERS[`on${name}`] = {
    get (this: object) { return states.get(this)!.handlers[name]?.handler ?? null },
    set (this: EventTarget, value: unknown) {
      const state = states.get(this)!
      const slot = state.handlers[name]
      const handler = typeof value === 'function' ? value as Handler : null
      if (handler === null) {
        if (slot !== undefined) this.removeEventListener(name, slot.listener)
        delete state.handlers[name]
      } else if (slot !== undefined) slot.handler = handler
      else {
        // As the browser's: the handler keeps the place it first took among the listeners.
        const made = { handler, listener: (event: Event): void => { made.handler?.call(this, event) } }
        state.handlers[name] = made
        this.addEventListener(name, made.listener)
      }
    }
  }
}

/** `key` of `prototype` or of what it inherits from. */
function descriptorOf (prototype: object, key: string): PropertyDescriptor | undefined {
  for (let at: object | null = prototype; at !== null; at = Object.getPrototypeOf(at) as object | null) {
    const found = Object.getOwnPropertyDescriptor(at, key)
    if (found !== undefined) return found
  }
  return undefined
}

/** Has each member of `prototype` answer for a socket of this file, and as it did for any other. */
function patch (prototype: object): void {
  if (patched.has(prototype)) return
  patched.add(prototype)
  for (const [key, ours] of Object.entries(MEMBERS)) {
    const native = descriptorOf(prototype, key)
    const pick = (own: Function | undefined, other: Function | undefined): Function => function (this: object, ...args: unknown[]): unknown {
      const chosen = states.has(this) ? own : other
      return chosen === undefined ? undefined : Reflect.apply(chosen, this, args)
    }
    const made: PropertyDescriptor = ours.value !== undefined
      ? { value: pick(ours.value as Function, native?.value as Function | undefined), writable: true, enumerable: true, configurable: true }
      : { get: pick(ours.get, native?.get) as () => unknown, ...ours.set === undefined ? {} : { set: pick(ours.set, native?.set) as (value: unknown) => void }, enumerable: true, configurable: true }
    if (ours.value !== undefined) {
      const method = made.value as Function
      // orivon:locked-global -- `method` is the function made above, never a page global, and `name` stays configurable
      Object.defineProperty(method, 'name', { value: key, configurable: true })
    }
    // orivon:locked-global -- `prototype` is a WebSocket class's prototype, never a page global, and each descriptor is configurable
    Object.defineProperty(prototype, key, made)
  }
}

export interface Facade {
  readonly socket: object
  /** Follows `inner` from now on: its events are told as this socket's, once `before` of each has run. */
  follow: (inner: WebSocket, before?: (name: Name, event: Event) => void) => void
  /** Ends a socket that never got one behind it, as the browser fails one: `error`, then `close` 1006, in a later task. */
  fail: () => void
}

/** A socket of `newTarget` (a page's `WebSocket`, or a subclass) for `url`, which `abort` stops while it is connecting. */
export function createFacade (realm: SocketRealm, newTarget: Function, url: string, abort: () => void): Facade {
  patch((newTarget as { prototype: object }).prototype)
  const socket = Reflect.construct(realm.EventTarget ?? EventTarget, [], newTarget) as EventTarget
  const state: State = { readyState: 0, url, inner: undefined, binaryType: 'blob', unsent: 0, handlers: {}, abort: () => { abort(); fail() } }
  states.set(socket, state)

  const tell = (event: Event): void => { socket.dispatchEvent(event) }
  const event = (type: string): Event => new (realm.Event ?? Event)(type)
  const closed = (init: CloseEventInit): void => {
    state.readyState = 3
    const Class = realm.CloseEvent ?? (globalThis as { CloseEvent?: typeof CloseEvent }).CloseEvent
    tell(Class === undefined ? Object.assign(event('close'), init) : new Class('close', init))
  }
  let failed = false
  function fail (): void {
    if (failed || state.inner !== undefined) return
    failed = true
    setTimeout(() => {
      tell(event('error'))
      closed({ code: 1006, reason: '', wasClean: false })
    }, 0)
  }

  return {
    socket,
    fail,
    follow (inner, before) {
      // A close that came while the listeners were still answering has ended this socket already.
      if (failed) { inner.close(); return }
      state.inner = inner
      inner.binaryType = state.binaryType
      const Message = realm.MessageEvent ?? MessageEvent
      inner.addEventListener('open', (from) => {
        // Closed while it was connecting: the page is never told it opened.
        if (state.readyState !== 0) { inner.close(); return }
        before?.('open', from)
        state.readyState = 1
        tell(event('open'))
      })
      inner.addEventListener('message', (from) => {
        const { data, origin } = from as MessageEvent
        tell(new Message('message', { data, origin }))
      })
      inner.addEventListener('error', (from) => {
        before?.('error', from)
        tell(event('error'))
      })
      inner.addEventListener('close', (from) => {
        before?.('close', from)
        const { code, reason, wasClean } = from as CloseEvent
        closed({ code, reason, wasClean })
      })
    }
  }
}
