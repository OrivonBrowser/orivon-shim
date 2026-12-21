// `worker_threads.moveMessagePortToContext(port, contextifiedObject)`: the channel of `port` handed to a port that belongs
// to a `vm` context, as Node's native one is. What Node returns is a bare port, not an EventEmitter and not an
// EventTarget: it has `postMessage`, `start`, `close`, `ref`, `unref` and `hasRef`, and it delivers by calling its own
// `onmessage` property (after `start()`) with an event of four own fields, `data`, `target`, `type` and `ports`. The
// port it was made from goes quiet: it sends and delivers nothing and closes nothing the other end can see.
//
// A context here is a scope in the page's own realm (vm-context.ts), so a message is the structured clone the page
// makes, with the page's own prototypes, which are the ones the context's code sees; Node re-creates it in the
// context's own realm. A port that rides in a message surfaces as one of these ports wherever a structured clone finds
// it (deep-map.ts: plain objects, arrays, Maps and Sets), once for each channel, and `ports` lists them; a port named
// only in the transfer list, with no place in the data, is not told of in `ports`. The channel itself is the wrapper of
// ../worker/node-port.ts, which keeps the queue the delivery reads and `receiveMessageOnPort` reads too.

import { codedError } from '../node-errors.js'
import { mapDeep } from '../worker/deep-map.js'
import { NodeMessagePort, standInFor, wrapperOf } from '../worker/node-port.js'
import { isRegisteredContext } from './vm-registry.js'

type Handler = ((event: ContextMessageEvent) => void) | null | undefined

/** What a context's `onmessage` is called with: four own fields in Node's order. */
class ContextMessageEvent {
  readonly data: unknown
  readonly target: unknown
  readonly type: string
  readonly ports: readonly unknown[]

  constructor (data: unknown, target: unknown, type: string, ports: readonly unknown[]) {
    this.data = data
    this.target = target
    this.type = type
    this.ports = ports
  }
}

// Kept under Node's names: a bundle renames a class whose name another module of the bundle already holds.
Object.defineProperty(ContextMessageEvent, 'name', { value: 'MessageEvent', configurable: true })

/** The channel a port stands on; a method called on an object that is no such port is refused as Node's native one is. */
function channelOf (port: object): NodeMessagePort {
  const channel = wrapperOf(port)
  if (channel === undefined) throw new TypeError('Illegal invocation')
  return channel
}

/**
 * The ports of a context that were moved on: Node's native port still answers `hasRef()` with `true` there, whatever it
 * was. One set for every copy of this module in a realm, since the copy that moves a port is not always the one that made it.
 */
const MOVED_ON_SYMBOL = Symbol.for('orivon.vm-port.moved-on')
const movedOn = ((globalThis as Record<symbol, WeakSet<object> | undefined>)[MOVED_ON_SYMBOL] ??= new WeakSet()) as WeakSet<object>

/** What Node's port inherits from its handle: closing and the reference that keeps a process alive. */
class HandleWrap {
  close (): void { channelOf(this).close() }
  hasRef (): boolean { return movedOn.has(this) || channelOf(this).hasRef() }
  ref (): void { channelOf(this).ref() }
  unref (): void { channelOf(this).unref() }
}

Object.defineProperty(HandleWrap, 'name', { value: 'HandleWrap', configurable: true })

/** The ports whose delivery has been started. */
const started = new WeakSet<object>()

/** One message to the port's `onmessage` or `onmessageerror`, if it is a function: any other value drops the message, as Node's does. */
function deliver (port: ContextMessagePort, value: unknown, type: 'message' | 'messageerror'): void {
  // The walk asks about a port more than once, so each channel is given one port of the context, the same each time.
  const made = new Map<object, ContextMessagePort>()
  const data = type === 'message'
    ? mapDeep(value, (item) => {
      if (!(item instanceof NodeMessagePort)) return item
      let converted = made.get(item)
      if (converted === undefined) made.set(item, converted = new ContextMessagePort(item))
      return converted
    })
    : value
  const handler = (type === 'message' ? port.onmessage : port.onmessageerror) as Handler
  if (typeof handler === 'function') handler.call(port, new ContextMessageEvent(data, port, type, [...made.values()]))
}

/** The port `moveMessagePortToContext` returns. */
export class ContextMessagePort extends HandleWrap {
  declare onmessage?: Handler
  declare onmessageerror?: Handler

  constructor (channel: NodeMessagePort) {
    super()
    standInFor(this, channel)
  }

  postMessage (...args: unknown[]): void {
    if (args.length === 0) throw codedError(TypeError, 'ERR_MISSING_ARGS', 'Not enough arguments to MessagePort.postMessage')
    channelOf(this).postMessage(args[0], args[1] as readonly unknown[] | undefined)
  }

  /** Starts delivery, which nothing else does: assigning `onmessage` is not enough. */
  start (): void {
    if (started.has(this)) return
    started.add(this)
    const channel = channelOf(this)
    channel.on('message', (value: unknown) => { deliver(this, value, 'message') })
    channel.on('messageerror', (value: unknown) => { deliver(this, value, 'messageerror') })
  }
}

/**
 * What a script reaches as `port.constructor`. Node's native class cannot be called or constructed from script, and a
 * port made here from anything a script passes would be one the registry takes for a channel's own, so the class above
 * stays out of reach: its prototype's `constructor` is this function, which refuses every call, `class extends` included.
 */
function ContextMessagePortConstructor (): never {
  throw codedError(TypeError, 'ERR_CONSTRUCT_CALL_INVALID', 'Constructor cannot be called')
}
ContextMessagePortConstructor.prototype = ContextMessagePort.prototype
// orivon:locked-global -- the prototype of a port of a context, which keeps the attributes its `constructor` already has; no page global
Object.defineProperty(ContextMessagePort.prototype, 'constructor', { value: ContextMessagePortConstructor })
// Kept under Node's name: a bundle renames a function whose name another module of the bundle already holds.
Object.defineProperty(ContextMessagePortConstructor, 'name', { value: 'MessagePort', configurable: true })

/**
 * `moveMessagePortToContext(port, contextifiedObject)`: the port Node documents, over the channel `port` held. Checks
 * in Node's order: the port, the context, then that the port is open.
 */
export function moveMessagePortToContext (...args: unknown[]): ContextMessagePort {
  const [port, contextifiedObject] = args
  const channel = wrapperOf(port)
  if (channel === undefined) throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "port" argument must be a MessagePort instance')
  if (!isRegisteredContext(contextifiedObject)) throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Invalid context argument')
  const moved = channel.detach()
  if (moved === undefined) throw codedError(Error, 'ERR_CLOSED_MESSAGE_PORT', 'Cannot send data on closed MessagePort')
  // A port of a context is not itself a wrapper: it stands for one (a port of any copy of this module).
  if (!(port instanceof NodeMessagePort)) movedOn.add(port as object)
  return new ContextMessagePort(moved)
}

// Kept under Node's name, as the classes above are: a bundle renames a function whose name another module holds.
Object.defineProperty(moveMessagePortToContext, 'name', { value: 'moveMessagePortToContext', configurable: true })
