// What `child.send(message, handle)` reads of a socket or a server, and how the other end makes one. A forked child
// holds a copy of `net` of its own beside its runtime's, so everything here is found by a registered symbol, never by
// `instanceof`.

/** On a prototype: which of Node's handle types the object is (`net.Socket`, `net.Server`, `dgram.Socket`). */
export const kHandleType: unique symbol = Symbol.for('orivon-node-shim.handle-type')

/** On a server or a datagram socket: its share with another process, which takes its turn at what arrives. */
export const kShare: unique symbol = Symbol.for('orivon-node-shim.share')

/** On a server or a datagram socket: takes a handle made elsewhere as its own, listening or bound at once. */
export const kAdopt: unique symbol = Symbol.for('orivon-node-shim.adopt')

/** On an accepted socket: takes it off its server's count of connections. */
export const kRelease: unique symbol = Symbol.for('orivon-node-shim.release')

/**
 * On a socket: what tells it that its connection failed, which destroys it. A socket given to another process, whose
 * `destroy` leaves the connection alone, keeps this way to hear of it.
 */
export const kFailed: unique symbol = Symbol.for('orivon-node-shim.connection-failed')

export type HandleType = 'net.Socket' | 'net.Server' | 'dgram.Socket'

type Classes = Partial<Record<HandleType, unknown>>

const CLASSES = Symbol.for('orivon-node-shim.handle-classes')

/**
 * Publishes a class a handle is received as. The last copy to load wins: the app's own, which loads after the
 * runtime's, so a received handle is `instanceof` the class the app imported.
 */
export function registerHandleClass (type: HandleType, made: { prototype: object }): void {
  // orivon:locked-global -- a mark on the prototype of a shim class, which is no page global
  Object.defineProperty(made.prototype, kHandleType, { value: type, configurable: true })
  const slot = globalThis as unknown as Record<symbol, Classes | undefined>
  const classes = slot[CLASSES] ?? {}
  classes[type] = made
  slot[CLASSES] = classes
}

export function handleClass<T> (type: HandleType, own: T): T {
  return ((globalThis as unknown as Record<symbol, Classes | undefined>)[CLASSES]?.[type] as T | undefined) ?? own
}
