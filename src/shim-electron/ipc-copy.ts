// How a message on the IPC bus is copied: every argument and answer `ipc.ts` carries, in one realm as across two, as
// Electron serializes a message with the structured clone algorithm in the sender and the receiver gets a copy of its
// own.
//
// The copy is the receiver realm's own `structuredClone`, made from the sender's values at the send, so the receiver
// gets objects of its own classes. That is the algorithm Electron runs: an instance of a class arrives as a plain
// object of its own enumerable data, its prototype and methods gone; a `Buffer` as a `Uint8Array` (a view keeps its
// offset into a copy of the whole buffer it views); another typed array, an `ArrayBuffer`, a `Map`, a `Set`, a `Date`,
// a `RegExp` and a boxed primitive as theirs; an error as an error of the standard class its `name` gives (`Error` for
// any other), with its message, its stack and its `cause`, and no other property; what two arguments share, and a
// cycle, kept. A function, a promise, a symbol, a weak collection and a proxy it cannot copy. Beyond what a page's
// `structuredClone` refuses, Electron's IPC also refuses every object of the platform (a `Blob`, a `File`, an
// `ImageBitmap`, a `DOMMatrix`, a DOM node), because its main process has no such classes to make one of, and a
// `SharedArrayBuffer`: so does this copy, before the clone, by the class that made each object a message holds. What
// it refuses throws Electron's error as a plain `Error` of the sender's realm.

import type { RealmGlobal } from './seams.js'

/** One message's values: its arguments, and the ports it moves. Copied as one value, so arguments that share an object still share it. */
export interface Packet { readonly args: readonly unknown[], readonly ports: readonly unknown[] }

/** Electron's error for a value it cannot copy: what a page sends or answers, and what `webContents.postMessage` sends. */
export const NOT_CLONED = 'An object could not be cloned.'
/** Electron's error for what `webContents.send` and `event.reply` cannot copy. */
export const NOT_SERIALIZED = 'Failed to serialize arguments'

type Clone = (value: unknown, options: { transfer: unknown[] }) => unknown

/** The `structuredClone` of `realm`, which makes objects of that realm; this realm's own where it has none. */
function clonerOf (realm: RealmGlobal | undefined): Clone {
  const clone = realm?.structuredClone as Clone | undefined
  // A page only shown in the tab stands here as an object that is no realm, which the browser's own function refuses as its `this`.
  return clone === undefined ? structuredClone as Clone : (value, options) => clone.call(realm, value, options)
}

/** A plain `Error` of `realm` with `message`: of this realm where it has no `Error` of its own. */
function errorOf (realm: RealmGlobal | undefined, message: string): Error {
  const Made = (realm as { Error?: ErrorConstructor } | undefined)?.Error
  return typeof Made === 'function' ? new Made(message) : new Error(message)
}

/**
 * `packet` as the realm `to` holds it, its ports moved: Electron's copy of a message. What Electron refuses throws
 * `failure` as an `Error` of the realm `from`, the sender's, and nothing of the message is copied.
 */
export function copyPacket (packet: Packet, to: RealmGlobal | undefined, from: RealmGlobal | undefined, failure: string): Packet {
  const clone = clonerOf(to)
  let copy: Packet | undefined
  try {
    if (!holdsRefused(packet.args, new Set())) copy = clone(packet, { transfer: [...packet.ports] }) as Packet
  } catch {
    // The clone refused a value: a function, a promise, a symbol, a weak collection, a proxy.
  }
  if (copy === undefined) throw errorOf(from, failure)
  return copy
}

// ---- What Electron refuses beyond a page's structured clone

/** The classes of the language, whose objects the structured clone itself copies or refuses. */
const LANGUAGE = new Set([
  'Object', 'Array', 'Function', 'Boolean', 'Number', 'String', 'BigInt', 'Symbol', 'Date', 'RegExp', 'Map', 'Set', 'WeakMap',
  'WeakSet', 'WeakRef', 'FinalizationRegistry', 'Promise', 'ArrayBuffer', 'DataView', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray',
  'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float16Array', 'Float32Array', 'Float64Array', 'BigInt64Array',
  'BigUint64Array', 'Error', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError', 'AggregateError',
  'SuppressedError'
])

const { getPrototypeOf } = Reflect
const tagOf = (value: object): string => Object.prototype.toString.call(value)
const isNative = (value: unknown): value is { name: string } => typeof value === 'function' &&
  /\{\s*\[native code\]\s*\}$/.test(Function.prototype.toString.call(value))

/**
 * The name of the first class up `value`'s chain of prototypes whose constructor is the engine's own code: `Object`
 * for a plain object and for an instance of a class the page wrote, `Map` for a `Map`, `Blob` for a `Blob`.
 */
function engineClassOf (value: object): string {
  for (let at = getPrototypeOf(value); at !== null; at = getPrototypeOf(at)) {
    const made = Object.getOwnPropertyDescriptor(at, 'constructor')?.value as unknown
    if (isNative(made)) return made.name
  }
  return 'Object'
}

/** The value of each own enumerable property of `value` that holds one: a getter is not called. */
function* ownValues (value: object): Generator<unknown> {
  for (const key of Object.keys(value)) {
    const found = Object.getOwnPropertyDescriptor(value, key)
    if (found !== undefined && 'value' in found) yield found.value
  }
}

/**
 * Whether `value` holds, at any depth the structured clone reaches, an object Electron's IPC refuses and a page's
 * clone would copy: an object of the platform, or a `SharedArrayBuffer` or a view of one. A proxy is read through.
 */
function holdsRefused (value: unknown, seen: Set<object>): boolean {
  if (typeof value !== 'object' || value === null || seen.has(value)) return false
  seen.add(value)
  try {
    const made = engineClassOf(value)
    if (!LANGUAGE.has(made)) return true
    if (ArrayBuffer.isView(value)) return tagOf(value.buffer) === '[object SharedArrayBuffer]'
    if (Array.isArray(value) || made === 'Object') {
      for (const part of ownValues(value)) if (holdsRefused(part, seen)) return true
    } else if (made === 'Map') {
      for (const [key, part] of Map.prototype.entries.call(value as Map<unknown, unknown>)) if (holdsRefused(key, seen) || holdsRefused(part, seen)) return true
    } else if (made === 'Set') {
      for (const part of Set.prototype.values.call(value as Set<unknown>)) if (holdsRefused(part, seen)) return true
    } else if (tagOf(value) === '[object Error]') {
      const cause = Object.getOwnPropertyDescriptor(value, 'cause')
      if (cause !== undefined && 'value' in cause) return holdsRefused(cause.value, seen)
    }
  } catch {
    // An object whose chain or entries cannot be read: the clone decides.
  }
  return false
}
