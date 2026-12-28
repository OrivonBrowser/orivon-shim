// A marked `AbortSignal` (`../transferable-signal.ts`) across a web channel, which cannot carry one. As Node does, a
// signal that has not aborted gets a channel of its own: the other end of it travels in the transfer list, the abort and
// its reason are posted into it, and the signal made at the far end aborts when they arrive. An aborted one travels as
// its reason. On the wire a signal is a plain object under `WIRE`, which is turned back into an `AbortSignal` on arrival.
//
// A value is walked the way ports are (`deep-map.ts`): a signal in plain objects, arrays, Maps and Sets, at any depth.

import { anySignalMarked, isAbortSignal, isTransferableAbortSignal, markTransferableAbortSignal } from '../transferable-signal.js'
import { asWire, mapDeep } from './deep-map.js'

const WIRE = 'orivon:abort-signal'

interface Wire { readonly aborted: boolean, readonly reason?: unknown, readonly port?: MessagePort }
type Packed = Record<typeof WIRE, Wire>

/** A message and its transfer list as the platform takes them; `commit` once the post is made. */
export interface Carried {
  readonly value: unknown
  readonly list: unknown[]
  /** Starts telling the far ends when these signals abort. A post that threw leaves every signal as it was. */
  commit: () => void
}

const nothing = (): void => {}

const refusedTransfer = (message: string): DOMException => new DOMException(message, 'DataCloneError')

/**
 * Replaces each signal of `list`, and the same signal wherever `value` holds it, with what the platform can carry.
 * Throws Node's `DataCloneError` for a signal that is named twice, is listed unmarked, or is in `value` and not listed.
 */
export function carrySignals (value: unknown, list: readonly unknown[]): Carried {
  if (!anySignalMarked() && !list.some(isAbortSignal)) return { value, list: list as unknown[], commit: nothing }
  const packed = new Map<object, Packed>()
  const carried: unknown[] = []
  const listening: Array<() => void> = []
  for (const item of list) {
    if (!isAbortSignal(item)) { carried.push(item); continue }
    if (!isTransferableAbortSignal(item)) throw refusedTransfer('Found invalid value in transferList.')
    if (packed.has(item)) throw refusedTransfer('Transfer list contains duplicate AbortSignal')
    if (item.aborted) { packed.set(item, asWire({ [WIRE]: { aborted: true, reason: item.reason } })); continue }
    const { port1, port2 } = new MessageChannel()
    // Where the platform's ports hold a process open (Node), these must not: nothing else waits for them.
    ;(port1 as { unref?: () => void }).unref?.()
    packed.set(item, asWire({ [WIRE]: { aborted: false, port: port2 } }))
    carried.push(port2)
    listening.push(() => {
      item.addEventListener('abort', () => {
        port1.postMessage(item.reason)
        port1.close()
      }, { once: true })
    })
  }
  const out = mapDeep(value, (item) => {
    if (!isTransferableAbortSignal(item)) return item
    const wire = packed.get(item as object)
    if (wire === undefined) throw refusedTransfer('Object that needs transfer was found in message but not listed in transferList')
    return wire
  })
  return { value: out, list: carried, commit: () => { for (const listen of listening) listen() } }
}

/** One signal for each wire object, however many times a walk meets it. */
const made = new WeakMap<object, AbortSignal>()

/** The signal a received wire object stands for; any other value unchanged. */
export function receivedSignal (item: unknown): unknown {
  if (typeof item !== 'object' || item === null || !Object.prototype.hasOwnProperty.call(item, WIRE)) return item
  const wire = (item as Packed)[WIRE]
  if (wire === null || typeof wire !== 'object' || (wire.aborted !== true && !(wire.port instanceof MessagePort))) return item
  const known = made.get(item)
  if (known !== undefined) return known
  const controller = new AbortController()
  made.set(item, controller.signal)
  markTransferableAbortSignal(controller.signal)
  if (wire.aborted) {
    controller.abort(wire.reason)
  } else {
    const port = wire.port as MessagePort
    port.onmessage = (event: MessageEvent) => {
      controller.abort(event.data)
      port.close()
    }
    ;(port as { unref?: () => void }).unref?.()
  }
  return controller.signal
}
